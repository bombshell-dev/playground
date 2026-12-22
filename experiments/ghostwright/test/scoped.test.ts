import { expect, test } from 'bun:test';
import { createRunnerMatchers } from '../src/runner-matchers.ts';
import { run } from 'effection';
import { withTerminal as withEffectionTerminal } from '../src/effection/index.ts';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
// oxlint-disable-next-line no-restricted-imports -- mkdtemp and readdir return filesystem paths.
import { join } from 'node:path';
import {
	withTerminal,
	defineLocator,
	defineMatchers,
	all,
	textContains,
	cursorInside,
	edgeHasStyle,
	sequence,
	settled,
	replayTrace,
	replayRecording,
	failedRecording,
	type TerminalExtensionDefinition,
	type TerminalLaunchOptions,
	type RegionInspection,
} from '../src/index.ts';

// A protocol-compatible application, not a mocked terminal or client. Each key
// causes named render commits on the real PTY. No timers drive the scenario.
const application = String.raw`
process.stdin.setRawMode(true);
function render(frame, column, text, focused = false) {
  const paint = '\x1b[2J\x1b[1;' + (column + 1) + 'H' + text;
  const description = { frame, bounds: { column, row: 0, width: 8, height: 1 }, focused };
  const osc = '\x1b]7777;rig;v=1;' + Buffer.from(JSON.stringify(description)).toString('base64url') + '\x1b\\';
  return paint + osc;
}
process.stdin.on('data', bytes => {
  for (const key of bytes.toString()) {
    if (key === 'm') process.stdout.write(render(2, 10, 'Loading') + render(3, 20, 'Saved'));
    if (key === 'f') process.stdout.write(render(2, 0, 'Ready', true));
    if (key === 'x') process.exit(0);
  }
});
process.stdout.write(render(1, 0, 'Ready'));
`;
interface Description {
	frame: number;
	bounds: { column: number; row: number; width: number; height: number };
	focused: boolean;
}
const extension: TerminalExtensionDefinition<Description> = {
	id: 'rig',
	osc: {
		number: 7777,
		namespace: 'rig',
		maxBufferedBytes: 4096,
		decode(message) {
			const description: Description = JSON.parse(
				Buffer.from(Buffer.from(message.payload).toString(), 'base64url').toString(),
			);
			return { protocolFrame: description.frame, value: description };
		},
	},
};
const field = defineLocator<Description>('rig', 'field', (description) => [description.bounds]);
const launch = (): TerminalLaunchOptions => ({
	command: process.execPath,
	args: ['-e', application],
	extensions: [extension],
	trace: 'off' as const,
});

test('capture preserves paired moving geometry and historical cursor evidence', async () => {
	await withTerminal(launch(), async (t) => {
		const before = await t.screen.findBy(field);
		expect(before.text()).toContain('Ready');
		const recording = await t.capture(
			{ until: field.satisfies(textContains('Saved')) },
			async (scope) => {
				await scope.keyboard.type('m');
			},
		);
		const described = recording.observations.filter((o) => o.kind === 'extension');
		expect(described.map((o) => field.resolve(o)[0]!.bounds.column)).toEqual([10, 20]);
		expect(field.resolve(described[0]!)[0]!.text()).toContain('Loading');
		expect(field.resolve(described[1]!)[0]!.text()).toContain('Saved');
		expect(field.resolve(recording.baseline!)[0]!.text()).toContain('Ready');
		const current = t.screen.getBy(field);
		expect(current.text()).toContain('Saved');

		// Saved cursor evidence stays paired with its original input geometry,
		// even after the live application moves the field and cursor elsewhere.
		const loading = field.resolve(described[0]!)[0]!;
		expect(before.cursor().column).toBe('Ready'.length);
		expect(loading.cursor().column).toBe(loading.bounds.column + 'Loading'.length);
		expect(current.cursor().column).toBe(current.bounds.column + 'Saved'.length);
	});
});

test('a description cannot make a false visual assertion pass', async () => {
	await withTerminal(launch(), async (t) => {
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
		const recording = await t.capture(
			{ until: field.satisfies(textContains('Ready')) },
			async (scope) => {
				await scope.keyboard.type('f');
			},
		);
		const observation = recording.observations.at(-1)!;
		const region = field.resolve(observation)[0]!;
		expect(edgeHasStyle('top', { foreground: '#ffffff' })(region).pass).toBe(false);
	});
});

test('custom matchers compose terminal evidence and preserve typed arguments', async () => {
	const matchers = createRunnerMatchers(
		defineMatchers({
			toShow(actual: RegionInspection, text: string) {
				return all(textContains(text), cursorInside({ visible: true }))(actual);
			},
		}),
	);
	await withTerminal(launch(), async (t) => {
		const found = await t.screen.findBy(field);
		expect(matchers.toShow.call({}, found, 'Ready').pass).toBe(true);
		expect(matchers.toShow.call({}, found, 'Missing').pass).toBe(false);
	});
});

