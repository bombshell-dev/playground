import { createInput, mouseTracking } from '@bomb.sh/tty';
import { createTerminal, streams } from 'ghostwright';
import { expect, test } from 'vitest';

test('Ctrl+Up arrives as one modified arrow key', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { keyboard, appIO } = terminal;
	const input = await createInput();

	await keyboard.press({ key: 'ArrowUp', control: true });

	expect(input.scan(appIO.input.read()).events).toEqual([
		{ type: 'keydown', key: 'ArrowUp', code: 'ArrowUp', ctrl: true },
	]);
});

test('mouse tracking reports both halves of a click at the same cell', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { mouse, appIO } = terminal;
	const input = await createInput();
	const point = { column: 2, row: 1 };

	await mouse.click(point);
	expect(appIO.input.read()).toBeNull();

	appIO.output.write(mouseTracking().apply);
	await mouse.click(point);

	expect(input.scan(appIO.input.read()).events).toEqual([
		{ type: 'mousedown', button: 'left', x: 2, y: 1 },
		{ type: 'mouseup', button: 'left', x: 2, y: 1 },
	]);
});

test('scrolling up two rows sends two wheel ticks', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { mouse, appIO } = terminal;
	const input = await createInput();
	appIO.output.write(mouseTracking().apply);

	await mouse.wheel({ column: 2, row: 1 }, { deltaRows: -2 });

	expect(input.scan(appIO.input.read()).events).toEqual([
		{ type: 'wheel', direction: 'up', x: 2, y: 1 },
		{ type: 'wheel', direction: 'up', x: 2, y: 1 },
	]);
});
