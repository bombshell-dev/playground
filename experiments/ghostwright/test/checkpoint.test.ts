import { expect, test } from 'bun:test';
import { ensure, race, spawn, suspend, withResolvers } from 'effection';
import {
	type AppIO,
	createTerminal,
	failedCapture,
	pty,
	replayRecording,
	streams,
} from '../src/index.ts';

test.each([pty(), streams()])('a step delivers the drawn screen on $name', async (transport) => {
	await using terminal = await createTerminal({ transport });
	const app = terminal.run<string, string>(
		async function* ({ input, output }) {
			input.setRawMode(true);
			output.write('Ready');
			const label: string = yield 'initial';
			for await (const bytes of input.iterator({ destroyOnReturn: false })) {
				output.write('\r' + label);
				yield bytes.toString('hex');
			}
		},
		{ manual: true },
	);

	expect(await app.ready).toBe('initial');
	expect(terminal.screen.getByText('Ready').text()).toBe('Ready');
	const key = app.next('Saved');
	await terminal.keyboard.press('Enter');
	expect(await key).toBe('0d');
	expect(terminal.screen.getByText('Saved').text()).toBe('Saved');
});

test('Effection and async callers share a checkpoint', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run<string, string>(
		function* ({ output, checkpoint }) {
			output.write('Ready');
			const label = yield* checkpoint('first');
			output.write('\r' + label);
			yield* checkpoint('second');
		},
		{ manual: true },
	);

	await terminal.execute(function* () {
		expect(yield* app.ready).toBe('first');
		const result = app.next('Saved');
		expect(yield* result).toBe('second');
		expect(terminal.screen.getByText('Saved').text()).toBe('Saved');
	});
	expect(await app.ready).toBe('first');
});

test('next resumes the active checkpoint after a race cancels the first', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const cancel = withResolvers<string>();
	const app = terminal.run<string, string>(
		function* ({ checkpoint }) {
			yield* race([checkpoint('opening'), cancel.operation]);
			const input = yield* checkpoint('open');
			yield* checkpoint(input);
		},
		{ manual: true },
	);

	expect(await app.ready).toBe('opening');
	cancel.resolve('cancelled');
	expect(await app.next('saved')).toBe('saved');
	expect(await app.ready).toBe('opening');
});

test('a held frame and a failed assertion keep the right draw in the recording', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run(
		async function* ({ output }) {
			output.write('Start');
			yield 0;
			yield 1;
			output.write('\rMoved');
			yield 2;
		},
		{ manual: true },
	);
	const failure = new Error('wrong position');
	await expect(
		terminal.capture(async ({ frame }) => {
			await frame(0, () => app.ready);
			await frame(16, () => app.next());
			await frame(32, async () => {
				expect(await app.next()).toBe(2);
				expect(terminal.screen.getByText('Moved').text()).toBe('Moved');
				throw failure;
			});
		}),
	).rejects.toBe(failure);
	const recording = failedCapture(failure)!.recording;
	const frames = recording.frames!;
	expect(frames.map((mark) => mark.timestamp)).toEqual([0, 16, 32]);
	const events = await Array.fromAsync(replayRecording(recording));
	expect(frames.map((mark) => events[mark.eventCount - 1]!.screen.lines[0]!.text.trim())).toEqual([
		'Start',
		'Start',
		'Moved',
	]);
});

test('a draw cannot overtake a pending read', async () => {
	const terminal = await createTerminal();
	const app = terminal.run(
		async function* ({ input }) {
			input.setRawMode(true);
			try {
				yield 'ready';
				for await (const bytes of input.iterator({ destroyOnReturn: false }))
					yield bytes.toString();
			} finally {
				input.setRawMode(false);
			}
		},
		{ manual: true },
	);
	await app.ready;
	const step = app.next();
	expect(() => app.next()).toThrow('previous checkpoint');
	const stopped = step.catch((error) => error);
	await terminal.close();
	expect(await stopped).toMatchObject({ code: 'GW_SESSION_CLOSED' });
	expect(terminal.appIO.input.isRaw).toBe(false);
});

test('closing at a checkpoint stops child operations', async () => {
	const terminal = await createTerminal();
	let cleaned = false;
	const app = terminal.run<string>(
		function* ({ checkpoint }) {
			yield* spawn(function* () {
				yield* ensure(() => {
					cleaned = true;
				});
				yield* suspend();
			});
			yield* checkpoint('ready');
		},
		{ manual: true },
	);
	await app.ready;
	expect(cleaned).toBe(false);
	await terminal.close();
	expect(cleaned).toBe(true);
});

test('the application owner and pending draw see the same error', async () => {
	const terminal = await createTerminal();
	const failure = new Error('draw failed');
	const app = terminal.run(
		async function* () {
			yield 0;
			throw failure;
		},
		{ manual: true },
	);
	await app.ready;
	await expect(app.next()).rejects.toBe(failure);
	await expect(terminal.close()).rejects.toBe(failure);
});

test('returning without another draw ends the pending step', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run(
		async function* () {
			yield 1;
		},
		{ manual: true },
	);
	expect(await app.ready).toBe(1);
	await expect(app.next()).rejects.toThrow('Application ended');
	expect(() => app.next()).toThrow('Application ended');
});

