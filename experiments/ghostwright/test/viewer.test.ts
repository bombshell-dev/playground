import { expect, test } from 'bun:test';
import { createRecorder, createTerminal } from '../src/index.ts';
import { presentationFrames, renderRecordingHtml } from '../src/viewer.ts';

test('viewer keeps duplicate draws, conceals hidden cells and embeds only inert data', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		viewport: { columns: 5, rows: 2 },
		extensions: [recorder],
	});
	recorder.markFrame(0);
	terminal.appIO.output.write('\x1b[31m界\x1b[8mX');
	recorder.markFrame(0);
	recorder.markFrame(125);
	const title = '</script><script>alert(1)</script>';
	const html = await renderRecordingHtml(recorder.snapshot(), { title });
	expect(html).not.toContain(title);
	const data = JSON.parse(html.match(/id="data">([^<]+)<\/script>/)![1]!);
	expect(data.title).toBe(title);
	expect(data.frames.map((f: { timestamp: number }) => f.timestamp)).toEqual([0, 0, 125]);
	expect(Object.keys(data.states)).toEqual(['0', '1']);
	const row = JSON.parse(data.states[1]).cells[0];
	expect(row[0]).toMatchObject({ text: '界', width: 2, fg: 'palette:1' });
	expect(row[2].text).toBe(' ');
});

test('a recording without marks uses the capture timestamps', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ extensions: [recorder] });
	await expect(renderRecordingHtml(recorder.snapshot())).rejects.toThrow('at least one frame');
	terminal.appIO.output.write('before');
	await terminal.resize({ columns: 20, rows: 2 });
	const recording = recorder.snapshot();
	expect(presentationFrames(recording)).toEqual(
		recording.events.map(({ timestamp }, i) => ({ timestamp, eventCount: i + 1 })),
	);
	expect(await renderRecordingHtml(recording)).toContain('Capture');
	await expect(renderRecordingHtml(recording, { images: [] })).rejects.toThrow('one PNG');
});
