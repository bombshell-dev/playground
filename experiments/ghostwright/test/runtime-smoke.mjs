import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	createEmulator,
	createRecorder,
	createTerminal,
	launchTerminal,
	streams,
	parseRecording,
	replayRecording,
	textLocator,
	withTerminal,
} from 'ghostwright';
import { terminalMatchers } from 'ghostwright/matchers';

test('the emulator applies output synchronously', async (t) => {
	const emulator = await createEmulator({ viewport: { columns: 16, rows: 2 } });
	t.after(() => emulator.close());
	emulator.write('\x1b[1mReady');
	assert.equal(emulator.screen.getByText('Ready', { style: { bold: true } }).text(), 'Ready');
});

test('query styled text, click it and replay the display after a resize', async (t) => {
	const recorder = createRecorder();
	const terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	t.after(() => terminal.close());
	const { appIO, screen, mouse } = terminal;
	appIO.output.write('\x1b[?1000h\x1b[?1006h\x1b[1mSave\x1b[0m');
	const save = textLocator('Save', { style: { bold: true } });
	const button = screen.getBy(save);
	assert.ok(terminalMatchers.toContainText.call({}, button, 'Save').pass);
	for (const target of [save, button.bounds]) {
		await mouse.click(target);
		assert.equal(appIO.input.read().toString(), '\x1b[<0;2;1M\x1b[<0;2;1m');
	}
	await terminal.resize({ columns: 40, rows: 8 });
	appIO.output.write('\rSaved');
	assert.equal(screen.getByText('Saved').text(), 'Saved');

	const recording = parseRecording(JSON.stringify(recorder.snapshot()));
	const frames = await Array.fromAsync(
		replayRecording(recording, { requireMatchingBackend: true }),
	);
	assert.ok(frames.some(({ event }) => event.kind === 'down'));
	assert.equal(frames.at(-1).screen.viewport.columns, 40);
	assert.equal(frames.at(-1).screen.lines[0].text.trim(), 'Saved');
});

const onUnix = { skip: process.platform === 'win32' && 'Windows has no ConPTY host yet' };

test('the packaged PTY connects a command to a terminal and reports its exit', onUnix, async () => {
	await withTerminal(
		{
			command: '/bin/sh',
			args: ['-c', 'test -t 0 && test -t 1 && printf runtime-smoke'],
			trace: 'off',
		},
		async (terminal) => {
			await terminal.screen.findByText('runtime-smoke');
			const status = await terminal.process.waitForExit();
			assert.equal(status.exitCode, 0);
			assert.ok(status.ptyEof);
		},
	);
});

test('owned PTY queries work with the matchers entry point', onUnix, async (t) => {
	const terminal = await launchTerminal({
		command: '/bin/sh',
		args: ['-c', 'printf owned-smoke'],
		trace: 'off',
	});
	t.after(() => terminal.close());
	const found = await terminal.screen.findByText('owned-smoke');
	assert.ok(terminalMatchers.toContainText.call({}, found, 'owned-smoke').pass);
	assert.equal(await terminal.waitFor(() => false), false);
});

test('the package can run an application on a private PTY', async (t) => {
	if (process.platform === 'win32') {
		await assert.rejects(createTerminal(), { code: 'GW_UNSUPPORTED_PLATFORM' });
		return;
	}
	const terminal = await createTerminal({ viewport: { columns: 32, rows: 4 } });
	const { input, output } = terminal.appIO;
	t.after(() => terminal.close());
	input.setRawMode(true);
	input.once('data', (bytes) => output.write('Received ' + bytes.toString('hex')));
	await terminal.keyboard.press('ArrowDown');
	await terminal.screen.findByText('Received 1b5b42');
	const clip = await terminal.capture(async ({ frame }) => {
		await frame(0, () => output.write('\rFirst'));
		await frame(16, () => output.write('\rFinal'));
	});
	const events = await Array.fromAsync(replayRecording(clip.recording));
	const [first, last] = clip.recording.frames;
	assert.ok(events[first.eventCount - 1].screen.lines[0].text.startsWith('First'));
	assert.ok(events[last.eventCount - 1].screen.lines[0].text.startsWith('Final'));
});

test('the packaged host preserves newlines between manual draws in raw mode', onUnix, async (t) => {
	const terminal = await createTerminal({ viewport: { columns: 10, rows: 2 } });
	t.after(() => terminal.close());
	const app = terminal.run(
		async function* ({ input, output }) {
			input.setRawMode(true);
			try {
				output.write('A\n');
				yield;
				output.write('B');
				yield;
			} finally {
				input.setRawMode(false);
			}
		},
		{ manual: true },
	);

	await app.ready;
	await app.next();
	assert.equal(terminal.screen.getByText('B').bounds.column, 0);
});
