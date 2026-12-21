export { composeOperation, createKeyboardOperations } from '../operations.ts';
import { animationFrames, type AnimationFrame, type AnimationOptions } from '../animation.ts';
import type { TerminalProgram } from '../operations.ts';
import { call, scoped, type Operation } from 'effection';
import type {
	ExitOptions,
	ActionReceipt,
	KeyName,
	HistoryQuery,
	HistorySearchOptions,
	KeyPress,
	HoverOptions,
	MouseOptions,
	RevisionCollectionOptions,
	ScreenReader,
	TerminalLaunchOptions,
	TraceableInputOptions,
	Viewport,
} from '../types.ts';
import {
	execution,
	useSession,
	captureOperation,
	type CaptureOptions,
	type Capture,
	type AsyncExecution,
} from '../execution.ts';
import { recordFailure, recordSuccess } from '../tracing/outcome.ts';
import type { ScreenQueries } from '../queries.ts';
import type { WaitForOptions } from '../wait-for.ts';
import type { MouseTarget, DragOffset, WheelDelta } from '../mouse.ts';
import type { RegionLocator } from '../locators.ts';

interface FrameScope<T> {
	frame<Result>(timeMs: number, draw: (child: T) => Operation<Result>): Operation<Result>;
}

type DrawBody<Result = unknown> = (
	child: EffectionTerminal & FrameScope<EffectionTerminal>,
) => Operation<Result>;

/** Build a reusable animation whose draws run in the capture's Effection scope. */
export function animate<Result, T = EffectionTerminal>(
	options: AnimationOptions,
	draw: (terminal: T, frame: AnimationFrame) => Operation<Result>,
) {
	const frames = animationFrames(options);
	return function* ({ frame }: FrameScope<T>): Operation<Result[]> {
		const values: Result[] = [];
		for (const sample of frames) {
			values.push(yield* frame(sample.timeMs, (terminal) => draw(terminal, sample)));
		}
		return values;
	};
}

