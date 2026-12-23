import { createInput, DSR, mouseTracking, type InputEvent } from '@bomb.sh/tty';
import { createTerminal, type AppIO } from 'ghostwright';
import { expect, test } from 'vitest';

test('Ctrl+Up arrives as one modified arrow key', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run(rawInput, { manual: true });
	await app.ready;

	await terminal.keyboard.press('Ctrl+ArrowUp');

	expect(await app.next()).toEqual({
		type: 'keydown',
		key: 'ArrowUp',
		code: 'ArrowUp',
		ctrl: true,
	});
});

test('the PTY edits a pasted line before TTY receives it', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run(readInput, { manual: true });
	await app.ready;

	const first = app.next();
	await terminal.keyboard.paste('ax');
	await terminal.keyboard.press('Backspace');
	await terminal.keyboard.press('b');
	await terminal.screen.findByText('ab');

	await terminal.keyboard.press('Enter');
	expect(await first).toMatchObject({ type: 'keydown', key: 'a' });
	expect(await app.next()).toMatchObject({ type: 'keydown', key: 'b' });
});

test('the terminal answers a cursor query on the same input as the keyboard', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run(rawInput, { manual: true });
	await app.ready;

	// First-row cursor replies can also encode modified F3 keys.
	terminal.appIO.output.write('Ready\nSave');
	terminal.appIO.output.write(DSR());
	expect(await app.next()).toEqual({ type: 'cursor', row: 2, column: 5 });
	expect(terminal.screen.current().cursor).toMatchObject({ row: 1, column: 4 });

	await terminal.keyboard.press('Enter');
	expect(await app.next()).toMatchObject({ type: 'keydown', key: 'Enter' });
});

test('TTY receives both halves of a click at the center of a rectangle', async () => {
	await using terminal = await createTerminal();
	const bounds = { column: 1, row: 0, width: 3, height: 3 };
	const untracked = await terminal.mouse.click(bounds);
	expect(untracked.bytesWritten).toBe(0);

	const app = terminal.run(rawInput, { manual: true });
	await app.ready;
	await terminal.mouse.click(bounds);

	expect(await app.next()).toEqual({ type: 'mousedown', button: 'left', x: 2, y: 1 });
	expect(await app.next()).toEqual({ type: 'mouseup', button: 'left', x: 2, y: 1 });
});

test('scrolling up two rows sends two wheel ticks', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run(rawInput, { manual: true });
	await app.ready;

	await terminal.mouse.wheel({ column: 2, row: 1 }, { deltaRows: -2 });
	await terminal.keyboard.press('Enter');

	const tick = { type: 'wheel', direction: 'up', x: 2, y: 1 };
	expect(await app.next()).toEqual(tick);
	expect(await app.next()).toEqual(tick);
	expect(await app.next()).toMatchObject({ type: 'keydown', key: 'Enter' });
});

async function* rawInput(io: AppIO): AsyncGenerator<InputEvent | void, void, void> {
	const tracking = mouseTracking();
	const wasRaw = io.input.isRaw;
	io.input.setRawMode(true);
	try {
		io.output.write(tracking.apply);
		yield* readInput(io);
	} finally {
		io.output.write(tracking.revert);
		io.input.setRawMode(wasRaw);
	}
}

async function* readInput({ input }: AppIO): AsyncGenerator<InputEvent | void, void, void> {
	const parser = await createInput();
	yield;
	// A PTY read can contain part of a report or several reports.
	for await (const bytes of input.iterator({ destroyOnReturn: false })) {
		yield* parser.scan(bytes).events;
	}
}
