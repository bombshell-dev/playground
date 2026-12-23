import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Observations } from '../src/observations.ts';
import {
	createEmulator,
	defineLocator,
	replayTrace,
	settled,
	textContains,
	textLocator,
	withTerminal,
	type RegionLocator,
	type TerminalExtensionDefinition,
	type TerminalLaunchOptions,
} from '../src/index.ts';

function extension(id: string): TerminalExtensionDefinition<number> {
	return {
		id,
		osc: {
			number: 7777,
			namespace: id,
			maxBufferedBytes: 1024,
			decode: () => ({ protocolFrame: 1, value: 0 }),
		},
	};
}

const field = (id: string): RegionLocator =>
	defineLocator<number>(id, id, (column) => [{ column, row: 0, width: 5, height: 1 }]);
const text = textLocator('Ready');

function launch(ids: string[]): TerminalLaunchOptions {
	const output = 'Ready' + ids.map((id) => `\x1b]7777;${id};data\x07`).join('');
	return {
		command: process.execPath,
		args: [
			'-e',
			`process.stdin.setRawMode(true); process.stdin.resume(); process.stdout.write(${JSON.stringify(output)})`,
		],
		extensions: ids.map(extension),
		trace: 'off',
	};
}

for (const ids of [['one'], ['one', 'two'], ['two', 'one']]) {
	test(`settlement sees the screen and all descriptions after ${ids.join(', ')}`, async () => {
		await withTerminal(launch(ids), async (ui) => {
			expect((await ui.screen.findBy(field(ids.at(-1)!))).text()).toContain('Ready');
			for (const locator of [...ids.map(field), text]) {
				expect(ui.screen.getBy(locator).text()).toBe('Ready');
				const capture = await ui.capture(
					{ until: settled(locator, 10), timeoutMs: 500 },
					async () => {},
				);
				expect(capture.observations).toHaveLength(0);
				expect(locator.resolve(capture.baseline)[0]!.text()).toBe('Ready');
			}
		});
	});
}

test('settled watches the requested rectangle across draws and ignores changes outside it', async () => {
	await using terminal = await createEmulator();
	const bounds = { column: 0, row: 0, width: 3, height: 1 };
	const until = settled(bounds, 100);
	bounds.column = 3;
	const state = until.create(0);
	const observations = new Observations(terminal.screen.current());
	function draw(line: string, timestamp: number): boolean {
		terminal.write('\r' + line);
		return state.observe({ ...observations.screen(terminal.screen.current()), timestamp });
	}
	expect(draw('OneABC', 0)).toBe(false);
	expect(draw('TwoABC', 50)).toBe(false);
	expect(draw('TwoDEF', 100)).toBe(false);
	expect(draw('TwoGHI', 150)).toBe(true);
});

test('same-screen updates preserve historical evidence and isolate errors until the screen changes', async () => {
	await withTerminal(launch([]), async (ui) => {
		const screen = (await ui.screen.findBy(text)).screen;
		const observations = new Observations(screen);
		const first = observations.describe('one', 1, 0, screen);
		const both = observations.describe('two', 1, 0, screen);
		const one = field('one');
		const two = field('two');
		expect(both.extensions.one).toBe(first.extensions.one);
		expect(Object.isFrozen(both.extensions)).toBe(true);
		expect(Object.isFrozen(both.extensions.one)).toBe(true);
		expect(two.accepts(first)).toBe(false);
		expect(field('constructor').accepts(both)).toBe(false);
		const unchanged = observations.screen(screen);
		expect(one.resolve(unchanged)[0]!.text()).toBe('Ready');
		expect(two.resolve(unchanged)[0]!.text()).toBe('Ready');
		expect(one.resolve(both)[0]!.text()).toBe('Ready');
		expect(one.satisfies(textContains('Ready')).create(0).observe(both)).toBe(false);
		expect(text.satisfies(textContains('Ready')).create(0).observe(first)).toBe(false);
		const updated = observations.describe('one', 2, 1, screen);
		expect(one.resolve(updated)[0]!.bounds.column).toBe(1);
		expect(one.resolve(both)[0]!.bounds.column).toBe(0);
		observations.invalid('one', new Error('bad frame'), screen);
		const next = observations.describe('two', 2, 0, screen);
		expect(() => one.resolve(next)).toThrow('bad frame');
		expect(two.resolve(next)[0]!.text()).toBe('Ready');
		expect(text.resolve(next)[0]!.text()).toBe('Ready');
		const changed = observations.screen({ ...screen, sequence: screen.sequence + 1 });
		expect(one.accepts(changed)).toBe(false);
		expect(two.accepts(changed)).toBe(false);
		expect(observations.current().extensions.two).toBeUndefined();
		expect(two.resolve(next)[0]!.text()).toBe('Ready');
	});
});

test('replay exposes only the evidence available at each OSC boundary', async () => {
	const directory = await mkdtemp(`${tmpdir()}/ghostwright-observations-`);
	const options = launch(['one', 'two']);
	try {
		await withTerminal({ ...options, trace: { policy: 'on', directory } }, async (ui) => {
			expect((await ui.screen.findBy(field('two'))).text()).toContain('Ready');
		});
		const path = `${directory}/${(await readdir(directory))[0]}`;
		const replay = await replayTrace(path, { extensions: options.extensions });
		const descriptions = replay.observations.filter((o) => o.kind === 'extension');
		expect(descriptions.map((o) => o.extensionId)).toEqual(['one', 'two']);
		expect(field('two').accepts(descriptions[0]!)).toBe(false);
		for (const locator of [text, field('one'), field('two')])
			expect(locator.resolve(descriptions[1]!)[0]!.text()).toBe('Ready');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
