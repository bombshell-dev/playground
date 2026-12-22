import { render } from 'ghostwright/viewer';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
	createRecorder,
	createTerminal,
	streams,
	parseRecording,
	replayTrace,
	withTerminal,
} from 'ghostwright';
import { expect, onTestFinished, test, vi } from 'vitest';
import { ghostty, renderFrames, screenshot } from '../src/index.ts';
import type * as screenshots from '../src/screenshots.ts';
// oxlint-disable-next-line import/no-unassigned-import -- Install the screenshot matcher on Vitest's expect.
import '../src/vitest.ts';

const fixture = vi.hoisted(() => ({ testPath: '' }));
vi.mock('../src/screenshots.ts', async (importOriginal) => {
	const original = await importOriginal<typeof screenshots>();
	return {
		...original,
		matchScreenshot: (input: Parameters<typeof original.matchScreenshot>[0]) =>
			original.matchScreenshot({ ...input, testPath: fixture.testPath, update: 'new' }),
	};
});

test('missing renderer identifies the executable and the build command', async () => {
	vi.stubEnv('GHOSTWRIGHT_RENDERER', '/missing/ghostwright/renderer');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const recording = parseRecording(
		JSON.stringify({ version: 1, viewport: { columns: 2, rows: 1 }, events: [] }),
	);
	await expect(screenshot(recording)).rejects.toMatchObject({
		code: 'GW_RENDER_FAILED',
		message: expect.stringMatching(
			/\/missing\/ghostwright\/renderer.*pnpm --filter @ghostwright\/ghostty build:native/,
		),
		cause: expect.objectContaining({ code: 'ENOENT' }),
	});
});

test.runIf(process.env.GHOSTWRIGHT_NATIVE === '1')(
	'live, JSON and trace assertions preserve the same pointer pixels and diagnostics',
	async () => {
		const directory = await mkdtemp(`${tmpdir()}/ghostwright-recording-matcher-`);
		onTestFinished(() => rm(directory, { recursive: true, force: true }));
		fixture.testPath = `${directory}/screen.test.ts`;
		const recorder = createRecorder();
		await withTerminal(
			{
				command: process.execPath,
				args: [
					'-e',
					"process.stdout.write('\\x1b[?25l\\x1b]22;pointer\\x07link');process.stdin.resume()",
				],
				viewport: { columns: 9, rows: 2 },
				trace: { policy: 'on', directory: directory + '/trace' },
				extensions: [recorder],
			},
			async (terminal) => {
				await terminal.screen.findByText('link');
				await terminal.mouse.hover({ column: 2, row: 0 });
				await expect(terminal.screen).toMatchScreenshot('live', { pointer: true });
			},
		);
		const saved = parseRecording(JSON.stringify(recorder.snapshot()));
		await expect(saved).toMatchScreenshot('saved', { pointer: true });
		const [trace] = await readdir(directory + '/trace');
		const replay = await replayTrace(`${directory}/trace/${trace}`);
		await expect(replay.toRecording()).toMatchScreenshot('trace', { pointer: true });
		const path = `${directory}/__screenshots__/screen.test.ts`;
		for (const extension of ['png', 'json']) {
			const baseline = (name: string): Promise<Buffer> =>
				readFile(`${path}/${name}.${process.platform}-${process.arch}.${extension}`);
			expect(await baseline('saved')).toEqual(await baseline('live'));
			expect(await baseline('trace')).toEqual(await baseline('live'));
		}
	},
);

test.runIf(process.env.GHOSTWRIGHT_NATIVE === '1')(
	'native playback follows marked draws, including a blank start and an unchanged draw',
	async () => {
		const recorder = createRecorder();
		await using terminal = await createTerminal({
			transport: streams(),
			viewport: { columns: 8, rows: 2 },
			extensions: [recorder],
		});
		recorder.markFrame(0);
		terminal.appIO.output.write('A');
		terminal.appIO.output.write('B');
		recorder.markFrame(0);
		recorder.markFrame(15.625);
		const recording = parseRecording(JSON.stringify(recorder.snapshot()));
		const frames = await renderFrames(recording);
		expect(frames.map(({ timestamp }) => timestamp)).toEqual([0, 0, 15.625]);
		expect(frames[0]!.png).not.toEqual(frames[1]!.png);
		expect(frames[1]!.png).toEqual(await screenshot(recording));
		expect(frames[2]!.png).toEqual(frames[1]!.png);
	},
);

test.runIf(process.env.GHOSTWRIGHT_NATIVE === '1')(
	'the viewer renders the selected draws at 2× with preceding setup and a resize',
	async () => {
		await using terminal = await createTerminal({
			transport: streams(),
			viewport: { columns: 8, rows: 2 },
			renderer: ghostty({ pointer: true }),
		});
		const { output } = terminal.appIO;
		output.write('Total: ');
		const clip = await terminal.capture(async ({ frame }) => {
			await frame(0, () => {
				output.write('1');
				output.write('2');
			});
			await frame(125, () => {});
			await frame(250, async ({ mouse, resize }) => {
				await resize({ columns: 12, rows: 3 });
				await mouse.hover({ column: 4, row: 1 });
			});
		});
		const html = await render(clip);
		const data = JSON.parse(html.match(/id="data">([^<]+)<\/script>/)![1]!);
		expect(data.pixelRatio).toBe(2);
		expect(data.frames.map((frame: { timestamp: number }) => frame.timestamp)).toEqual([
			0, 125, 250,
		]);
		expect(Object.keys(data.states)).toEqual(['3', '5']);
		const image = (id: number): Buffer => Buffer.from(JSON.parse(data.states[id]).image, 'base64');
		const initial = {
			...clip.recording,
			frames: undefined,
			events: clip.recording.events.slice(0, 3),
		};
		expect(image(3)).toEqual(await screenshot(initial, { pixelRatio: 2 }));
		expect(image(5)).toEqual(await screenshot(clip.recording, { pixelRatio: 2, pointer: true }));
		const standard = await screenshot(initial);
		expect(image(3).readUInt32BE(16)).toBeGreaterThan(standard.readUInt32BE(16) * 1.8);
		expect(image(3).readUInt32BE(20)).toBeGreaterThan(standard.readUInt32BE(20) * 1.8);
	},
);
