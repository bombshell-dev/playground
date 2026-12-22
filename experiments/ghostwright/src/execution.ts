import {
	createKeyboardOperations,
	type KeyboardMiddleware,
	type ExecutionOperations,
	type TerminalProgram,
	type ProgramCaptureArgs,
} from './operations.ts';
import {
	action,
	call,
	race,
	resource,
	scoped,
	sleep,
	spawn,
	useAbortSignal,
	useScope,
	withResolvers,
	type Operation,
	type Scope,
} from 'effection';
import {
	GhostwrightError,
	InvalidOptionsError,
	ProcessExitedError,
	SessionClosedError,
	TerminalAssertionError,
} from './errors.ts';
import { DEFAULT_ASSERTION_TIMEOUT_MS } from './types.ts';
import type { RegionLocator } from './locators.ts';
import type { RegionInspection } from './inspection.ts';
import type { Condition } from './conditions.ts';
import { beginClip, failedCapture, type CaptureEvidence } from './tracing/recording.ts';
import type { Observation } from './observations.ts';
import { TerminalSession } from './terminal/session.ts';
import type {
	ActionReceipt,
	AsyncKeyboard,
	AsyncProcess,
	AsyncRevisionObserver,
	AsyncHistoryReader,
	AsyncGraphicsReader,
	ScreenReader,
	Viewport,
	TerminalLaunchOptions,
} from './types.ts';
import { describeScreen, uniqueRegion } from './diagnostics.ts';
import { createQueries, type ScreenQueries } from './queries.ts';
import { waitForOperation, type WaitForOptions } from './wait-for.ts';
import { locatedMouse, type LocatedMouse } from './mouse.ts';

export interface CaptureOptions {
	/** Appended inside inherited middleware for this capture and its children. */
	readonly keyboardMiddleware?: readonly KeyboardMiddleware[];
	readonly until?: Condition;
	/** Include exact input only in this scope. Redacted actions always omit their payload. */
	readonly input?: 'metadata' | 'bytes';
	readonly timeoutMs?: number;
	readonly maxObservations?: number;
	readonly maxBytes?: number;
	readonly signal?: AbortSignal;
}
export interface Capture<Result = unknown> extends CaptureEvidence {
	/** Stable directory of the exported replay when artifacts are enabled. */
	readonly artifactPath?: string;
	readonly baseline: Observation;
	readonly startedAt: number;
	readonly completedAt: number;
	readonly observations: readonly Observation[];
	readonly value: Result;
}

type Action<T, Result> = (terminal: T) => Result | PromiseLike<Result>;
export type Frame<T = unknown> = <Result>(
	timeMs: number,
	draw: Action<T, Result>,
) => Promise<Result>;
type DrawBody<T, Result = unknown> = Action<T & { frame: Frame<T> }, Result>;

export interface AsyncCapture<T> {
	<Result>(body: DrawBody<T, Result>): Promise<Capture<Result>>;
	<Result>(
		options: CaptureOptions & { until?: undefined },
		body: DrawBody<T, Result>,
	): Promise<Capture<Result>>;
	<Result>(options: CaptureOptions, body: Action<T, Result>): Promise<Capture<Result>>;
}

// Start user callbacks outside the Effection dispatcher so they can call back into the child.
function invokeCallback<T>(callback: () => T | PromiseLike<T>): Operation<T> {
	return call(() => Promise.resolve().then(callback));
}

/** Project the child as a PTY or stream terminal before invoking the callback. */
export function asyncCapture<T extends object>(
	owner: AsyncExecution,
	project: (child: AsyncExecution) => T,
): AsyncCapture<T> {
	function capture<Result>(body: DrawBody<T, Result>): Promise<Capture<Result>>;
	function capture<Result>(
		options: CaptureOptions & { until?: undefined },
		body: DrawBody<T, Result>,
	): Promise<Capture<Result>>;
	function capture<Result>(
		options: CaptureOptions,
		body: Action<T, Result>,
	): Promise<Capture<Result>>;
	function capture(first: CaptureOptions | DrawBody<T>, body?: DrawBody<T>): Promise<Capture> {
		return owner.execute(() =>
			captureOperation(owner, {
				options: typeof first === 'function' ? {} : first,
				body: (child, clip) =>
					invokeCallback(() => {
						child.signal.throwIfAborted();
						const terminal = project(child);
						const run = typeof first === 'function' ? first : body!;
						const frame: Frame<T> = (time, draw) =>
							child.execute(() => clip.frame(time, () => invokeCallback(() => draw(terminal))));
						return run(Object.assign(terminal, { frame }));
					}),
			}),
		);
	}
	return capture;
}

