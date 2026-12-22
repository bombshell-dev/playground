import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { expect, test } from 'bun:test';
import { TerminalAssertionError } from '../src/errors.ts';
import { run, type Operation } from 'effection';
import { withTerminal } from '../src/effection/index.ts';
import {
	createRecorder,
	failedRecording,
	captureProgram,
	type TerminalProgram,
	textContains,
	textLocator,
	withTerminal as withAsyncTerminal,
	createTerminal,
	streams,
	parseRecording,
	replayRecording,
	type Frame,
	type EffectionTerminal,
	type InProcessExecution,
} from '../src/index.ts';
import { renderRecordingHtml } from '../src/viewer.ts';

test('a clip replays earlier output but presents only the chosen draws', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	const { output } = terminal.appIO;
	output.write('setup only\r\x1b[2K');
	output.write('Total: \x1b[31m');
	recorder.markFrame(2000);
	const clip = await terminal.capture(async ({ frame }) => {
		await frame(0, () => {
			output.write('1');
			output.write('2');
		});
		await frame(125, () => {});
		await frame(250, () => output.write('\b3'));
	});
	output.write('later');
	const recording = parseRecording(JSON.stringify(clip.recording));
	expect(recording.frames).toEqual([
		{ eventCount: 4, timestamp: 0 },
		{ eventCount: 4, timestamp: 125 },
		{ eventCount: 5, timestamp: 250 },
	]);
	expect(clip.baseline.screen.lines[0]!.text.trim()).toBe('Total:');
	expect(clip.observations).toHaveLength(3);
	const screens = [];
	for await (const { screen } of replayRecording(recording)) screens.push(screen);
	expect(screens.at(-1)!.lines[0]!.text.trim()).toBe('Total: 13');
	expect(screens.at(-1)!.lines).toEqual(clip.observations.at(-1)!.screen.lines);
	const html = await renderRecordingHtml(recording);
	const data = JSON.parse(html.match(/id="data">([^<]+)<\/script>/)![1]!);
	expect(Object.keys(data.states)).toEqual(['4', '5']);
	expect(recorder.snapshot().frames).toEqual([{ eventCount: 2, timestamp: 2000 }]);
});

test('nested scopes share terminal state and keep separate timelines', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { output } = terminal.appIO;
	const outer = await terminal.capture(async ({ capture, frame }) => {
		await frame(0, () => output.write('A'));
		const inner = await capture(async ({ frame: innerFrame }) => {
			await innerFrame(0, () => output.write('B'));
			await innerFrame(50, () => output.write('C'));
		});
		expect(inner.recording.frames).toEqual([
			{ timestamp: 0, eventCount: 2 },
			{ timestamp: 50, eventCount: 3 },
		]);
		await frame(125, () => output.write('D'));
	});
	expect(outer.recording.frames).toEqual([
		{ timestamp: 0, eventCount: 1 },
		{ timestamp: 125, eventCount: 4 },
	]);
	expect(terminal.screen.getByText('ABCD').text()).toBe('ABCD');
});

test('without frame calls use the event clock, including an idle scope', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { output } = terminal.appIO;
	output.write('A');
	const idle = await terminal.capture(() => {});
	expect(idle.recording.frames).toEqual([{ timestamp: 0, eventCount: 1 }]);
	const clip = await terminal.capture(() => {
		output.write('B');
		output.write('C');
	});
	expect(clip.recording.frames?.map((mark) => mark.eventCount)).toEqual([2, 3]);
	expect(clip.recording.frames![1]!.timestamp - clip.recording.frames![0]!.timestamp).toBeCloseTo(
		clip.recording.events[2]!.timestamp - clip.recording.events[1]!.timestamp,
	);
});

test('failed scopes release the child and keep session evidence', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	let escaped!: Frame;
	let child!: AbortSignal;
	await expect(
		terminal.capture(async ({ frame, signal }) => {
			child = signal;
			escaped = frame;
			await frame(0, () => terminal.appIO.output.write('A'));
			throw new TerminalAssertionError('original failure');
		}),
	).rejects.toThrow('original failure');
	expect(child.aborted).toBe(true);
	await expect(escaped(25, () => terminal.appIO.output.write('B'))).rejects.toThrow();
	expect(recorder.snapshot().events).toHaveLength(1);
	expect(terminal.screen.getByText('A').text()).toBe('A');
});

