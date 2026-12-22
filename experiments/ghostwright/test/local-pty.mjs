import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	createRecorder,
	failedRecording,
	createTerminal,
	launchTerminal,
	openPty,
	pty as privatePty,
	streams,
	replayRecording,
	textLocator,
	textContains,
} from 'ghostwright';
import { chooseTheme } from '../examples/in-process/theme.ts';

describe('in-process PTY', { skip: process.platform === 'win32' }, () => {
	const viewport = { columns: 52, rows: 9 };
	test('invalid transports cannot silently select streams', async () => {
		await assert.rejects(createTerminal({ transport: { name: 'unknown' } }), {
			code: 'GW_INVALID_OPTIONS',
		});
		await assert.rejects(createTerminal({ transport: privatePty }), { code: 'GW_INVALID_OPTIONS' });
	});

	test('two pickers keep independent input modes, sizes and recorded output', async () => {
		const recorder = createRecorder();
		const transport = privatePty();
		await using first = await createTerminal({ transport, viewport, extensions: [recorder] });
		await using other = await createTerminal({ transport, viewport });
		first.run(() => chooseTheme(first.appIO));
		other.run(() => chooseTheme(other.appIO));
		const selected = { style: { bold: true } };
		await first.screen.findByText('Midnight', selected);
		await other.screen.findByText('Midnight', selected);
		await first.resize({ columns: 45, rows: 9 });
		await first.keyboard.press('ArrowDown');
		await first.screen.findByText('Lagoon', selected);
		await first.keyboard.press('Enter');
		await first.screen.findByText('Applied Lagoon');

		assert.deepEqual(other.appIO.output.getWindowSize(), [52, 9]);
		assert.equal(other.appIO.input.isRaw, true);
		other.screen.getByText('Midnight', selected);
		const frames = await Array.fromAsync(replayRecording(recorder.snapshot()));
		assert.deepEqual(frames.at(-1).screen.lines, first.screen.current().lines);
	});

	test('the theme picker highlights Lagoon before Enter and restores line mode afterward', async () => {
		await using pty = await openPty(viewport);
		await using terminal = await createTerminal({ pty });
		const { appIO, keyboard, screen } = terminal;
		terminal.run(() => chooseTheme(appIO));

		const selected = { style: { bold: true } };
		await screen.findByText('Midnight', selected);
		await keyboard.press('ArrowDown');
		await screen.findByText('Lagoon', selected);
		await keyboard.press('Enter');
		await screen.findByText('Applied Lagoon');
		assert.equal(pty.input.isRaw, false);
	});

	test('createTerminal defaults to kernel echo and line buffering until the app enables raw mode', async () => {
		await using t = await createTerminal();
		const { input, output } = t.appIO;
		assert.ok(input.isTTY && output.isTTY);
		const reads = [];
		input.on('data', (bytes) => {
			reads.push(bytes.toString());
			output.write('read(' + bytes.toString('hex') + ')');
		});
		output.write('Ready>');
		await t.screen.findByText('Ready>');
		await t.keyboard.press('a');
		await t.screen.findByText('Ready>a');
		assert.deepEqual(reads, []);
		await t.keyboard.press('Enter');
		await t.screen.findByText('read(610a)');
		assert.deepEqual(reads, ['a\n']);

		input.setRawMode(true);
		await t.keyboard.press('a');
		await t.screen.findByText('read(61)');
		await t.keyboard.press('Ctrl+c');
		await t.screen.findByText('read(03)');
	});

	test('raw input preserves the same newlines as a launched Node app', async () => {
		await using child = await launchTerminal({
			command: process.execPath,
			args: [
				'-e',
				String.raw`process.stdin.setRawMode(true); process.stdout.write('A\nB\nC'); process.stdin.resume();`,
			],
			viewport,
			trace: 'off',
		});
		await using terminal = await createTerminal({ viewport });
		terminal.appIO.input.setRawMode(true);
		terminal.appIO.output.write('A\nB\nC');

		await child.screen.findByText('C');
		await terminal.screen.findByText('C');
		assert.equal(terminal.screen.getText(), child.screen.getText());
	});

	test('an unread key cannot arrive after input EOF during cleanup', async () => {
		const terminal = await createTerminal({ viewport });
		terminal.run(async ({ input, signal }) => {
			input.setRawMode(true);
			input.once('readable', () => {});
			await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
			await new Promise((resolve) => setTimeout(resolve, 30));
		});
		await terminal.keyboard.press('a');
		await terminal.close();
	});

	test('raw mode can be restored after the last output write', async () => {
		const terminal = await createTerminal({ viewport });
		const { input, output } = terminal.appIO;
		input.setRawMode(true);
		output.end('Done');
		input.setRawMode(false);
		await terminal.close();
		assert.match(terminal.screen.getText(), /Done/);
	});

	test('the PTY supplies the viewport, reports resize and delivers emulator replies', async () => {
		await using pty = await openPty(viewport);
		await using t = await createTerminal({ pty });
		const { input, output } = t.appIO;
		assert.equal(t.screen.current().viewport.columns, 52);
		input.setRawMode(true);
		input.once('data', (data) => output.write(data.toString('hex')));
		output.once('resize', () => output.write(output.getWindowSize().join('x') + '\x1b[6n'));
		await t.resize({ columns: 30, rows: 6 });
		await t.screen.findByText('30x6' + Buffer.from('\x1b[1;5R').toString('hex'));
		assert.equal(pty.viewport.columns, 30);
	});

	test('the application can restore the screen during close, even after a large write', async () => {
		await using pty = await openPty(viewport);
		await using t = await createTerminal({ pty });
		const { output, signal } = t.appIO;
		t.run(async () => {
			output.write('Ready');
			await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
			output.write('x'.repeat(128 * 1024) + '\r\nRestored');
		});
		await t.screen.findByText('Ready');
		await t.close();
		assert.match(t.screen.getText(), /Restored/);
	});

	test('a blocked keyboard write can be cancelled without losing the terminal', async () => {
		await using pty = await openPty();
		await using t = await createTerminal({ pty });
		pty.input.setRawMode(true);
		await assert.rejects(
			t.capture(
				{ timeoutMs: 50, until: textLocator('Never').satisfies(textContains('Never')) },
				async (scope) => {
					await scope.keyboard.write(new Uint8Array(1024 * 1024));
				},
			),
			{ code: 'GW_CAPTURE_TIMEOUT' },
		);
		pty.output.write('Still open');
		await t.screen.findByText('Still open');
	});

	test('a PTY has one owner and a failed attachment leaves it available', async () => {
		await using pty = await openPty(viewport);
		await assert.rejects(createTerminal({ pty, transport: streams() }), {
			code: 'GW_INVALID_OPTIONS',
		});
		await assert.rejects(createTerminal({ pty, viewport: { columns: 10, rows: 2 } }), {
			code: 'GW_INVALID_OPTIONS',
		});
		await using t = await createTerminal({ pty });
		await assert.rejects(createTerminal({ pty }), { code: 'GW_INVALID_OPTIONS' });
		pty.output.write('Still mine');
		await t.screen.findByText('Still mine');
		await pty.close();
		assert.ok(t.signal.aborted);
		assert.ok(pty.input.destroyed && pty.output.destroyed);
		await assert.rejects(createTerminal({ pty }), { code: 'GW_SESSION_CLOSED' });
	});

	test('an unattached PTY closes independently and cannot be reused', async () => {
		const pty = await openPty();
		assert.throws(() => pty.output.write('Too early'), { code: 'GW_INVALID_OPTIONS' });
		await pty.close();
		await pty.close();
		assert.ok(pty.input.destroyed);
		await assert.rejects(createTerminal({ pty }), { code: 'GW_SESSION_CLOSED' });
	});

	test('each draw captures its own output, including a held frame', async () => {
		await using pty = await openPty(viewport);
		await using terminal = await createTerminal({ pty });
		const { output } = terminal.appIO;
		output.write('Ready');
		const clip = await terminal.capture(async ({ frame }) => {
			await frame(0, () => output.write('\rFirst'));
			await frame(16, () => {});
			await frame(32, () => output.write('\rFinal'));
		});
		const events = await Array.fromAsync(replayRecording(clip.recording));
		const draws = clip.recording.frames.map(({ eventCount }) =>
			events[eventCount - 1].screen.lines[0].text.trim(),
		);
		assert.deepEqual(draws, ['First', 'First', 'Final']);
		assert.equal(clip.baseline.screen.lines[0].text.trim(), 'Ready');
	});

	test('the last write is visible in a failed capture', async () => {
		await using pty = await openPty(viewport);
		await using terminal = await createTerminal({ pty });
		const failure = new Error('failed draw');
		await assert.rejects(
			terminal.capture(() => {
				terminal.appIO.output.write('Evidence');
				throw failure;
			}),
			failure,
		);
		const events = await Array.fromAsync(replayRecording(failedRecording(failure)));
		assert.equal(events.at(-1).screen.lines[0].text.trim(), 'Evidence');
	});

	test('an application waiting on input EOF can write its final frame', async () => {
		await using pty = await openPty();
		await using t = await createTerminal({ pty });
		t.run(async () => {
			pty.input.on('data', () => {});
			pty.output.write('Ready');
			await new Promise((resolve) => pty.input.once('end', resolve));
			pty.output.write('Done');
		});
		await t.screen.findByText('Ready');
		await t.close();
		assert.match(t.screen.getText(), /Done/);
	});
});
