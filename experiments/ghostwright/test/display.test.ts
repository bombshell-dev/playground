import { expect, test } from 'bun:test';
import {
	createTerminal,
	streams,
	launchTerminal,
	textLocator,
	type TerminalExtensionDefinition,
	type TerminalInteraction,
} from '../src/index.ts';

test('output observers see independent bytes before frames, even without a visible change', async () => {
	const events: string[] = [];
	let detach: () => void;
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'mutator',
				setup({ onOutput }) {
					onOutput((bytes) => bytes.fill(0));
				},
			},
			{
				id: 'display',
				setup({ onOutput, onFrame }) {
					detach = onOutput((bytes) => events.push(new TextDecoder().decode(bytes)));
					onFrame((frame) => events.push(frame.lines[0]!.text.trim()));
				},
			},
		],
	});
	terminal.appIO.output.write('\x1b[1mHello');
	terminal.appIO.output.write('\x1b[1m');
	detach!();
	terminal.appIO.output.write('!');
	expect(events).toEqual(['\x1b[1mHello', 'Hello', '\x1b[1m', 'Hello!']);
});

test('a display receives OSC 8 but never a registered extension’s private description', async () => {
	const output: Uint8Array[] = [];
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'metadata',
				osc: {
					number: 7777,
					namespace: 'test',
					maxBufferedBytes: 1024,
					decode: () => ({ protocolFrame: 1, value: null }),
				},
				setup({ onOutput }) {
					onOutput((bytes) => output.push(bytes));
				},
			},
		],
	});
	const link = '\x1b]8;;https://example.com\x1b\\docs\x1b]8;;\x1b\\';
	terminal.appIO.output.write(link + '\x1b]7777;te');
	terminal.appIO.output.write('st;private\x07!');
	expect(Buffer.concat(output).toString()).toBe(link + '!');
});

test('hover reports the resolved cell once with and without mouse tracking', async () => {
	const actions: TerminalInteraction[] = [];
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [observe(actions)],
	});
	const { appIO, mouse } = terminal;
	appIO.output.write('see docs');
	await mouse.hover(textLocator('docs'));
	expect(appIO.input.read()).toBeNull();
	appIO.output.write('\x1b[?1003h\x1b[?1006h');
	await mouse.hover({ column: 2, row: 1 });
	expect(appIO.input.read().toString()).toBe('\x1b[<35;3;2M');
	expect(actions).toEqual([
		{ kind: 'move', column: 5, row: 0 },
		{ kind: 'move', column: 2, row: 1 },
	]);
});

test('a PTY extension can follow a hover with no mouse report', async () => {
	const actions: TerminalInteraction[] = [];
	await using terminal = await launchTerminal({
		command: process.execPath,
		args: ['-e', "process.stdout.write('docs'); process.stdin.resume()"],
		extensions: [observe(actions)],
		trace: 'off',
	});
	const receipt = await terminal.mouse.hover(textLocator('docs'));
	expect(receipt.bytesWritten).toBe(0);
	expect(actions).toEqual([{ kind: 'move', column: 1, row: 0 }]);
});

function observe(actions: TerminalInteraction[]): TerminalExtensionDefinition {
	return {
		id: 'display',
		setup({ onAction }) {
			onAction((action) => actions.push(action));
		},
	};
}