test('evicted history and invalid draw boundaries fail before running the action', async () => {
	await using plain = await createTerminal({ transport: streams(), history: { maxRawBytes: 1 } });
	plain.appIO.output.write('lost');
	let draws = 0;
	await expect(
		plain.capture(() => {
			draws++;
		}),
	).rejects.toThrow('reconstruct');
	await using t = await createTerminal({ transport: streams() });
	await expect(
		t.capture(async ({ frame }) => {
			await frame(10, () => {});
			await frame(9, () => draws++);
		}),
	).rejects.toThrow('Invalid recording frame time');
	expect(draws).toBe(0);
	await expect(
		t.capture(async ({ frame }) => {
			await frame(0, () => {});
			t.appIO.output.write('unmarked');
		}),
	).rejects.toThrow('Output after the last frame');
});

test('Effection waits for the visible result of a PTY action before marking the draw', async () => {
	await run(function* () {
		yield* withTerminal(
			{
				command: process.execPath,
				args: [
					'-e',
					`process.stdin.setRawMode(true);process.stdin.on('data',()=>process.stdout.write('Saved'));process.stdout.write('Ready ')`,
				],
				trace: 'off',
			},
			function* (t) {
				yield* t.screen.findByText('Ready');
				function* save({ keyboard, screen }: EffectionTerminal): Operation<string> {
					yield* keyboard.press('Enter');
					return (yield* screen.findByText('Saved')).text();
				}
				const clip = yield* t.capture(function* ({ frame }) {
					yield* frame(0, ({ screen }) => screen.findByText('Ready'));
					return yield* frame(125, save);
				});
				expect(clip.value).toBe('Saved');
				expect(clip.recording.frames?.map((mark) => mark.timestamp)).toEqual([0, 125]);
				expect(clip.observations.at(-1)!.screen.lines[0]!.text.trim()).toBe('Ready Saved');
			},
		);
	});
});

test('a failed draw leaves the parent usable and never advances the timeline', async () => {
	const recorder = createRecorder();
	await using t = await createTerminal({ transport: streams(), extensions: [recorder] });
	let signal!: AbortSignal;
	const clip = await t.capture(async (child) => {
		signal = child.signal;
		await expect(
			child.frame(100, () => {
				throw new TerminalAssertionError('draw failed');
			}),
		).rejects.toThrow('draw failed');
		await child.frame(0, () => t.appIO.output.write('ready'));
	});
	expect(signal.aborted).toBe(true);
	expect(clip.recording.frames).toEqual([{ timestamp: 0, eventCount: 1 }]);
	expect(recorder.snapshot().frames).toBeUndefined();
});

test('an active draw owns its boundary until it finishes', async () => {
	await using t = await createTerminal({ transport: streams() });
	const clip = await t.capture(async ({ frame }) => {
		await frame(0, async () => {
			await expect(frame(5, () => {})).rejects.toThrow('Finish the previous frame');
			t.appIO.output.write('done');
		});
	});
	expect(clip.recording.frames).toEqual([{ timestamp: 0, eventCount: 1 }]);
});

test('a reusable action produces a value with or without recording', async () => {
	const saved = textLocator('Saved');
	const save: TerminalProgram<string> = function* ({ capture }) {
		const result = yield* capture(
			{ until: saved.satisfies(textContains('Saved')) },
			function* ({ keyboard }) {
				yield* keyboard.press('Enter');
			},
		);
		return saved.resolve(result.observations.at(-1)!)[0]!.text();
	};
	const recordSave = captureProgram(save);
	const timedSave = captureProgram(function* ({ frame }) {
		return yield* frame(125, save);
	});
	for (const label of ['Ready', 'Start']) {
		await using t = await createTerminal({ transport: streams() });
		const { input, output } = t.appIO;
		output.write(label);
		input.on('data', () => {
			output.write('\rSaving');
			output.write('\rSaved ');
		});
		const plain = await t.execute(save);
		const clip = await t.execute(recordSave);
		expect(plain).toBe('Saved');
		expect(clip.value).toBe(plain);
		expect(clip.recording.frames?.map((mark) => mark.eventCount)).toEqual([4, 5]);
		expect(clip.observations[0]!.screen.lines[0]!.text.trim()).toBe('Saving');
		const timed = await t.execute(timedSave);
		expect(timed.value).toBe(plain);
		expect(timed.recording.frames).toEqual([{ timestamp: 125, eventCount: 7 }]);
	}
});