const error = (code: string, message: string): GhostwrightError =>
	new GhostwrightError({ code, message });
function timeout(milliseconds: number, failure: (ms: number) => Error): Operation<never> {
	if (!Number.isFinite(milliseconds) || milliseconds < 0)
		throw new InvalidOptionsError('timeoutMs must be nonnegative and finite');
	return (function* () {
		yield* sleep(milliseconds);
		throw failure(milliseconds);
	})();
}
function aborted(signal: AbortSignal): Operation<never> {
	return action((_resolve, reject) => {
		const abort = (): void => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) abort();
		return () => signal.removeEventListener('abort', abort);
	});
}
// oxlint-disable-next-line bombshell-dev/max-params -- internal deadline/error/cancellation boundary
function* bounded<T>(
	operation: Operation<T>,
	milliseconds: number,
	failure: (ms: number) => Error,
	signal?: AbortSignal,
): Operation<T> {
	signal?.throwIfAborted();
	return yield* race([
		operation,
		timeout(milliseconds, failure),
		...(signal ? [aborted(signal)] : []),
	]);
}
function ended(session: TerminalSession): Error | undefined {
	const status = session.process.status();
	if (status.state === 'closed' || status.state === 'failed')
		return new SessionClosedError('Terminal closed before condition matched');
	if (status.ptyEof) return new ProcessExitedError('PTY reached EOF before condition matched');
}

/** All wait resources are Effection actions; cancellation always removes them. */
function waitForVisibleTarget(
	session: TerminalSession,
	locator: RegionLocator,
): Operation<RegionInspection> {
	return action((resolve, reject) => {
		const check = (observation: Observation): void => {
			if (!locator.accepts(observation)) return;
			try {
				const match = uniqueRegion(locator, locator.resolve(observation));
				if (match?.visibleBounds) resolve(match);
			} catch (cause) {
				reject(cause as Error);
			}
		};
		const off = session.observations.subscribe(check);
		const offStatus = session.subscribe(() => {
			const cause = ended(session);
			if (cause) reject(cause);
		});
		check(session.observations.current());
		const cause = ended(session);
		if (cause) reject(cause);
		return () => {
			off();
			offStatus();
		};
	});
}

