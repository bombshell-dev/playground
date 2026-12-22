import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createTerm, text } from '@bomb.sh/tty';
import { renderFrames, screenshot } from '@ghostwright/ghostty';
// oxlint-disable-next-line import/no-unassigned-import -- Install the screenshot matcher on Vitest's expect.
import '@ghostwright/ghostty/vitest';
import {
	createRecorder,
	createTerminal,
	streams,
	replayRecording,
	textLocator,
	parseRecording,
} from 'ghostwright';
import { expect, test } from 'vitest';
import { createCursorDemo } from '../src/cursors.ts';

const native = test.runIf(process.env.GHOSTWRIGHT_NATIVE === '1');
const directory = '.ghostwright/ghostty';
const modifier = process.platform === 'darwin' ? { super: true } : { control: true };

native('replay a hyperlink after the app exits, including hover with no app input', async () => {
	const recorder = createRecorder();
	const link = textLocator('docs');
	const tty = await createTerm({ width: 12, height: 2 });
	let live: Buffer;
	{
		await using terminal = await createTerminal({
			transport: streams(),
			viewport: { columns: 12, rows: 2 },
			extensions: [recorder],
		});
		const { appIO, mouse, screen } = terminal;
		function draw(href?: string): void {
			const frame = tty.render([text('see '), text('docs', { href }), text(' now')]);
			appIO.output.write(Buffer.from(frame.output));
		}

		draw('https://example.com/docs');
		await mouse.hover(link);
		await mouse.hover(link, modifier);
		// Mesa can round antialiased glyph edges one RGB level differently across runners.
		await expect(screen).toMatchScreenshot('hovered-link', { rgbTolerance: 1 });
		live = await screenshot(recorder.snapshot());
		await mouse.hover(textLocator('now'), modifier);
		await mouse.hover(link, modifier);
		draw('https://example.com/guide');
		draw();
		expect(appIO.input.read()).toBeNull();
	}

	await mkdir(directory, { recursive: true });
	const file = directory + '/link.json';
	await writeFile(file, JSON.stringify(recorder.snapshot()), { mode: 0o600 });
	const recording = parseRecording(await readFile(file, 'utf8'));

	// One recording, two independent views of the same interaction.
	const targets = [];
	for await (const { event, screen } of replayRecording(recording)) {
		if (event.kind === 'output') targets.push(screen.lines[0]!.cells[4]!.hyperlink);
	}
	expect(targets).toEqual(['https://example.com/docs', 'https://example.com/guide', undefined]);

	const frames = await renderFrames(recording);
	const [initial, hover, highlighted, outside, back, changed, cleared] = frames.map(
		(frame) => frame.png,
	);
	expect(hover.equals(initial)).toBe(true);
	expect(highlighted.equals(hover)).toBe(false);
	expect(highlighted.equals(live)).toBe(true);
	expect(outside.equals(hover)).toBe(true);
	expect(back.equals(highlighted)).toBe(true);
	expect(changed.equals(highlighted)).toBe(true);
	expect(cleared.equals(hover)).toBe(true);
	await Promise.all(
		frames.map(({ png }, index) => writeFile(directory + '/frame-' + index + '.png', png)),
	);
});

native('a replay resizes before painting a link on the second row', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 12, rows: 2 },
		extensions: [recorder],
	});
	terminal.appIO.output.write('before');
	await terminal.resize({ columns: 8, rows: 3 });
	terminal.appIO.output.write('\x1b[2J\x1b[2;1H\x1b]8;;https://example.com\x07docs\x1b]8;;\x07');
	const idle = await screenshot(recorder.snapshot());
	await terminal.mouse.hover(textLocator('docs'), modifier);
	const recording = recorder.snapshot();
	const frames = await renderFrames(recording);
	const last = frames.at(-1)!.png;
	expect(last.readUInt32BE(16)).toBeLessThan(frames[0]!.png.readUInt32BE(16));
	expect(last.readUInt32BE(20)).toBeGreaterThan(frames[0]!.png.readUInt32BE(20));
	expect(last.equals(idle)).toBe(false);
	expect(last.equals(await screenshot(recording))).toBe(true);
});

