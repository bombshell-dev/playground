import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PNG } from 'pngjs';
import { createRecorder, createTerminal, type Recording } from 'ghostwright';
import { expect, onTestFinished, test, vi, type Mocked } from 'vitest';
import type { PointerCapture } from '../src/layers.ts';
import { png } from '../src/png.ts';
import { claimScreenshot, matchScreenshot } from '../src/screenshots.ts';
// oxlint-disable-next-line import/no-unassigned-import -- Install the screenshot matcher on Vitest's expect.
import '../src/vitest.ts';

const emptyRecording: Recording = {
	version: 1,
	viewport: { columns: 2, rows: 1, widthPixels: 20, heightPixels: 20 },
	events: [],
};
const red = png(Buffer.from([255, 0, 0, 255, 0, 0, 0, 255]), { width: 2, height: 1 });
const blue = png(Buffer.from([0, 0, 255, 255, 0, 0, 0, 255]), { width: 2, height: 1 });

async function fixture(): Promise<{
	baseline: string;
	evidence: string;
	snapshot: Parameters<typeof matchScreenshot>[0];
}> {
	const root = await mkdtemp(`${tmpdir()}/ghostwright-images-`);
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const key = `demo.test.ts/link.${process.platform}-${process.arch}`;
	return {
		baseline: `${root}/__screenshots__/${key}.png`,
		evidence: `${root}/.ghostwright/screenshots/${key}`,
		snapshot: {
			testPath: `${root}/demo.test.ts`,
			name: 'link',
			actual: red,
			recording: emptyRecording,
			update: 'none',
		},
	};
}

