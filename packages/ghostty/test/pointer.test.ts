import { createRecorder, createTerminal, streams, type InProcessTerminal } from 'ghostwright';
import { expect, test } from 'vitest';
// oxlint-disable-next-line import/no-unassigned-import -- Install the screenshot matcher on Vitest's expect.
import '../src/vitest.ts';

const native = test.runIf(process.env.GHOSTWRIGHT_NATIVE === '1');
const center = { column: 4, row: 1 };

async function canvas(): Promise<InProcessTerminal> {
	const terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 9, rows: 3 },
		extensions: [createRecorder()],
	});
	// Isolate the mouse artwork from font rendering and the blinking text cursor.
	terminal.appIO.output.write('\x1b[?25l');
	return terminal;
}

native.each(['default', 'pointer', 'text'])('draw the requested %s shape', async (shape) => {
	await using terminal = await canvas();
	const { appIO, mouse, screen } = terminal;
	appIO.output.write(`\x1b]22;${shape}\x07`);
	await mouse.hover(center);
	expect(screen.current().pointer.shape).toBe(shape);
	await expect(screen).toMatchScreenshot(shape, { pointer: true });
});

native('the press ring follows a drag and disappears on release', async () => {
	await using terminal = await canvas();
	const { mouse, screen } = terminal;
	await mouse.down({ column: 2, row: 1 });
	await expect(screen).toMatchScreenshot('pressed', { pointer: true });
	await mouse.hover(center);
	await expect(screen).toMatchScreenshot('dragging', { pointer: true });
	await mouse.up(center);
	await expect(screen).toMatchScreenshot('released', { pointer: true });
});

native('scroll feedback points in the wheel direction', async () => {
	await using terminal = await canvas();
	const { mouse, screen } = terminal;
	await mouse.wheel(center, { deltaRows: -1 });
	await expect(screen).toMatchScreenshot('wheel-up', { pointer: true });
	await mouse.wheel(center, { deltaRows: 1 });
	await expect(screen).toMatchScreenshot('wheel-down', { pointer: true });
});