test('transition condition sees every commit even within one PTY output frame', async () => {
	await withTerminal(launch(), async (t) => {
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
		const recording = await t.capture(
			{
				until: sequence(
					field.satisfies(textContains('Loading')),
					field.satisfies(textContains('Saved')),
				),
			},
			async (scope) => {
				await scope.keyboard.type('m');
			},
		);
		expect(recording.observations.at(-1)?.kind).toBe('extension');
	});
});

test('capture aborts cooperative work, closes escaped handles, and leaves parent usable', async () => {
	await withTerminal(launch(), async (t) => {
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
		const controller = new AbortController();
		const reason = new Error('cancel recording');
		let escaped: typeof t | undefined;
		let callbackSignal: AbortSignal | undefined;
		await expect(
			t.capture(
				{ until: field.satisfies(textContains('Never')), signal: controller.signal },
				async (scope) => {
					escaped = scope;
					callbackSignal = scope.signal;
					controller.abort(reason);
					await new Promise(() => {}); // deliberately uncooperative: must not block teardown
				},
			),
		).rejects.toBe(reason);
		expect(callbackSignal?.aborted).toBe(true);
		await expect(escaped!.keyboard.type('m')).rejects.toThrow();
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
	});
});

test('condition completion does not abort action; callback failure remains primary', async () => {
	await withTerminal(launch(), async (t) => {
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
		const failure = new Error('action failed');
		await expect(
			t.capture({ until: field.satisfies(textContains('Saved')) }, async (scope) => {
				await scope.keyboard.type('m');
				await scope.waitFor(() => expect(scope.screen.getBy(field).text()).toContain('Saved'));
				expect(scope.signal.aborted).toBe(false);
				throw failure;
			}),
		).rejects.toBe(failure);
		await t.waitFor(() => expect(t.screen.getBy(field).text()).toContain('Saved'));
	});
});

test('capture overflow, timeout, and process exit fail distinctly', async () => {
	await withTerminal(launch(), async (t) => {
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
		await expect(
			t.capture(
				{ maxObservations: 1, until: field.satisfies(textContains('Never')) },
				async (scope) => {
					await scope.keyboard.type('m');
				},
			),
		).rejects.toMatchObject({ code: 'GW_CAPTURE_LIMIT' });
		await expect(
			t.capture({ timeoutMs: 10, until: field.satisfies(textContains('Never')) }, async () => {}),
		).rejects.toMatchObject({ code: 'GW_CAPTURE_TIMEOUT' });
		await expect(
			t.capture({ until: field.satisfies(textContains('Never')) }, async (scope) => {
				await scope.keyboard.type('x');
			}),
		).rejects.toMatchObject({ code: 'GW_PROCESS_EXITED' });
	});
});

test('capture stops at the first endpoint while its callback finishes later work', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		let child: typeof ui | undefined;
		const clip = await ui.capture(
			{ until: field.satisfies(textContains('Loading')) },
			async (scope) => {
				child = scope;
				// One application write contains Loading followed by Saved. The
				// recording stops at Loading even though the callback waits for Saved.
				await scope.keyboard.type('m');
				await scope.waitFor(() => expect(scope.screen.getBy(field).text()).toContain('Saved'));
				expect(scope.signal.aborted).toBe(false);
				return scope.screen.getBy(field).text().trim();
			},
		);
		expect(clip.value).toBe('Saved');
		const replay = [];
		for await (const frame of replayRecording(clip.recording)) replay.push(frame.screen);
		expect(replay.at(-1)!.lines[0]!.text.trim()).toBe('Loading');
		expect(child!.signal.aborted).toBe(true);
		expect(
			clip.observations
				.filter((o) => o.kind === 'extension')
				.map((o) => field.resolve(o)[0]!.text().trim()),
		).toEqual(['Loading']);
		expect(field.resolve(clip.observations.at(-1)!)[0]!.text()).toContain('Loading');
		await expect(child!.keyboard.type('x')).rejects.toThrow();
		await ui.waitFor(() => expect(ui.screen.getBy(field).text()).toContain('Saved'));
	});
});

test('byte overflow aborts capture work without closing the parent terminal', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		let child: typeof ui | undefined;
		await expect(
			ui.capture({ maxBytes: 1, until: field.satisfies(textContains('Saved')) }, async (scope) => {
				child = scope;
				await scope.keyboard.type('m');
				await new Promise(() => {}); // Cancellation must not await an uncooperative callback.
			}),
		).rejects.toMatchObject({ code: 'GW_CAPTURE_LIMIT' });
		expect(child!.signal.aborted).toBe(true);
		await expect(child!.keyboard.type('x')).rejects.toThrow();
		await ui.waitFor(() => expect(ui.screen.getBy(field).text()).toContain('Saved'));
		await ui.keyboard.type('x');
		expect((await ui.process.waitForExit()).exitCode).toBe(0);
	});
});