/** A scope-bound executor. Queries and matchers themselves own no lifetime. */
export class AsyncExecution {
	readonly screen: ScreenReader & ScreenQueries;
	readonly keyboard: AsyncKeyboard;
	readonly mouse: LocatedMouse;
	readonly process: AsyncProcess;
	readonly revisions: AsyncRevisionObserver;
	readonly history: AsyncHistoryReader;
	readonly graphics: AsyncGraphicsReader;
	/** @internal */
	readonly session: TerminalSession;
	/** @internal */
	readonly operations: ExecutionOperations;
	/** @internal */
	readonly keyboardMiddleware: readonly KeyboardMiddleware[];
	private readonly scope: Scope;
	readonly signal: AbortSignal;
	constructor({
		session,
		scope,
		signal,
		middleware = session.options.keyboardMiddleware ?? [],
	}: {
		session: TerminalSession;
		scope: Scope;
		signal: AbortSignal;
		middleware?: readonly KeyboardMiddleware[];
	}) {
		this.session = session;
		this.scope = scope;
		this.signal = signal;
		this.keyboardMiddleware = Object.freeze([...middleware]);
		const invoke = function* <T>(body: (keyboard: AsyncKeyboard) => Promise<T>): Operation<T> {
			const current = yield* useAbortSignal();
			return yield* call(() => body(session.keyboardFor(AbortSignal.any([signal, current]))));
		};
		const keyboard = createKeyboardOperations({
			driver: {
				press: (...args) => invoke((k) => k.press(...args)),
				type: (...args) => invoke((k) => k.type(...args)),
				paste: (...args) => invoke((k) => k.paste(...args)),
				focus: (...args) => invoke((k) => k.focus(...args)),
				write: (...args) => invoke((k) => k.write(...args)),
			},
			middleware: this.keyboardMiddleware,
		});
		this.operations = Object.freeze({
			keyboard: Object.freeze({
				press: (...args: Parameters<typeof keyboard.press>) =>
					this.#owned(() => keyboard.press(...args)),
				type: (...args: Parameters<typeof keyboard.type>) =>
					this.#owned(() => keyboard.type(...args)),
				paste: (...args: Parameters<typeof keyboard.paste>) =>
					this.#owned(() => keyboard.paste(...args)),
				focus: (...args: Parameters<typeof keyboard.focus>) =>
					this.#owned(() => keyboard.focus(...args)),
				write: (...args: Parameters<typeof keyboard.write>) =>
					this.#owned(() => keyboard.write(...args)),
			}),
			capture: this.#captureProgram.bind(this),
		});
		this.keyboard = {
			press: (...args) => this.execute((t) => t.keyboard.press(...args)),
			type: (...args) => this.execute((t) => t.keyboard.type(...args)),
			paste: (...args) => this.execute((t) => t.keyboard.paste(...args)),
			focus: (...args) => this.execute((t) => t.keyboard.focus(...args)),
			write: (...args) => this.execute((t) => t.keyboard.write(...args)),
		};
		this.mouse = locatedMouse(this.#bind(session.mouseFor(signal)), (locator) =>
			this.#run(() => resolveTarget(session, locator)),
		);
		this.process = {
			status: () => session.process.status(),
			signal: (name, target) =>
				this.#promise(() => session.process.signal(name, { target, signal })),
			waitForExit: (options) =>
				this.#promise(() => session.process.waitForExit({ ...options, signal })),
		};
		this.revisions = {
			collect: (options) => this.#promise(() => session.collectRevisions(options, signal)),
		};
		this.history = this.#bind({ ...session.history });
		this.graphics = this.#bind(session.graphics);
		this.screen = Object.freeze({
			...session.screen,
			...createQueries({
				diagnostics: () => describeScreen(session.screen.current()),
				current: (locator) => {
					signal.throwIfAborted();
					if (locator.extensionId && !session.hasExtension(locator.extensionId))
						throw error(
							'GW_EXTENSION_NOT_REGISTERED',
							`Locator requires extension ${locator.extensionId}`,
						);
					const current = session.observations.current();
					return locator.accepts(current) ? current : undefined;
				},
				waitFor: this.waitFor,
			}),
		});
	}
	#captureProgram<T>(...args: ProgramCaptureArgs<T>): Operation<Capture<T>> {
		const [first, body] = args;
		return this.#owned(() =>
			captureOperation(this, {
				options: typeof first === 'function' ? {} : first,
				body: (child, clip) => {
					const run = typeof first === 'function' ? first : body!;
					return run({
						...child.operations,
						signal: child.signal,
						frame: (time, draw) => clip.frame(time, () => draw(child.operations)),
					});
				},
			}),
		);
	}
	*#owned<T>(operation: () => Operation<T>): Operation<T> {
		this.signal.throwIfAborted();
		return yield* race([scoped(operation), aborted(this.signal)]);
	}
	/** Run reusable operation work through this executor's owned scope. */
	execute = <T>(program: TerminalProgram<T>): Promise<T> =>
		this.#run(() => program(this.operations));
	/** @internal Native callers retain their scope and owner cancellation. */
	runOperation = <T>(program: TerminalProgram<T>): Operation<T> =>
		this.#owned(() => program(this.operations));
	#bind<T extends Record<string, (...args: never[]) => Promise<unknown>>>(methods: T): T {
		const bind =
			<Args extends unknown[], Result>(method: (...args: Args) => Promise<Result>) =>
			(...args: Args): Promise<Result> =>
				this.#promise(() => method(...args));
		// Object.fromEntries loses the association between each key and its signature.
		return Object.fromEntries(
			Object.entries(methods).map(([name, method]) => [name, bind(method)]),
		) as T;
	}
	async #run<T>(operation: () => Operation<T>): Promise<T> {
		this.signal.throwIfAborted();
		// Return failures as data across Scope.run so a caller can catch an operation
		// failure without poisoning the enclosing session's task group.
		const signal = this.signal;
		const outcome = await this.scope.run(function* () {
			try {
				return { ok: true as const, value: yield* race([scoped(operation), aborted(signal)]) };
			} catch (cause) {
				return { ok: false as const, cause };
			}
		});
		if (!outcome.ok) throw outcome.cause;
		return outcome.value;
	}
	#promise<T>(fn: () => Promise<T>): Promise<T> {
		return this.#run(() => call(fn));
	}
	waitFor = <T>(callback: () => T | PromiseLike<T>, options?: WaitForOptions): Promise<T> =>
		this.#run(() =>
			waitForOperation(
				callback,
				{
					timeoutMs: this.session.options.assertionTimeoutMs ?? DEFAULT_ASSERTION_TIMEOUT_MS,
					diagnostics: () => describeScreen(this.screen.current()),
					visualAge: () => this.session.now() - this.screen.current().lastVisualChangeAt,
					subscribe: (notify) => {
						const offScreen = this.session.observations.subscribe(notify);
						const offStatus = this.session.subscribe(notify);
						return () => {
							offScreen();
							offStatus();
						};
					},
				},
				options,
			),
		);
	resize = (viewport: Viewport): Promise<ActionReceipt> =>
		this.#promise(() => this.session.resize(viewport, this.signal));
	capture = asyncCapture<AsyncExecution>(this, (child) => child);
}

