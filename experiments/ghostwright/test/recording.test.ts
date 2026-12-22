import { expect, test } from 'bun:test';
import { AssetIntegrityError } from '../src/errors.ts';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
// oxlint-disable-next-line no-restricted-imports -- Read the trace in this test's temporary directory.
import { join } from 'node:path';
import {
	createRecorder,
	parseRecording,
	recordingFor,
	createTerminal,
	streams,
	replayRecording,
	replayTrace,
	textLocator,
	withTerminal,
	type Recording,
	type RecordingFrame,
} from '../src/index.ts';

async function collect(
	recording: Recording,
	options?: Parameters<typeof replayRecording>[1],
): Promise<RecordingFrame[]> {
	const frames: RecordingFrame[] = [];
	for await (const frame of replayRecording(recording, options)) frames.push(frame);
	return frames;
}

test('a detached recording survives JSON, hover with no bytes and resize', async () => {
	const recorder = createRecorder();
	const terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 12, rows: 2 },
		extensions: [recorder],
	});
	const { appIO, mouse } = terminal;
	let before: Recording;
	try {
		appIO.output.write('see \x1b]8;;https://example.com\x07docs\x1b]8;;\x07 now');
		const link = textLocator('docs');
		await mouse.hover(link);
		before = recorder.snapshot();
		await mouse.hover(link, { control: true });
		await mouse.hover(link, { super: true });
		await mouse.hover(link);
		expect(appIO.input.read()).toBeNull();
		await terminal.resize({ columns: 4, rows: 3 });
		appIO.output.write('\x1b[2J\x1b[Hdone');
	} finally {
		await terminal.close();
	}
	expect(Object.isFrozen(before.events)).toBe(true);
	expect(before.events).toHaveLength(2);
	const recording = recorder.snapshot();
	const frames = await collect(parseRecording(JSON.stringify(recording)));
	expect(frames.map((f) => f.event.kind)).toEqual([
		'output',
		'move',
		'move',
		'move',
		'move',
		'resize',
		'output',
	]);
	expect(frames[1]!.pointer).toMatchObject({ column: 5, row: 0 });
	expect(frames[2]!.pointer?.control).toBe(true);
	expect(frames[3]!.pointer?.super).toBe(true);
	expect(frames[4]!.pointer?.super).toBeUndefined();
	expect(frames[2]!.screen).toBe(frames[0]!.screen);
	expect(frames[0]!.screen.lines[0]!.cells[4]!.hyperlink).toBe('https://example.com');
	expect(frames[5]!.pointer).toBeUndefined();
	expect(frames.at(-1)!.screen.lines[0]!.text).toBe('done');
	expect(frames.at(-1)!.screen.viewport.columns).toBe(4);
	expect((await collect(before)).at(-1)!.screen.lines[0]!.text).toBe('see docs now');
});

test('output preserves binary chunks and excludes keyboard input and registered OSC data', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			recorder,
			{
				id: 'meta',
				osc: {
					number: 7777,
					namespace: 'test',
					maxBufferedBytes: 128,
					decode: () => ({ protocolFrame: 1, value: null }),
				},
			},
		],
	});
	const { appIO, keyboard } = terminal;
	const bytes = Buffer.from('文字');
	appIO.output.write(bytes.subarray(0, 2));
	appIO.output.write(bytes.subarray(2));
	appIO.output.write('\x1b]7777;test;private\x07');
	await keyboard.type('secret');
	await keyboard.paste('also private', { trace: 'redact' });
	const recorded = recorder.snapshot();
	expect(recorded.events.map((e) => e.kind)).toEqual(['output', 'output']);
	const output = recorded.events.flatMap((e) =>
		e.kind === 'output' ? [Buffer.from(e.base64, 'base64')] : [],
	);
	expect(Buffer.concat(output)).toEqual(bytes);
	expect((await collect(recorded)).at(-1)!.screen.lines[0]!.text.trim()).toBe('文字');
});

