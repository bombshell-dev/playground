import { expect as base } from 'jsr:@std/expect@1.0.17';
import {
	createRecorder,
	createEmulator,
	createTerminal,
	streams,
	regionLocator,
} from 'ghostwright';
import { withTerminalMatchers } from 'ghostwright/deno';
import { render, renderRecordingHtml } from 'ghostwright/viewer';

const expect = withTerminalMatchers(base);

Deno.test('Deno matchers use terminal cells and preserve ordinary assertions', async () => {
	await using terminal = await createEmulator({ viewport: { columns: 12, rows: 2 } });
	const { screen, write } = terminal;
	write('\x1b[2;4H\x1b[38;2;255;0;0;48;2;0;0;255m▎');
	const cell = screen.getBy(regionLocator({ column: 3, row: 1, width: 1, height: 1 }));
	expect(cell).toHaveTextStyle('▎', { foreground: '#ff0000', background: '#0000ff' });
	expect(cell).not.toHaveStyle({ background: '#121216' });
	expect(screen.queryByText('missing')).not.toBeVisible();
	expect(cell.text()).toBe('▎');
	expect(cell).not.toBeNull();
	expect(() => expect(cell).not.toHaveStyle({ foreground: '#ff0000' })).toThrow(
		/Expected not cell style/,
	);
	expect(() => expect(cell).toHaveTextStyle('▎', { background: '#121216' })).toThrow(
		/#121216[\s\S]*row 1, column 3[\s\S]*#ff0000[\s\S]*#0000ff/,
	);
});

Deno.test('the installed package includes the offline viewer', async () => {
	const recorder = createRecorder();
	await using terminal = await createEmulator({ extensions: [recorder] });
	terminal.write('Recorded');
	recorder.markFrame(0);
	recorder.markFrame(125);
	const html = await renderRecordingHtml(recorder.snapshot());
	expect(html).toContain('"eventCount":1,"timestamp":125');
});

Deno.test('a key can land on a new draw without changing the screen', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 8, rows: 1 },
	});
	terminal.appIO.output.write('Ready');

	const clip = await terminal.capture(async ({ frame }) => {
		await frame(0, ({ screen }) => screen.getByText('Ready'));
		await frame(125, ({ keyboard }) => keyboard.press('Enter'));
	});

	expect(clip.recording.frames).toEqual([
		{ timestamp: 0, eventCount: 1 },
		{ timestamp: 125, eventCount: 1 },
	]);
	const html = await render(clip, { inputs: true });
	expect(html).toContain('"inputs":[{"frame":1,"label":"Enter"}]');
});
