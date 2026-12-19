import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	createRecorder,
	createTerminal,
	launchTerminal,
	parseRecording,
	replayRecording,
	textLocator,
	withTerminal,
} from 'ghostwright';
import { terminalMatchers } from 'ghostwright/matchers';

test('query styled text, click it and replay the display after a resize', async (t) => {
	const recorder = createRecorder();
	const terminal = await createTerminal({ extensions: [recorder] });
	t.after(() => terminal.close());
	const { appIO, screen, mouse } = terminal;
	appIO.output.write('\x1b[?1000h\x1b[?1006h\x1b[1mSave\x1b[0m');
	const save = textLocator('Save', { style: { bold: true } });
	const button = screen.getBy(save);
	assert.ok(terminalMatchers.toContainText.call({}, button, 'Save').pass);
	await mouse.click(save);
	assert.equal(appIO.input.read().toString(), '\x1b[<0;2;1M\x1b[<0;2;1m');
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

const pty = { skip: process.platform === 'win32' && 'Windows has no ConPTY host yet' };

test('the packaged PTY connects a command to a terminal and reports its exit', pty, async () => {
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

test('owned PTY queries work with the matchers entry point', pty, async (t) => {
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