test('a persisted PTY trace recovers the same display events without reinstalling the recorder', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-display-'));
	const recorder = createRecorder();
	try {
		await withTerminal(
			{
				command: process.execPath,
				args: ['-e', "process.stdout.write('docs');process.stdin.resume()"],
				trace: { policy: 'on', directory },
				extensions: [recorder],
			},
			async (terminal) => {
				const receipt = await terminal.mouse.hover(textLocator('docs'), { control: true });
				expect(receipt.bytesWritten).toBe(0);
				await terminal.mouse.click(textLocator('docs'));
				await terminal.mouse.wheel(textLocator('docs'), { deltaRows: 1 });
				await terminal.resize({ columns: 35, rows: 7 });
			},
		);
		const trace = await replayTrace(join(directory, (await readdir(directory))[0]!));
		const projected = trace.toRecording();
		expect(projected.backend).toEqual(recorder.snapshot().backend);
		const untimed = (r: Recording): unknown[] =>
			r.events.map(({ timestamp: _, ...event }) => event);
		expect(untimed(projected)).toEqual(untimed(recorder.snapshot()));
		expect(untimed(projected)).toContainEqual({
			kind: 'move',
			column: 1,
			row: 0,
			control: true,
		});
		expect((await collect(projected)).at(-1)!.screen.viewport).toEqual(
			trace.finalSnapshot.viewport,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('Super is never silently stripped from a terminal mouse report', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	terminal.appIO.output.write('\x1b[?1003h\x1b[?1006h');
	await expect(terminal.mouse.hover({ column: 0, row: 0 }, { super: true })).rejects.toMatchObject({
		code: 'GW_UNSUPPORTED_MODIFIER',
	});
	expect(terminal.appIO.input.read()).toBeNull();
});

test('a recorder never silently truncates an oversized capture', async () => {
	const recorder = createRecorder();
	let emit!: (bytes: Uint8Array) => void;
	await using terminal = await createTerminal({ transport: streams() });
	recorder.setup!({
		backend: { name: 'test', version: '1' },
		current: terminal.screen.current,
		onOutput(listener) {
			emit = listener;
			return () => {};
		},
		onAction: () => () => {},
		onFrame: () => () => {},
	});
	const start = recorder.snapshot();
	emit(new Uint8Array(4 * 1024 * 1024 + 1));
	expect(() => recorder.snapshot()).toThrow('incomplete');
	expect(start.events).toHaveLength(0);
});

test('saved recordings reject corrupt data and unsupported commands', () => {
	const parse = (events: unknown[]): Recording =>
		parseRecording(JSON.stringify({ version: 1, viewport: { columns: 8, rows: 2 }, events }));
	const move = { kind: 'move', timestamp: 2, column: 4, row: 1 };
	expect(() => parse([move, { ...move, timestamp: 1 }])).toThrow('timestamp');
	expect(() => parse([{ ...move, column: 8 }])).toThrow('pointer');
	expect(() => parse([{ ...move, kind: 'wheel', deltaRows: 0.5, deltaColumns: 0 }])).toThrow(
		'wheel',
	);
	expect(() => parse([{ kind: 'output', timestamp: 0, base64: '???' }])).toThrow('output');
	expect(() => parse([{ kind: 'write', timestamp: 0 }])).toThrow('event');
});

test('a pointer shape change publishes a revision without repainting the grid', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 10, rows: 2 },
		extensions: [recorder],
	});
	const { screen, appIO, mouse } = terminal;
	appIO.output.write('Link');
	await mouse.hover(textLocator('Link'));
	const before = screen.current();
	expect(before.pointer.shape).toBe('text');
	appIO.output.write('\x1b]22;poi');
	expect(screen.current()).toBe(before);
	appIO.output.write('nter\x1b\\');
	const link = screen.current();
	expect(link.pointer.shape).toBe('pointer');
	expect(Object.isFrozen(link.pointer)).toBe(true);
	expect(link.lines[0]).toBe(before.lines[0]);
	expect(link.lastVisualChangeAt).toBe(before.lastVisualChangeAt);
	expect(screen.revisions({ since: before.sequence })).toMatchObject([
		{ changedRows: [], visualChange: false },
	]);

	appIO.output.write('\x1b]22;pointer\x07');
	expect(screen.current()).toBe(link);
	appIO.output.write('\x1b]22;col-resize\x07');
	expect(screen.current().pointer.shape).toBe('col-resize');
	appIO.output.write('\x1b]22;default\x07');
	expect(screen.current().pointer.shape).toBe('default');
	const frames = await collect(parseRecording(JSON.stringify(recorder.snapshot())));
	expect(frames.map((f) => f.screen.pointer.shape)).toEqual([
		'text',
		'text',
		'text',
		'pointer',
		'pointer',
		'col-resize',
		'default',
	]);
	expect(frames.at(-1)!.pointer).toMatchObject({ column: 1, row: 0 });
});

test('button and wheel positions survive replay even when the app receives no reports', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	const { mouse, appIO } = terminal;
	const start = { column: 1, row: 2 };
	const end = { column: 5, row: 4 };
	await mouse.click(start);
	await mouse.drag(start, end);
	await mouse.wheel(end, { deltaRows: -2, deltaColumns: 1 });
	expect(appIO.input.read()).toBeNull();
	const recording = parseRecording(JSON.stringify(recorder.snapshot()));
	expect(recording.events.map(({ timestamp: _, ...event }) => event)).toEqual([
		{ kind: 'down', ...start },
		{ kind: 'up', ...start },
		{ kind: 'down', ...start },
		{ kind: 'move', ...end },
		{ kind: 'up', ...end },
		{ kind: 'wheel', ...end, deltaRows: -2, deltaColumns: 1 },
	]);
	expect((await collect(recording)).at(-1)!.pointer).toMatchObject(end);
});