test('canceling a nested capture leaves its outer capture running', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		const controller = new AbortController();
		const reason = new Error('cancel only the inner recording');
		let inner: typeof ui | undefined;
		const recording = await ui.capture(
			{ until: field.satisfies(textContains('Saved')) },
			async (outer) => {
				await expect(
					outer.capture(
						{ signal: controller.signal, until: field.satisfies(textContains('Never')) },
						async (scope) => {
							inner = scope;
							controller.abort(reason);
							await new Promise(() => {});
						},
					),
				).rejects.toBe(reason);
				expect(inner!.signal.aborted).toBe(true);
				expect(outer.signal.aborted).toBe(false);
				await expect(inner!.keyboard.type('x')).rejects.toThrow();
				await outer.keyboard.type('m');
			},
		);
		expect(field.resolve(recording.observations.at(-1)!)[0]!.text()).toContain('Saved');
		await ui.waitFor(() => expect(ui.screen.getBy(field).text()).toContain('Saved'));
	});
});

test('the capture deadline still owns callback work after the endpoint', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		let reachedEndpoint = false;
		let child: typeof ui | undefined;
		const failure = await ui
			.capture(
				{ timeoutMs: 250, until: field.satisfies(textContains('Loading')) },
				async (scope) => {
					child = scope;
					await scope.keyboard.type('m');
					await scope.waitFor(() => expect(scope.screen.getBy(field).text()).toContain('Saved'));
					reachedEndpoint = true;
					await new Promise(() => {});
				},
			)
			.catch((cause: unknown) => cause);
		expect(failure).toMatchObject({ code: 'GW_CAPTURE_TIMEOUT' });
		const frames = [];
		for await (const frame of replayRecording(failedRecording(failure)!)) frames.push(frame.screen);
		expect(frames.at(-1)!.lines[0]!.text.trim()).toBe('Loading');
		expect(reachedEndpoint).toBe(true);
		expect(child!.signal.aborted).toBe(true);
		await ui.waitFor(() => expect(ui.screen.getBy(field).text()).toContain('Saved'));
	});
});

test('an already drawn region can settle without a new application commit', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		const capture = await ui.capture({ until: settled(field, 20) }, async () => {});
		expect(capture.observations).toHaveLength(0);
		expect(field.resolve(capture.baseline)[0]!.text()).toContain('Ready');
	});
});

test('a transition can compose with settlement without another commit', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		const capture = await ui.capture(
			{ until: sequence(field.satisfies(textContains('Saved')), settled(field, 20)) },
			async (child) => {
				await child.keyboard.type('m');
			},
		);
		expect(field.resolve(capture.observations.at(-1)!)[0]!.text()).toContain('Saved');
	});
});

test('runner rejection helpers can reenter a capture executor', async () => {
	await withTerminal(launch(), async (ui) => {
		expect((await ui.screen.findBy(field)).text()).toContain('Ready');
		await ui.capture({ until: field.satisfies(textContains('Saved')) }, async (child) => {
			await expect(
				child.revisions.collect({
					since: child.screen.current().sequence,
					until: () => false,
					timeoutMs: 10,
				}),
			).rejects.toBeInstanceOf(Error);
			await child.keyboard.type('m');
		});
	});
});

test('native Effection capture uses the same matcher and recording core', async () => {
	await run(function* () {
		yield* withEffectionTerminal(launch(), function* (ui) {
			expect((yield* ui.screen.findBy(field)).text()).toContain('Ready');
			const capture = yield* ui.capture(
				{ until: field.satisfies(textContains('Saved')) },
				function* (child) {
					yield* child.keyboard.type('m');
					return 'sent';
				},
			);
			expect(capture.value).toBe('sent');
			expect(capture.recording.frames?.length).toBeGreaterThan(0);
			expect(field.resolve(capture.observations.at(-1)!)[0]!.text()).toContain('Saved');
		});
	});
});

test('trace replay uses the live description pairing path', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-paired-'));
	try {
		await withTerminal({ ...launch(), trace: { policy: 'on', directory } }, async (t) => {
			expect((await t.screen.findBy(field)).text()).toContain('Ready');
			await t.keyboard.type('m');
			await t.waitFor(() => expect(t.screen.getBy(field).text()).toContain('Saved'));
		});
		const path = join(directory, (await readdir(directory))[0]!);
		await expect(replayTrace(path)).rejects.toThrow('requires extension decoder');
		const replay = await replayTrace(path, { extensions: [extension] });
		expect(
			replay.observations
				.filter((o) => o.kind === 'extension')
				.map((o) => field.resolve(o)[0]!.text().trim()),
		).toEqual(['Ready', 'Loading', 'Saved']);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('a focused field settles without another repaint', async () => {
	const focused = defineLocator<Description>('rig', 'focused field', (description) =>
		description.focused ? [description.bounds] : [],
	);
	await withTerminal(launch(), async (t) => {
		expect((await t.screen.findBy(field)).text()).toContain('Ready');
		const result = await t.capture({ until: settled(focused, 10) }, async (scope) => {
			await scope.keyboard.type('f');
		});
		expect(focused.resolve(result.observations.at(-1)!)[0]!.text()).toContain('Ready');
	});
});