function* resolveTarget(
	session: TerminalSession,
	locator: RegionLocator,
): Operation<RegionInspection> {
	if (locator.extensionId && !session.hasExtension(locator.extensionId))
		throw error('GW_EXTENSION_NOT_REGISTERED', `Locator requires extension ${locator.extensionId}`);
	try {
		return yield* bounded(
			waitForVisibleTarget(session, locator),
			session.options.assertionTimeoutMs ?? DEFAULT_ASSERTION_TIMEOUT_MS,
			(ms) =>
				new TerminalAssertionError(
					`${locator.source}: no on-screen target after ${ms} ms\n${describeScreen(session.screen.current())}`,
				),
		);
	} catch (cause) {
		if (cause instanceof ProcessExitedError || cause instanceof SessionClosedError) {
			const ErrorType =
				cause instanceof ProcessExitedError ? ProcessExitedError : SessionClosedError;
			throw new ErrorType(
				`${locator.source}: ${cause.message}\n${describeScreen(session.screen.current())}`,
				{ cause },
			);
		}
		throw cause;
	}
}

/** Bind terminal operations to the current Effection scope. */
export function* execution(
	session: TerminalSession,
	middleware = session.options.keyboardMiddleware ?? [],
): Operation<AsyncExecution> {
	return new AsyncExecution({
		session,
		scope: yield* useScope(),
		signal: yield* useAbortSignal(),
		middleware,
	});
}

// A child capture contributes to the outer recording. Export only at the root.
const captureChildren = new WeakSet<AsyncExecution>();

