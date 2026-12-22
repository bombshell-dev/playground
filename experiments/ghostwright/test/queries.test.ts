import { expect, test } from 'bun:test';
import {
	createTerminal,
	streams,
	textHasStyle,
	defineLocator,
	launchTerminal,
	regionLocator,
	textLocator,
	type TerminalExtensionDefinition,
} from '../src/index.ts';

interface Frame {
	frame: number;
	count: number;
}
const extension: TerminalExtensionDefinition<Frame> = {
	id: 'query.fixture',
	osc: {
		number: 7777,
		namespace: 'query.fixture',
		maxBufferedBytes: 4096,
		decode(message) {
			const value: Frame = JSON.parse(new TextDecoder().decode(message.payload));
			return { protocolFrame: value.frame, value };
		},
	},
};
const targets = defineLocator<Frame>('query.fixture', 'target', (frame) =>
	Array.from({ length: frame.count }, (_, index) => ({
		column: index * 7,
		row: 1,
		width: 6,
		height: 1,
	})),
);
const options = {
	command: process.execPath,
	args: [
		'-e',
		String.raw`
		process.stdin.setRawMode(true);
		let frame = 0;
		function paint(count) {
			process.stdout.write('\x1b[2J\x1b[HREADY\r\n' + 'target '.repeat(count) +
				'\x1b]7777;query.fixture;v=1;' + JSON.stringify({frame: ++frame, count}) + '\x1b\\');
		}
		process.stdin.on('data', bytes => {
			for (const key of bytes.toString()) {
				if (key === 'x') process.exit(0);
				else if (key === 's') process.stdout.write('\x1b[2J\x1b[HUNPAIRED');
				else paint(Number(key));
			}
		});
		paint(0);
	`,
	],
	extensions: [extension],
	trace: 'off' as const,
};

for (const kind of ['recipe', 'text'] as const) {
	test(`${kind} queries share cardinality, waiting, and frozen evidence`, async () => {
		await using terminal = await launchTerminal(options);
		const { screen, keyboard, waitFor } = terminal;
		await screen.findByText('READY');
		await waitFor(() => screen.queryAllBy(targets));
		const get = (): ReturnType<typeof screen.getBy> =>
			kind === 'recipe' ? screen.getBy(targets) : screen.getByText('target');
		const query = (): ReturnType<typeof screen.queryBy> =>
			kind === 'recipe' ? screen.queryBy(targets) : screen.queryByText('target');
		const all = (): ReturnType<typeof screen.getAllBy> =>
			kind === 'recipe' ? screen.getAllBy(targets) : screen.getAllByText('target');
		const queryAll = (): ReturnType<typeof screen.queryAllBy> =>
			kind === 'recipe' ? screen.queryAllBy(targets) : screen.queryAllByText('target');
		const find = (): ReturnType<typeof screen.findBy> =>
			kind === 'recipe' ? screen.findBy(targets) : screen.findByText('target');
		const findAll = (): ReturnType<typeof screen.findAllBy> =>
			kind === 'recipe' ? screen.findAllBy(targets) : screen.findAllByText('target');

		expect(query()).toBeNull();
		expect(queryAll()).toEqual([]);
		expect(get).toThrow('No region matched');
		expect(all).toThrow('No region matched');

		const appearing = findAll();
		await keyboard.type('2');
		expect(await appearing).toHaveLength(2);
		expect(all()).toHaveLength(2);
		expect(queryAll()).toHaveLength(2);
		expect(get).toThrow('matched 2');
		expect(query).toThrow('matched 2');

		// findBy must retry ambiguity rather than selecting one or failing early.
		const unique = find();
		await keyboard.type('1');
		const saved = await unique;
		expect(saved.text()).toBe('target');
		expect(get().bounds).toEqual(saved.bounds);
		expect(query()?.bounds).toEqual(saved.bounds);
		expect(Object.isFrozen(saved)).toBe(true);
		expect(Object.isFrozen(queryAll())).toBe(true);
		await keyboard.type('0');
		await waitFor(() => expect(query()).toBeNull());
		expect(saved.text()).toBe('target');
	});
}

test('unpaired output cannot make a described control appear absent', async () => {
	await using terminal = await launchTerminal(options);
	await terminal.waitFor(() => terminal.screen.queryAllBy(targets));
	await terminal.keyboard.type('s');
	await terminal.screen.findByText('UNPAIRED');
	expect(() => terminal.screen.queryBy(targets)).toThrow('No current observation');
	expect(() => terminal.screen.queryAllBy(targets)).toThrow('No current observation');
	const following = terminal.screen.findBy(targets);
	await terminal.keyboard.type('1');
	expect((await following).text()).toBe('target');
	await terminal.keyboard.type('0');
	await terminal.waitFor(() => expect(terminal.screen.queryBy(targets)).toBeNull());
});

test('find timeouts retain the failing query and the last rendered screen', async () => {
	await using terminal = await launchTerminal(options);
	await terminal.screen.findByText('READY');
	await terminal.waitFor(() => terminal.screen.queryAllBy(targets));
	await expect(terminal.screen.findBy(targets, { timeoutMs: 20 })).rejects.toMatchObject({
		code: 'GW_WAIT_TIMEOUT',
		message: expect.stringContaining('target'),
		cause: expect.objectContaining({
			code: 'GW_QUERY_MISSING',
			message: expect.not.stringContaining('Screen '),
		}),
	});
});

