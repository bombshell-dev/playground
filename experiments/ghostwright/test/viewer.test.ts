import { expect, test } from 'bun:test';
import {
	createRecorder,
	createTerminal,
	failedCapture,
	type Recording,
	type RecordingRenderer,
} from '../src/index.ts';
import { presentationFrames, render, renderRecordingHtml } from '../src/viewer.ts';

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

test('render uses the terminal default only at export and passes it display data alone', async () => {
	const calls: Recording[] = [];
	await using terminal = await createTerminal({
		viewport: { columns: 8, rows: 2 },
		renderer: async (recording) => {
			calls.push(recording);
			return { images: [Buffer.from('default')], pixelRatio: 2 };
		},
	});
	const clip = await terminal.capture({ input: 'bytes' }, async ({ keyboard }) => {
		await keyboard.type('hidden');
		terminal.appIO.output.write('Ready');
	});
	await terminal.close();
	expect(calls).toHaveLength(0);

	const html = await render(clip);
	expect(calls).toEqual([clip.recording]);
	expect(html).not.toContain(Buffer.from('hidden').toString('base64'));
	expect(html).toContain('"pixelRatio":2');
	expect(html).toContain(Buffer.from('default').toString('base64'));

	const renderer: RecordingRenderer = async () => ({ images: [Buffer.from('override')] });
	expect(await render(clip, { renderer })).toEqual(await render(clip.recording, { renderer }));
	expect(await render(clip, { renderer: null })).toEqual(await render(clip.recording));
	expect(calls).toHaveLength(1);
});

test('a failed capture retains the renderer without running it during failure handling', async () => {
	const error = new TypeError('Missing confirmation');
	const renderer: RecordingRenderer = async () => ({ images: [] });
	await using terminal = await createTerminal({ renderer });
	await expect(
		terminal.capture(() => {
			throw error;
		}),
	).rejects.toBe(error);
	const evidence = failedCapture(error)!;
	expect(evidence.renderer).toBe(renderer);
	await expect(render(evidence)).rejects.toThrow('one PNG');
	await expect(
		render(evidence, { renderer: async () => ({ images: [Buffer.alloc(1)], pixelRatio: 0 }) }),
	).rejects.toThrow('pixel ratio');
});