type OperationQueries = {
	[K in keyof ScreenQueries]: ScreenQueries[K] extends (...args: infer A) => Promise<infer R>
		? (...args: A) => Operation<R>
		: ScreenQueries[K];
};
/** Effection wrapper around a TerminalSession. */
export class EffectionTerminal {
	/** @internal */
	readonly inner: AsyncExecution;
	constructor(inner: AsyncExecution) {
		this.inner = inner;
		this.capture = this.capture.bind(this);
	}
	/** Bridge Promise APIs through a child of the invoking scope, not the session owner. */
	private invoke<T>(body: (terminal: AsyncExecution) => Promise<T>): Operation<T> {
		const owner = this.inner;
		return owner.runOperation(function* () {
			const invocation = yield* execution(owner.session, owner.keyboardMiddleware);
			return yield* call(() => body(invocation));
		});
	}
	get signal(): AbortSignal {
		return this.inner.signal;
	}
	waitFor = <T>(callback: () => T | PromiseLike<T>, options?: WaitForOptions): Operation<T> =>
		this.invoke((inner) => inner.waitFor(callback, options));
	capture<Result>(body: DrawBody<Result>): Operation<Capture<Result>>;
	capture<Result>(
		options: CaptureOptions & { until?: undefined },
		body: DrawBody<Result>,
	): Operation<Capture<Result>>;
	capture<Result>(
		options: CaptureOptions,
		body: (terminal: EffectionTerminal) => Operation<Result>,
	): Operation<Capture<Result>>;
	capture(first: CaptureOptions | DrawBody, body?: DrawBody): Operation<Capture> {
		return this.inner.runOperation(() =>
			captureOperation(this.inner, {
				options: typeof first === 'function' ? {} : first,
				body: (child, clip) => {
					const terminal = new EffectionTerminal(child);
					const run = typeof first === 'function' ? first : body!;
					const frame = <T>(
						time: number,
						draw: (child: EffectionTerminal) => Operation<T>,
					): Operation<T> => clip.frame(time, () => draw(terminal));
					return run(Object.assign(terminal, { frame }));
				},
			}),
		);
	}
	/** Invoke a program directly in the caller scope through owned capabilities. */
	execute = <T>(program: TerminalProgram<T>): Operation<T> => this.inner.runOperation(program);
	keyboard = {
		press: (k: KeyName | KeyPress) => this.inner.operations.keyboard.press(k),
		type: (t: string, o?: TraceableInputOptions) => this.inner.operations.keyboard.type(t, o),
		paste: (t: string, o?: TraceableInputOptions) => this.inner.operations.keyboard.paste(t, o),
		focus: (s: 'in' | 'out') => this.inner.operations.keyboard.focus(s),
		write: (d: Uint8Array) => this.inner.operations.keyboard.write(d),
	};
	mouse = {
		hover: (p: MouseTarget, o?: HoverOptions) => this.invoke((inner) => inner.mouse.hover(p, o)),
		down: (p: MouseTarget, o?: MouseOptions) => this.invoke((inner) => inner.mouse.down(p, o)),
		up: (p: MouseTarget, o?: MouseOptions) => this.invoke((inner) => inner.mouse.up(p, o)),
		click: (p: MouseTarget, o?: MouseOptions) => this.invoke((inner) => inner.mouse.click(p, o)),
		doubleClick: (p: MouseTarget, o?: MouseOptions) =>
			this.invoke((inner) => inner.mouse.doubleClick(p, o)),
		// oxlint-disable-next-line bombshell-dev/max-params -- wraps mouse.drag(start, end, options) API
		drag: (a: MouseTarget, b: MouseTarget | DragOffset, o?: MouseOptions) =>
			this.invoke((inner) => inner.mouse.drag(a, b, o)),
		wheel: (target: MouseTarget, delta: WheelDelta) =>
			this.invoke((inner) => inner.mouse.wheel(target, delta)),
	};
	process = {
		status: () => this.inner.process.status(),
		signal: (s: string, t?: 'child' | 'process-group') =>
			this.invoke((inner) => inner.process.signal(s, t)),
		waitForExit: (o?: ExitOptions) => this.invoke((inner) => inner.process.waitForExit(o)),
	};
	get screen(): ScreenReader & OperationQueries {
		const screen = this.inner.screen;
		return Object.freeze({
			...screen,
			findBy: (locator: RegionLocator, options?: WaitForOptions) =>
				this.invoke((inner) => inner.screen.findBy(locator, options)),
			findAllBy: (locator: RegionLocator, options?: WaitForOptions) =>
				this.invoke((inner) => inner.screen.findAllBy(locator, options)),
			findByText: (...args: Parameters<ScreenQueries['findByText']>) =>
				this.invoke((inner) => inner.screen.findByText(...args)),
			findAllByText: (...args: Parameters<ScreenQueries['findAllByText']>) =>
				this.invoke((inner) => inner.screen.findAllByText(...args)),
		});
	}
	revisions = {
		collect: (options: RevisionCollectionOptions) =>
			this.invoke((inner) => inner.revisions.collect(options)),
	};
	history = {
		read: (query?: HistoryQuery) => this.invoke((inner) => inner.history.read(query)),
		findText: (text: string, options?: HistorySearchOptions) =>
			this.invoke((inner) => inner.history.findText(text, options)),
	};
	graphics = {
		inspectImage: (id: number) => this.invoke((inner) => inner.graphics.inspectImage(id)),
		copyImageData: (id: number) => this.invoke((inner) => inner.graphics.copyImageData(id)),
	};
	resize = (viewport: Viewport): Operation<ActionReceipt> =>
		this.invoke((inner) => inner.resize(viewport));
}
/** Launch a terminal session, run an Effection operation body, and clean up when done. */
export function* withTerminal<T>(
	options: TerminalLaunchOptions,
	body: (terminal: EffectionTerminal) => Operation<T>,
): Operation<T> {
	return yield* scoped(function* () {
		const session = yield* useSession(options);
		const terminal = yield* execution(session);
		try {
			const result: T = yield* body(new EffectionTerminal(terminal));
			yield* call(() => recordSuccess(session));
			return result;
		} catch (error) {
			yield* call(() => recordFailure(session, error));
			throw error;
		}
	});
}