type CaptureBody<T> = (
	execution: AsyncExecution,
	clip: ReturnType<typeof beginClip>,
) => Operation<T>;
/** Stop the recording at the first match and join the action for its return value. */
export function* captureOperation<T>(
	owner: AsyncExecution,
	{ options, body }: { options: CaptureOptions; body: CaptureBody<T> },
): Operation<Capture<T>> {
	const { session, keyboardMiddleware } = owner;
	const artifacts = captureChildren.has(owner) ? undefined : session.artifacts;
	const max = options.maxObservations ?? 1000,
		maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
	if (!Number.isSafeInteger(max) || max <= 0 || !Number.isSafeInteger(maxBytes) || maxBytes <= 0)
		throw new InvalidOptionsError('Capture limits must be positive safe integers');
	let active: ReturnType<typeof beginClip> | undefined;
	const operation = bounded(
		scoped(function* () {
			const child = yield* execution(session, [
				...keyboardMiddleware,
				...(options.keyboardMiddleware ?? []),
			]);
			captureChildren.add(child);
			yield* session.flushOutput();
			const startedAt = performance.now(),
				baseline = session.observations.current();
			const clip = beginClip(session, { signal: child.signal, input: options.input });
			active = clip;
			const state = options.until?.create(startedAt),
				observations: Observation[] = [];
			state?.baseline?.(baseline);
			const completion = withResolvers<{ completedAt: number } & CaptureEvidence>();
			let bytes = 0,
				finished = false;
			const recording = yield* resource<{ stop(): void; finish(): void }>(function* (provide) {
				let timer: ReturnType<typeof setTimeout> | undefined;
				let off = (): void => {},
					offStatus = (): void => {};
				const stop = (): void => {
					finished = true;
					off();
					offStatus();
					clearTimeout(timer);
				};
				const finish = (): void => {
					stop();
					completion.resolve({ completedAt: performance.now(), ...clip.finish() });
				};
				const fail = (cause: unknown): void => {
					stop();
					completion.reject(cause as Error);
				};
				const schedule = (): void => {
					clearTimeout(timer);
					if (!finished && state && state.wakeAt !== undefined)
						timer = setTimeout(
							() => {
								try {
									if (state.wake?.(performance.now())) finish();
									else schedule();
								} catch (cause) {
									fail(cause);
								}
							},
							Math.max(0, state.wakeAt - performance.now()),
						);
				};
				off = session.observations.subscribe((observation) => {
					if (finished) return;
					try {
						// Shared extension snapshots were already counted on their own updates.
						bytes += JSON.stringify({ ...observation, extensions: undefined }).length * 2;
						if (observations.length === max || bytes > maxBytes)
							throw error(
								'GW_CAPTURE_LIMIT',
								'Capture storage limit exceeded; recording is incomplete',
							);
						observations.push(observation);
						if (state?.observe(observation)) finish();
						else schedule();
					} catch (cause) {
						fail(cause);
					}
				});
				offStatus = session.subscribe(() => {
					const cause = ended(session);
					if (!finished && cause) fail(cause);
				});
				schedule();
				try {
					yield* provide({ stop, finish });
				} finally {
					stop();
				}
			});
			try {
				const stopped = ended(session);
				if (stopped) throw stopped;
				const task = yield* spawn(function* () {
					let value: T;
					try {
						value = yield* body(child, clip);
					} catch (cause) {
						// Keep pending application output in the evidence without hiding the failure.
						try {
							yield* session.flushOutput();
						} catch {}
						throw cause;
					}
					if (!state && !finished) {
						yield* session.flushOutput();
						recording.finish();
					}
					return value;
				});
				const result = yield* completion.operation;
				const value = yield* task;
				return Object.freeze({
					baseline,
					startedAt,
					observations: Object.freeze(observations),
					...result,
					value,
				});
			} finally {
				recording.stop();
			}
		}),
		options.timeoutMs ?? session.options.assertionTimeoutMs ?? DEFAULT_ASSERTION_TIMEOUT_MS,
		(ms) =>
			error(
				'GW_CAPTURE_TIMEOUT',
				`Capture timed out after ${ms} ms\n${describeScreen(session.screen.current())}`,
			),
		options.signal,
	);
	let result: Capture<T>;
	try {
		result = yield* operation;
	} catch (cause) {
		active?.fail(cause);
		const evidence = active && failedCapture(cause);
		if (artifacts && evidence && cause instanceof Object)
			yield* call(() => artifacts.failure(evidence, cause));
		throw cause;
	}
	// Export is outside the action timeout and does not advance its timeline.
	const artifactPath = artifacts && (yield* call(() => artifacts.capture(result)));
	return artifactPath ? Object.freeze({ ...result, artifactPath }) : result;
}

/** Cancellation waits for bounded acquisition and closes even a late launch. */
export function useSession(options: TerminalLaunchOptions): Operation<TerminalSession> {
	return resource(function* (provide) {
		const owner = yield* useScope();
		const launching = TerminalSession.launch(options, owner).then(
			(session) => ({ ok: true as const, session }),
			(cause) => ({ ok: false as const, cause }),
		);
		try {
			const result = yield* call(() => launching);
			if (!result.ok) throw result.cause;
			yield* provide(result.session);
		} finally {
			const result = yield* call(() => launching);
			if (result.ok) yield* call(() => result.session.close());
		}
	});
}