test('a startup failure rejects ready and fails the owner', async () => {
	const terminal = await createTerminal();
	const failure = new Error('setup failed');
	const app = terminal.run(
		async function* () {
			yield await Promise.reject(failure);
		},
		{ manual: true },
	);
	await expect(app.ready).rejects.toBe(failure);
	await expect(terminal.close()).rejects.toBe(failure);
});

test.each([pty(), streams()])(
	'automatic and manual draws reach the same screen on $name',
	async (transport) => {
		await using automatic = await createTerminal({ transport });
		await using manual = await createTerminal({ transport });

		async function* status({ output }: AppIO): AsyncGenerator<string, void, string | undefined> {
			output.write('Ready');
			const label = yield 'initial';
			output.write('\r' + (label ?? 'Saved'));
			yield 'complete';
		}

		automatic.run(status);
		await automatic.screen.findByText('Saved');

		const app = manual.run(status, { manual: true });
		expect(await app.ready).toBe('initial');
		expect(manual.screen.getByText('Ready').text()).toBe('Ready');
		expect(await app.next('Saved')).toBe('complete');
		expect(manual.screen.current().lines).toEqual(automatic.screen.current().lines);
	},
);

test('automatic Effection checkpoints flush output and keep children in scope', async () => {
	const terminal = await createTerminal();
	let cleaned = false;
	terminal.run(function* ({ output, checkpoint }) {
		yield* spawn(function* () {
			yield* ensure(() => {
				cleaned = true;
			});
			yield* suspend();
		});
		output.write('Ready');
		const input = yield* checkpoint('first');
		expect(input).toBeUndefined();
		expect(terminal.screen.getByText('Ready').text()).toBe('Ready');
		output.write('\rSaved');
		yield* checkpoint('second');
		yield* suspend();
	});
	await terminal.screen.findByText('Saved');
	expect(cleaned).toBe(false);
	await terminal.close();
	expect(cleaned).toBe(true);
});

test('a failure after an automatic checkpoint reaches the owner', async () => {
	const terminal = await createTerminal();
	const failure = new Error('second draw failed');
	const pending = terminal.screen.findByText('Never').catch((error) => error);
	terminal.run(async function* () {
		yield 'first';
		throw failure;
	});
	expect(await pending).toBe(failure);
	await expect(terminal.close()).rejects.toBe(failure);
});

test('automatic draws on synchronous streams let the test close the terminal', async () => {
	const terminal = await createTerminal({ transport: streams() });
	let stopped = false;
	terminal.run(function* ({ checkpoint }) {
		try {
			for (let draw = 0; draw < 10; draw++) yield* checkpoint(draw);
		} finally {
			stopped = true;
		}
	});
	expect(stopped).toBe(false);
	await terminal.close();
	expect(stopped).toBe(true);
});

for (const transport of [pty(), streams()]) {
	for (const manual of [true, false]) {
		const mode = manual ? 'manual' : 'automatic';
		test(mode + ' generator cleanup respects the deadline on ' + transport.name, async () => {
			const terminal = await createTerminal({ transport });
			const waiting = Promise.withResolvers<void>();
			const gate = Promise.withResolvers<void>();
			async function* stuck(): AsyncGenerator<string, void, void> {
				yield 'ready';
				waiting.resolve();
				await gate.promise;
			}
			if (manual) {
				const app = terminal.run(stuck, { manual: true });
				await app.ready;
				void app.next().catch(() => {});
			} else terminal.run(stuck);
			await waiting.promise;
			const deadline = setTimeout(gate.resolve, 3000);
			try {
				const start = performance.now();
				await expect(terminal.close()).rejects.toMatchObject({ code: 'GW_IN_PROCESS_CLEANUP' });
				expect(performance.now() - start).toBeLessThan(2500);
			} finally {
				clearTimeout(deadline);
				gate.resolve();
			}
		});
	}
}

const cleanupFailure = new Error('restoring input failed');
function restoreInput(): never {
	throw cleanupFailure;
}

test('closing a paused async generator reports a failing finally', async () => {
	const terminal = await createTerminal();
	const app = terminal.run(
		async function* () {
			try {
				yield 'first';
			} finally {
				restoreInput();
			}
		},
		{ manual: true },
	);
	await app.ready;
	await expect(terminal.close()).rejects.toBe(cleanupFailure);
});

test('closing a paused Effection application reports a failing finally', async () => {
	const terminal = await createTerminal();
	const app = terminal.run(
		function* ({ checkpoint }) {
			try {
				yield* checkpoint('first');
			} finally {
				restoreInput();
			}
		},
		{ manual: true },
	);
	await app.ready;
	await expect(terminal.close()).rejects.toBe(cleanupFailure);
});

test('a generator finishing on input EOF can report its cleanup error', async () => {
	const terminal = await createTerminal();
	const reading = Promise.withResolvers<void>();
	terminal.run(async function* ({ input }) {
		try {
			reading.resolve();
			for await (const bytes of input) yield bytes;
		} finally {
			restoreInput();
		}
	});
	await reading.promise;
	await expect(terminal.close()).rejects.toBe(cleanupFailure);
});

test('a cleanup checkpoint never waits for a manual step after close', async () => {
	const terminal = await createTerminal({ transport: streams() });
	const app = terminal.run(
		function* ({ checkpoint, output }) {
			try {
				yield* checkpoint('ready');
			} finally {
				output.write('Restored');
				yield* checkpoint('done');
			}
		},
		{ manual: true },
	);
	await app.ready;
	await terminal.close();
	expect(terminal.screen.getText()).toContain('Restored');
});