native('replay captures the hidden blink phase and respects a steady cursor', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 8, rows: 2 },
		extensions: [recorder],
	});
	const { output } = terminal.appIO;
	output.write('ready');
	output.write('\x1b[2 q'); // Steady block
	output.write('\x1b[0 q'); // Reset to the default cursor
	output.write('\x1b[?25l'); // Hide the cursor

	const [initial, steady, reset, hidden] = await renderFrames(recorder.snapshot());
	expect(initial.png.equals(hidden.png)).toBe(true);
	expect(steady.png.equals(hidden.png)).toBe(false);
	expect(reset.png.equals(hidden.png)).toBe(true);
});

native('show the pointer TTY requests over each target, then click the link', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		viewport: { columns: 30, rows: 4 },
		extensions: [recorder],
	});
	const { appIO, screen, mouse, waitFor } = terminal;
	const demo = await createCursorDemo({ ...appIO, env: { TERM: 'xterm-ghostty' } });
	terminal.run(demo.run);
	await screen.findByText('Link');

	// Aim just below each label so the pointer leaves the letters readable.
	function below(label: string): { column: number; row: number } {
		const { column, row, width } = screen.getByText(label).bounds;
		return { column: column + Math.floor(width / 2), row: row + 1 };
	}

	for (const [label, shape] of [
		['Link', 'pointer'],
		['Field', 'text'],
		['Plain', 'default'],
		['Link', 'pointer'],
	] as const) {
		await mouse.hover(below(label));
		await waitFor(() => expect(screen.current().pointer.shape).toBe(shape));
	}
	await mouse.click(below('Link'));
	await screen.findByText('Opened');

	const recording = recorder.snapshot();
	await mkdir(directory, { recursive: true });
	await writeFile(directory + '/cursors.json', JSON.stringify(recording), { mode: 0o600 });
	const frames = await renderFrames(recording, { pointer: true });
	const final = await screenshot(recording, { pointer: true });
	expect(frames.at(-1)!.png.equals(final)).toBe(true);
	expect(final.equals(await screenshot(recording))).toBe(false);
});

native('pointer overlays follow shape changes, presses, wheel gestures and resize', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 10, rows: 3 },
		extensions: [recorder],
	});
	const { appIO, mouse } = terminal;
	const point = { column: 6, row: 1 };
	appIO.output.write('Test');
	await mouse.hover(point);
	appIO.output.write('\x1b]22;pointer\x07');
	await mouse.click(point);
	await mouse.wheel(point, { deltaRows: 1 });
	await mouse.wheel(point, { deltaRows: -1 });
	await terminal.resize({ columns: 4, rows: 3 });

	const recording = recorder.snapshot();
	const clean = await renderFrames(recording);
	const marked = await renderFrames(recording, { pointer: true });
	const [initial, beam, hand, pressed, released, down, up, resized] = marked.map((f) => f.png);
	expect(initial.equals(clean[0].png)).toBe(true);
	expect(beam.equals(initial)).toBe(false);
	expect(hand.equals(beam)).toBe(false);
	expect(pressed.equals(hand)).toBe(false);
	expect(released.equals(hand)).toBe(true);
	expect(down.equals(hand)).toBe(false);
	expect(up.equals(down)).toBe(false);
	expect(resized.equals(clean.at(-1)!.png)).toBe(true);
	expect(clean.slice(0, -1).every((frame) => frame.png.equals(initial))).toBe(true);
});

native(
	'clipping a drag hides its ring until the pointer returns or the button is released',
	async () => {
		const recorder = createRecorder();
		await using terminal = await createTerminal({
			transport: streams(),
			viewport: { columns: 10, rows: 3 },
			extensions: [recorder],
		});
		const { mouse } = terminal;
		const start = { column: 7, row: 1 };
		await mouse.hover(start);
		await mouse.down(start);
		await terminal.resize({ columns: 4, rows: 3 });
		await terminal.resize({ columns: 10, rows: 3 });
		await mouse.hover(start);
		await mouse.up(start);

		const recording = recorder.snapshot();
		const clean = await renderFrames(recording);
		const frames = await renderFrames(recording, { pointer: true });
		const [hover, press, clipped, restored, drag, release] = frames.map((frame) => frame.png);
		expect(clipped.equals(clean[2].png)).toBe(true);
		expect(restored.equals(clean[3].png)).toBe(true);
		expect(drag.equals(press)).toBe(true);
		expect(release.equals(hover)).toBe(true);
		expect(release.equals(drag)).toBe(false);
	},
);