test('automatic recording filters split descriptions, replays resize and hover and leaves typed input out', async () => {
	let decodes = 0;
	await using t = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'private',
				osc: {
					number: 7777,
					namespace: 'test',
					maxBufferedBytes: 128,
					decode: () => ({ protocolFrame: ++decodes, value: null }),
				},
			},
		],
	});
	t.appIO.output.write('A\x1b]7777;te');
	t.appIO.output.write('st;secret\x07B');
	await t.resize({ columns: 12, rows: 3 });
	await t.mouse.hover({ column: 1, row: 0 });
	await t.keyboard.type('not displayed');
	const clip = await t.capture(async ({ frame }) => {
		await frame(0, () => t.appIO.output.write('C'));
		return 'ok';
	});
	expect(clip.value).toBe('ok');
	expect(decodes).toBe(1);
	expect(clip.recording.events.map((e) => e.kind)).toEqual([
		'output',
		'output',
		'resize',
		'move',
		'output',
	]);
	expect(
		clip.recording.events.flatMap((e) =>
			e.kind === 'output' ? [Buffer.from(e.base64, 'base64').toString()] : [],
		),
	).toEqual(['A', 'B', 'C']);
	const states = [];
	for await (const state of replayRecording(clip.recording)) states.push(state);
	expect(states.at(-1)!.screen.lines).toEqual(t.screen.current().lines);
	expect(states.at(-1)!.pointer?.column).toBe(1);
});

test('an assertion in the failed frame retains the exact screen and original error', async () => {
	const failure = Object.freeze(new TerminalAssertionError('unexpected color'));
	await using t = await createTerminal({ transport: streams() });
	const { output } = t.appIO;
	output.write('before\r\x1b[2K');
	const task = t.capture(async ({ frame }) => {
		await frame(0, () => output.write('A'));
		await frame(125, () => {
			output.write('B');
			throw failure;
		});
	});
	await expect(task).rejects.toBe(failure);
	output.write('C');
	const clip = failedRecording(failure)!;
	expect(clip.frames).toEqual([
		{ timestamp: 0, eventCount: 2 },
		{ timestamp: 125, eventCount: 3 },
	]);
	const screens = [];
	for await (const step of replayRecording(clip)) screens.push(step.screen);
	expect(screens.at(-1)!.lines[0]!.text.trim()).toBe('AB');
	expect(t.screen.current().lines[0]!.text.trim()).toBe('ABC');
	expect(failedRecording('unrelated')).toBeUndefined();
});