test('querying a region does not claim visibility or require a live child', async () => {
	await using terminal = await launchTerminal(options);
	await terminal.screen.findByText('READY');
	// A screen-derived input target still resolves when a description is latest.
	// This fixture has not enabled mouse reporting; hovering must not enable it.
	expect((await terminal.mouse.hover(textLocator('READY'))).bytesWritten).toBe(0);
	expect((await terminal.mouse.hover(textLocator('READY'), { super: true })).bytesWritten).toBe(0);
	const unsupported = { control: true, super: true };
	await expect(terminal.mouse.click(textLocator('READY'), unsupported)).rejects.toMatchObject({
		code: 'GW_UNSUPPORTED_MODIFIER',
	});
	const offscreen = regionLocator({ column: 200, row: 0, width: 5, height: 1 });
	expect(terminal.screen.getBy(offscreen).visibleBounds).toBeUndefined();
	await terminal.keyboard.type('x');
	await terminal.process.waitForExit();
	expect((await terminal.screen.findByText('READY')).text()).toBe('READY');
	await expect(terminal.screen.findByText('never', { timeoutMs: 20 })).rejects.toMatchObject({
		code: 'GW_WAIT_TIMEOUT',
	});
});

test('text recipes retain cell geometry for wide characters and exact matching', async () => {
	await using terminal = await launchTerminal({
		command: process.execPath,
		args: ['-e', 'process.stdout.write("界a 界a")'],
		trace: 'off',
	});
	await terminal.process.waitForExit();
	const matches = terminal.screen.getAllBy(textLocator('界a'));
	expect(matches.map((match) => match.bounds)).toEqual([
		{ column: 0, row: 0, width: 3, height: 1 },
		{ column: 4, row: 0, width: 3, height: 1 },
	]);
	expect(terminal.screen.queryByText('界a', { exact: true })).toBeNull();
	expect(
		terminal.screen.queryByText('界', {
			within: { column: 0, row: 0, width: 1, height: 1 },
		}),
	).toBeNull();
	expect(terminal.screen.getByText('界a 界a', { exact: true }).bounds.width).toBe(7);
	await expect(terminal.screen.findByText('')).rejects.toMatchObject({
		code: 'GW_INVALID_OPTIONS',
	});
});

test('query failures identify filters, duplicate positions and the last visible rows', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 48, rows: 24 },
	});
	const { appIO, screen } = terminal;
	appIO.output.write('Choose\r\n' + 'Open '.repeat(7));
	expect(() => screen.getByText('Open')).toThrow(
		/matched 7 regions\n {2}row 1, column 0 \(4×1\)[\s\S]*… and 2 more[\s\S]*nth/,
	);
	const filtered = screen.findByText('Open', {
		exact: true,
		within: { column: 5, row: 1, width: 4, height: 1 },
		style: { bold: true },
		timeoutMs: 20,
	});
	await expect(filtered).rejects.toMatchObject({
		code: 'GW_WAIT_TIMEOUT',
		message: expect.stringContaining(
			'exact text "Open" within row 1, column 5 (4×1) with style {"bold":true}\n' +
				'Screen 48×24 · cursor row 1, column 35\n0 │ Choose\n1 │ Open Open',
		),
		cause: expect.objectContaining({
			code: 'GW_QUERY_MISSING',
			message: expect.not.stringContaining('Screen '),
		}),
	});
});

test('style assertions and text queries both require the entire wide cell', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	terminal.appIO.output.write('\x1b[1m界\x1b[0m');
	const style = { bold: true };
	for (const width of [1, 2]) {
		const within = { column: 0, row: 0, width, height: 1 };
		const region = terminal.screen.getBy(regionLocator(within));
		expect(textHasStyle('界', style)(region).pass).toBe(width === 2);
		expect(!!terminal.screen.queryByText('界', { within, style })).toBe(width === 2);
	}
});

test('failed queries, mouse actions, captures and revision waits show the same screen', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 12, rows: 2 },
		assertionTimeoutMs: 30,
	});
	const { screen, appIO, mouse, revisions } = terminal;
	appIO.output.write('Save\r\nCancel');
	const excerpt = 'Screen 12×2 · cursor row 1, column 6\n0 │ Save\n1 │ Cancel';
	expect(() => screen.getByText('Missing')).toThrow(excerpt);
	const missing = textLocator('Missing');
	for (const attempt of [
		() => screen.findBy(missing),
		() => mouse.click(missing),
		() => revisions.collect({ since: screen.current().sequence, until: () => false }),
		() =>
			terminal.capture(
				{ until: missing.satisfies(textHasStyle('Missing', { bold: true })) },
				async () => {},
			),
	]) {
		const failure = await attempt().then(
			() => '',
			(error: Error) => error.message,
		);
		expect(failure.split(excerpt)).toHaveLength(2);
	}
	expect(() => screen.getText({ row: 0, column: 0, width: 0, height: 1 })).toThrow('0×1');
});