test('portable replay can require the backend used for capture', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	terminal.appIO.output.write('Ready');
	const recording = parseRecording(JSON.stringify(recorder.snapshot()));
	expect(recording.backend?.name).toBe('ghostty');
	expect(recording.backend?.version).toMatch(/^[a-f0-9]{64}$/);
	expect(Object.isFrozen(recording.backend)).toBe(true);
	const strict = (input: Recording): Promise<RecordingFrame[]> =>
		collect(input, { requireMatchingBackend: true });
	expect((await strict(recording))[0]!.screen.lines[0]?.text.trim()).toBe('Ready');
	for (const backend of [
		undefined,
		{ name: 'ghostty', version: 'different' },
		{ name: 'other', version: recording.backend!.version },
	]) {
		const portable = parseRecording(JSON.stringify({ ...recording, backend }));
		expect((await collect(portable))[0]!.screen.lines[0]?.text.trim()).toBe('Ready');
		await expect(strict(portable)).rejects.toThrow('matching backend');
	}
});

test('parseRecording reports invalid JSON and producer metadata as integrity errors', () => {
	const json = JSON.stringify({
		version: 1,
		viewport: { columns: 1, rows: 1 },
		events: [],
		backend: { name: 'ghostty' },
	});
	for (const value of ['{', json]) expect(() => parseRecording(value)).toThrow(AssetIntegrityError);
});

test('the initial text shape is state, not evidence of a request', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	const { screen, appIO } = terminal;
	const initial = screen.current();
	expect(initial.pointer.shape).toBe('text');
	appIO.output.write('\x1b]22;text\x07');
	expect(screen.current()).toBe(initial);
	expect(recordingFor(screen).events).toHaveLength(1);
	expect(recordingFor(screen)).toEqual(recorder.snapshot());
});

test('a live screen follows only its own recording until disposal', async () => {
	const recorder = createRecorder();
	await using first = await createTerminal({ transport: streams(), extensions: [recorder] });
	await using second = await createTerminal({
		transport: streams(),
		extensions: [createRecorder()],
	});
	const empty = recordingFor(first.screen);
	const final = await replayRecording(empty).next();
	expect(final.done).toBe(true);
	expect(final.value).toMatchObject({ pointer: { shape: 'text' } });
	first.appIO.output.write('ready');
	await first.mouse.hover(textLocator('ready'));
	expect(recordingFor(first.screen).events.map((event) => event.kind)).toEqual(['output', 'move']);
	expect(recordingFor(second.screen)).toEqual(empty);
	await first.close();
	expect(() => recordingFor(first.screen)).toThrow('live screen');
	expect(recorder.snapshot().events).toHaveLength(2);
});

test('draw marks preserve empty and batched draws independently of the event clock', async () => {
	const recorder = createRecorder();
	expect(() => recorder.markFrame(0)).toThrow('Attach');
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	recorder.markFrame(0);
	terminal.appIO.output.write('a');
	terminal.appIO.output.write('b');
	recorder.markFrame(0);
	const before = recordingFor(terminal.screen);
	recorder.markFrame(15.625);
	const saved = parseRecording(JSON.stringify(recorder.snapshot()));
	expect(before.frames).toHaveLength(2);
	expect(saved.frames).toEqual([
		{ eventCount: 0, timestamp: 0 },
		{ eventCount: 2, timestamp: 0 },
		{ eventCount: 2, timestamp: 15.625 },
	]);
	expect(Object.isFrozen(saved.frames)).toBe(true);
	expect(Object.isFrozen(saved.frames![0])).toBe(true);
	expect(saved.events).toEqual(before.events);
	expect((await collect(saved)).map(({ screen }) => screen.lines[0]!.text.trim())).toEqual([
		'a',
		'ab',
	]);
	expect(() => recorder.markFrame(15)).toThrow('Invalid');
	for (const frame of [
		null,
		{},
		{ timestamp: 20, eventCount: 3 },
		{ timestamp: 21, eventCount: 1 },
		{ timestamp: -1, eventCount: 2 },
	]) {
		expect(() =>
			parseRecording(JSON.stringify({ ...saved, frames: [...saved.frames!, frame] })),
		).toThrow(AssetIntegrityError);
	}
});