test('failure traces include the innermost scoped recording', async () => {
	const directory = await mkdtemp(tmpdir() + '/ghostwright-clip-');
	const failure = new TerminalAssertionError('failed assertion');
	try {
		await expect(
			withAsyncTerminal(
				{
					command: process.execPath,
					args: ['-e', "process.stdout.write('Ready');process.stdin.resume()"],
					trace: { directory },
				},
				async (terminal) => {
					await terminal.screen.findByText('Ready');
					await terminal.capture(async ({ capture }) => {
						await capture(async ({ frame }) => {
							await frame(12, () => {});
							await frame(45, () => {
								throw failure;
							});
						});
					});
				},
			),
		).rejects.toBe(failure);
		const json = await readFile(failure.tracePath + '/recording.json', 'utf8');
		const recording = parseRecording(json);
		expect(recording.frames?.map((f) => f.timestamp)).toEqual([12, 45]);
		expect(recording).toEqual(failedRecording(failure)!);
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
});

test('a later scope can throw the same error and produce fresh evidence', async () => {
	const failure = new TerminalAssertionError('same assertion');
	await using t = await createTerminal({ transport: streams() });
	for (const time of [12, 34]) {
		await expect(
			t.capture(async ({ frame }) => {
				await frame(time, () => {
					throw failure;
				});
			}),
		).rejects.toBe(failure);
		expect(failedRecording(failure)?.frames).toEqual([{ timestamp: time, eventCount: 0 }]);
	}
});

test('expired recording evidence never replaces a thrown assertion', async () => {
	const failure = new TerminalAssertionError('original assertion');
	await using t = await createTerminal({ transport: streams(), history: { maxRawBytes: 1 } });
	await expect(
		t.capture(() => {
			t.appIO.output.write('too much');
			throw failure;
		}),
	).rejects.toBe(failure);
	expect(failedRecording(failure)).toBeUndefined();
});

test('the same save action returns a value and a shareable replay', async () => {
	async function save({ keyboard, screen }: InProcessExecution): Promise<string> {
		await keyboard.press('Enter');
		return (await screen.findByText('Saved')).text();
	}
	await using t = await createTerminal({ transport: streams() });
	const { input, output } = t.appIO;
	const erased = 'previously visible';
	output.write(erased + '\r\x1b[2KReady');
	input.on('data', () => {
		output.write('\rSaving');
		output.write('\rSaved ');
	});
	const { value, recording } = await t.capture(save);
	expect(value).toBe('Saved');
	const first = recording.events[0]!;
	if (first.kind !== 'output') throw new TerminalAssertionError('expected setup output');
	expect(Buffer.from(first.base64, 'base64').toString()).toContain(erased);
	const html = await renderRecordingHtml(recording);
	expect(html).not.toContain(first.base64);
	const data = JSON.parse(html.match(/id="data">([^<]+)<\/script>/)![1]!);
	expect(data.events).toBeUndefined();
	const text = Object.values<string>(data.states).map((state) =>
		JSON.parse(state)
			.cells[0].map((cell: { text: string }) => cell.text)
			.join('')
			.trim(),
	);
	expect(text).toEqual(['Saving', 'Saved']);
	output.write('\rReady');
	const clip = await t.capture(async ({ frame }) => {
		await frame(0, ({ screen }) => screen.findByText('Ready'));
		return frame(125, save);
	});
	expect(clip.value).toBe(value);
	expect(clip.recording.frames).toEqual([
		{ timestamp: 0, eventCount: 4 },
		{ timestamp: 125, eventCount: 6 },
	]);
});

test('failure trace persistence preserves a frozen exception', async () => {
	const directory = await mkdtemp(tmpdir() + '/ghostwright-clip-');
	const failure = Object.freeze(new TerminalAssertionError('frozen'));
	try {
		await expect(
			withAsyncTerminal(
				{ command: process.execPath, args: ['-e', 'process.stdin.resume()'], trace: { directory } },
				async (terminal) => {
					await terminal.capture(() => {
						throw failure;
					});
				},
			),
		).rejects.toBe(failure);
		expect(failedRecording(failure)?.frames).toEqual([{ timestamp: 0, eventCount: 0 }]);
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
});

test('a condition that never matches leaves a replay of the timeout', async () => {
	await using t = await createTerminal({ transport: streams() });
	const saved = textLocator('Saved').satisfies(textContains('Saved'));
	const failure = await t
		.capture({ until: saved, timeoutMs: 50 }, () => {
			t.appIO.output.write('Saving');
		})
		.catch((cause: unknown) => cause);
	expect(failure).toMatchObject({ code: 'GW_CAPTURE_TIMEOUT' });
	t.appIO.output.write('\rSaved ');
	const recording = failedRecording(failure)!;
	expect(recording.events).toHaveLength(1);
	for await (const { screen } of replayRecording(recording))
		expect(screen.lines[0]!.text.trim()).toBe('Saving');
	expect(t.screen.getByText('Saved').text()).toBe('Saved');
});

test('a missing status persists the timed-out clip alongside the failure trace', async () => {
	const directory = await mkdtemp(tmpdir() + '/ghostwright-timeout-');
	try {
		const saved = textLocator('Saved').satisfies(textContains('Saved'));
		const failure = await withAsyncTerminal(
			{
				command: process.execPath,
				args: ['-e', "process.stdout.write('Saving');process.stdin.resume()"],
				trace: { directory },
			},
			async (terminal) => {
				await terminal.screen.findByText('Saving');
				await terminal.capture({ until: saved, timeoutMs: 50 }, () => {});
			},
		).catch((cause: unknown) => cause);
		expect(failure).toMatchObject({ code: 'GW_CAPTURE_TIMEOUT' });
		if (!(failure instanceof Error && 'tracePath' in failure)) throw failure;
		const recording = parseRecording(await readFile(failure.tracePath + '/recording.json', 'utf8'));
		expect(recording).toEqual(failedRecording(failure)!);
		expect(recording.frames).toEqual([{ timestamp: 0, eventCount: recording.events.length }]);
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
});
