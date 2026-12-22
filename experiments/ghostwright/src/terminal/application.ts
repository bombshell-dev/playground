import {
	type Future,
	type Operation,
	once,
	race,
	run as runTask,
	spawn,
	sleep,
	until,
	withResolvers,
} from 'effection';
import { InvalidOptionsError, SessionClosedError } from '../errors.ts';
import type { AppIO, InProcessConnection } from './in-process.ts';

/** The initial draw and each subsequent step resolve after output reaches the screen. */
export interface Application<Value, Input = void> {
	readonly ready: Future<Value>;
	next(input: Input): Future<Value>;
}

/** Flush a draw and, in manual mode, wait for the test to resume it. */
export interface ApplicationIO<Value, Input = void> extends AppIO {
	checkpoint(value: Value): Operation<Input>;
}

type Script<T, I> = AsyncGenerator<T, unknown, I> | Operation<unknown>;

type Body<T, I> = (io: ApplicationIO<T, I>) => Script<T, I>;
type Automatic = (
	io: ApplicationIO<unknown, undefined>,
) => Script<unknown, undefined> | Promise<unknown> | void;

export interface RunApplication {
	/** Start immediately. Each checkpoint flushes output and resumes with undefined. */
	(body: Automatic, options?: { manual?: false }): void;
	/** Pause after each draw until the test calls next(). */
	<T>(
		body: (io: ApplicationIO<T>) => AsyncGenerator<T, unknown, void>,
		options: { manual: true },
	): Application<T>;
	<T, I = void>(body: Body<T, I>, options: { manual: true }): Application<T, I>;
}

// One result supports both await and yield*. Cancelling a waiter leaves the app running.
interface Reply<T> {
	future: Future<T>;
	resolve(value: T): void;
	reject(error: unknown): void;
}

function reply<T>(): Reply<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	// The owner also observes failures, even when nobody awaits a pending draw.
	void promise.catch(() => {});
	const future: Future<T> = Object.assign(promise, {
		[Symbol.iterator]: () => until(promise)[Symbol.iterator](),
	});
	return { future, resolve, reject };
}

function isScript<T, I>(result: Script<T, I> | Promise<unknown> | void): result is Script<T, I> {
	if (!result || typeof result !== 'object' || 'then' in result) return false;
	if (Symbol.asyncIterator in result)
		return typeof result.next === 'function' && typeof result.return === 'function';
	// Ordinary callbacks may return a handle or a collection of handles.
	if (
		Array.isArray(result) ||
		result instanceof Set ||
		result instanceof Map ||
		ArrayBuffer.isView(result)
	)
		return false;
	return typeof result[Symbol.iterator] === 'function';
}

async function drive<T, I>(
	script: Script<T, I>,
	{ signal, checkpoint }: ApplicationIO<T, I>,
): Promise<void> {
	let pending: Promise<IteratorResult<T, unknown>> | undefined;

	function* application(): Operation<unknown> {
		if (!(Symbol.asyncIterator in script)) return yield* script;
		pending = script.next();
		while (true) {
			const step = yield* until(pending);
			if (step.done) return;
			const input = yield* checkpoint(step.value);
			pending = script.next(input);
		}
	}

	try {
		await runTask(function* () {
			// Race the wait for the app. Its parent still observes errors from halting it.
			const app = yield* spawn(application);
			signal.throwIfAborted();
			yield* race([app, once(signal, 'abort')]);
			signal.throwIfAborted();
		});
	} finally {
		// EOF can run finally inside a pending next(). Only the connection joins these promises.
		if (Symbol.asyncIterator in script) await Promise.all([pending, script.return(undefined)]);
	}
}

interface ManualSteps<T, I> {
	readonly app: Application<T, I>;
	pause(value: T): Operation<I>;
	end(error: unknown): void;
}

function manualSteps<T, I>(signal: AbortSignal): ManualSteps<T, I> {
	let pending = reply<T>();
	let resume: ReturnType<typeof withResolvers<I>> | undefined;
	let ended = false;

	const app: Application<T, I> = {
		ready: pending.future,
		next(input) {
			signal.throwIfAborted();
			if (ended) throw new SessionClosedError('Application ended');
			if (!resume)
				throw new InvalidOptionsError('Wait for the previous checkpoint before calling next()');
			const step = resume;
			resume = undefined;
			const request = reply<T>();
			pending = request;
			step.resolve(input);
			return request.future;
		},
	};

	return {
		app,
		*pause(value: T): Operation<I> {
			if (resume) throw new InvalidOptionsError('Only one checkpoint can be active');
			const step = withResolvers<I>();
			resume = step;
			pending.resolve(value);
			try {
				return yield* step.operation;
			} finally {
				// A race can cancel this checkpoint before next() resumes it.
				if (resume === step) resume = undefined;
			}
		},
		end(error: unknown) {
			ended = true;
			resume = undefined;
			pending.reject(error);
		},
	};
}

// oxlint-disable bombshell-dev/exported-function-async -- run returns a handle synchronously.
/** The connection owns application shutdown, including its cleanup deadline. */
export function applicationRunner(connection: InProcessConnection): RunApplication {
	function run(body: Automatic, options?: { manual?: false }): void;
	function run<T, I>(body: Body<T, I>, options: { manual: true }): Application<T, I>;
	function run<T, I>(
		body: (io: ApplicationIO<T, I>) => Script<T, I> | Promise<unknown> | void,
		options?: { manual?: boolean },
	): Application<T, I> | void {
		const { appIO } = connection;
		appIO.signal.throwIfAborted();
		const steps = options?.manual ? manualSteps<T, I>(appIO.signal) : undefined;

		function* checkpoint(value: T): Operation<I> {
			const flush = connection.flush();
			if (flush) yield* until(flush);
			// Synchronous streams still need to let input and cancellation run between draws.
			else if (!steps) yield* sleep(0);
			if (steps) {
				appIO.signal.throwIfAborted();
				return yield* steps.pause(value);
			}
			// The automatic overload requires the application to accept undefined.
			return undefined as I;
		}

		async function start(): Promise<void> {
			const io = { ...appIO, checkpoint };
			const result = body(io);
			if (isScript(result)) return drive(result, io);
			if (steps) {
				if (result && typeof result === 'object' && 'then' in result)
					connection.track(Promise.resolve(result));
				throw new InvalidOptionsError('Manual execution requires a generator');
			}
			await result;
		}

		const work = start();
		connection.track(work);
		if (steps) {
			const stop = (): void => steps.end(appIO.signal.reason);
			appIO.signal.addEventListener('abort', stop, { once: true });
			void work
				.then(
					() => steps.end(new SessionClosedError('Application ended before the next checkpoint')),
					steps.end,
				)
				.finally(() => appIO.signal.removeEventListener('abort', stop));
			return steps.app;
		}
	}
	return run;
}
// oxlint-enable bombshell-dev/exported-function-async