test('a missing CI baseline fails and preserves the rendered frame', async () => {
	const { snapshot, evidence, baseline } = await fixture();
	expect(await matchScreenshot(snapshot)).toContain('Missing screenshot');
	expect(await readFile(evidence + '/actual.png')).toEqual(red);
	await expect(readFile(baseline)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('a changed pixel produces a diff and only an explicit update replaces it', async () => {
	const { snapshot, evidence, baseline } = await fixture();
	expect(await matchScreenshot({ ...snapshot, update: 'new' })).toBeUndefined();
	const changed = { ...snapshot, actual: blue };
	expect(await matchScreenshot({ ...changed, update: 'new' })).toContain('1 of 2 pixels changed');
	expect(await readFile(baseline)).toEqual(red);
	expect(await readFile(evidence + '/expected.png')).toEqual(red);
	expect(await readFile(evidence + '/actual.png')).toEqual(blue);
	expect(JSON.parse(await readFile(evidence + '/recording.json', 'utf8'))).toEqual(emptyRecording);
	const diff = PNG.sync.read(await readFile(evidence + '/diff.png'));
	expect([...diff.data]).toEqual([255, 38, 130, 255, 0, 0, 0, 255]);
	expect(await matchScreenshot({ ...changed, update: 'all' })).toBeUndefined();
	expect(await readFile(baseline)).toEqual(blue);
	expect(await matchScreenshot(changed)).toBeUndefined();
	await expect(readdir(evidence)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('RGB rounding is opt-in and never masks an alpha change', async () => {
	const { snapshot, baseline } = await fixture();
	await matchScreenshot({ ...snapshot, update: 'new' });
	const compare = (rgba: number[], rgbTolerance?: number): Promise<string | undefined> =>
		matchScreenshot({
			...snapshot,
			actual: png(Buffer.from([...rgba, 0, 0, 0, 255]), { width: 2, height: 1 }),
			rgbTolerance,
		});

	expect(await compare([254, 0, 0, 255])).toContain('1 of 2 pixels changed');
	expect(await compare([254, 1, 1, 255], 1)).toBeUndefined();
	expect(await compare([255, 0, 2, 255], 1)).toContain('1 of 2 pixels changed');
	expect(await compare([255, 0, 0, 254], 1)).toContain('1 of 2 pixels changed');
	expect(await readFile(baseline)).toEqual(red);
	for (const value of [Number.NaN, -1, 0.5, 256])
		await expect(compare([255, 0, 0, 255], value)).rejects.toThrow('rgbTolerance');
});

test('PNG re-encoding is harmless and a resize reports both dimensions', async () => {
	const { snapshot } = await fixture();
	await matchScreenshot({ ...snapshot, update: 'new' });
	const actual = PNG.sync.write(PNG.sync.read(red), { filterType: 1 });
	expect(actual.equals(red)).toBe(false);
	expect(await matchScreenshot({ ...snapshot, actual })).toBeUndefined();
	const resized = png(Buffer.alloc(8), { width: 1, height: 2 });
	expect(await matchScreenshot({ ...snapshot, actual: resized })).toContain(
		'Expected 2×1, received 1×2',
	);
});

test('a screenshot name cannot escape the test directory', async () => {
	const { snapshot } = await fixture();
	await expect(matchScreenshot({ ...snapshot, name: '../other' })).rejects.toThrow(
		'Name the screenshot',
	);
});

test('an unrecorded screen and a disposed screen cannot use another terminal’s recorder', async () => {
	await using first = await createTerminal({ extensions: [createRecorder()] });
	await using other = await createTerminal();
	await expect(expect(other.screen).toMatchScreenshot('other')).rejects.toThrow('live screen');
	await first.close();
	await expect(expect(first.screen).toMatchScreenshot('closed')).rejects.toThrow('live screen');
});

function pointerCapture(): Mocked<PointerCapture> {
	return {
		frame: { lines: [], pointer: { shape: 'pointer' } } as const,
		withoutPointer: vi.fn(async () => red),
	};
}

test('only an approval or a mismatched pointer screenshot needs a second render', async () => {
	const { snapshot } = await fixture();
	const pointer = pointerCapture();
	const image = { ...snapshot, pointer };
	await matchScreenshot({ ...image, update: 'new' });
	expect(await matchScreenshot(image)).toBeUndefined();
	expect(pointer.withoutPointer).toHaveBeenCalledTimes(1);

	const changed = { ...image, actual: blue };
	const message = await matchScreenshot(changed);
	expect(message).toContain('Only the pointer overlay changed');
	expect(message).toContain('Terminal cells: unchanged');
	expect(pointer.withoutPointer).toHaveBeenCalledTimes(2);

	pointer.withoutPointer.mockResolvedValue(blue);
	expect(await matchScreenshot(changed)).toContain(
		'Terminal pixels changed with the pointer hidden',
	);
	await matchScreenshot({ ...changed, update: 'all' });
	expect(await matchScreenshot(image)).toContain('Only the pointer overlay changed');
});

test('a changed request and a pointer clipped by resize are visible in the failure', async () => {
	const { snapshot } = await fixture();
	const pointer = pointerCapture();
	const recording: Recording = {
		...snapshot.recording,
		events: [{ kind: 'move', column: 1, row: 0, timestamp: 0 }],
	};
	await matchScreenshot({ ...snapshot, pointer, recording, update: 'new' });
	const message = await matchScreenshot({
		...snapshot,
		actual: blue,
		pointer: { ...pointer, frame: { lines: [], pointer: { shape: 'text' } } },
		recording: {
			...recording,
			events: [
				...recording.events,
				{ kind: 'resize', viewport: { ...recording.viewport, columns: 1 }, timestamp: 1 },
				{ kind: 'resize', viewport: recording.viewport, timestamp: 2 },
			],
		},
	});
	expect(message).toContain('Pointer shape: pointer → text');
	expect(message).toContain('Pointer position: column 1, row 0 → hidden');
});

test('stale metadata or a failed replay cannot hide a visual mismatch', async () => {
	const { snapshot, baseline, evidence } = await fixture();
	const pointer = pointerCapture();
	await matchScreenshot({ ...snapshot, pointer, update: 'new' });
	pointer.withoutPointer.mockRejectedValueOnce(new Error('replay failed'));
	const changed = { ...snapshot, pointer, actual: blue };
	expect(await matchScreenshot(changed)).toContain('1 of 2 pixels changed');
	expect(await readFile(evidence + '/actual.png')).toEqual(blue);

	await writeFile(baseline, blue);
	const message = await matchScreenshot({ ...snapshot, pointer });
	expect(message).toContain('Pointer details unavailable');
	expect(message).not.toContain('Only the pointer overlay changed');
	await matchScreenshot({ ...snapshot, update: 'all' });
	await expect(readFile(baseline.replace(/\.png$/, '.json'))).rejects.toMatchObject({
		code: 'ENOENT',
	});
});

test('a PNG alone still compares and an explicit update can restore its pointer details', async () => {
	const { snapshot } = await fixture();
	await matchScreenshot({ ...snapshot, update: 'new' });
	const pointer = pointerCapture();
	const changed = { ...snapshot, pointer, actual: blue };
	expect(await matchScreenshot(changed)).toContain('1 of 2 pixels changed');
	expect(pointer.withoutPointer).not.toHaveBeenCalled();
	await matchScreenshot({ ...snapshot, pointer, update: 'all' });
	expect(await matchScreenshot(changed)).toContain('Only the pointer overlay changed');
});

test('a screenshot name belongs to one assertion in a file, even during updates', () => {
	const state = {};
	const task = { id: 'first' };
	claimScreenshot('Ready', { state, task });
	expect(() => claimScreenshot('Ready', { state, task })).toThrow('Duplicate screenshot');
	expect(() => claimScreenshot('ready', { state, task: { id: 'second' } })).toThrow('unique name');
	// A retry can replace its own failed evidence. A different file has its own names.
	claimScreenshot('Ready', {
		state,
		task: { id: task.id, result: { state: 'run', retryCount: 1 } },
	});
	claimScreenshot('Ready', { state: {}, task });
});

test('a drag stays pressed across a resize and wheel feedback lasts for one event', async () => {
	const { snapshot } = await fixture();
	const pointer = pointerCapture();
	const recording: Recording = {
		...emptyRecording,
		events: [
			{ kind: 'down', column: 1, row: 0, timestamp: 0 },
			{ kind: 'resize', viewport: { ...emptyRecording.viewport, columns: 1 }, timestamp: 1 },
			{ kind: 'move', column: 0, row: 0, timestamp: 2 },
			{ kind: 'wheel', column: 0, row: 0, deltaRows: -1, deltaColumns: 2, timestamp: 3 },
		],
	};
	await matchScreenshot({ ...snapshot, recording, pointer, update: 'new' });
	const changed = await matchScreenshot({
		...snapshot,
		pointer,
		actual: blue,
		recording: {
			...recording,
			events: [...recording.events, { kind: 'up', column: 0, row: 0, timestamp: 4 }],
		},
	});
	expect(changed).toContain('Mouse button: down → up');
	expect(changed).toContain('Mouse wheel: up-right → none');
});
