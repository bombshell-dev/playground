import { createScope, suspend, useAbortSignal, useScope, type Scope } from 'effection';
import { TerminalSession } from './terminal/session.ts';
import type { TerminalLaunchOptions, TerminalOptions } from './types.ts';
import { AsyncExecution, type Capture, type CaptureOptions, useSession } from './execution.ts';
import { recordFailure, recordSuccess } from './tracing/outcome.ts';
import { SessionClosedError } from './errors.ts';
import type { AppIO } from './terminal/in-process.ts';
export type { AppIO } from './terminal/in-process.ts';

/** Shared test capabilities, including the child passed to a local capture. */
export interface InProcessExecution extends Pick<
	AsyncExecution,
	| 'screen'
	| 'keyboard'
	| 'mouse'
	| 'waitFor'
	| 'resize'
	| 'execute'
	| 'revisions'
	| 'history'
	| 'graphics'
	| 'signal'
> {
	capture(
		options: CaptureOptions,
		body: (child: InProcessExecution) => Promise<unknown>,
	): Promise<Capture>;
}

export interface InProcessTerminal extends InProcessExecution, AsyncDisposable {
	readonly appIO: AppIO;
	/** Start an application loop and join it during disposal. */
	run(body: () => Promise<unknown> | void): void;
	close(): Promise<void>;
}

function localExecution(execution: AsyncExecution): InProcessExecution {
	return {
		screen: execution.screen,
		keyboard: execution.keyboard,
		mouse: execution.mouse,
		waitFor: execution.waitFor,
		resize: execution.resize,
		execute: execution.execute,
		revisions: execution.revisions,
		history: execution.history,
		graphics: execution.graphics,
		signal: execution.signal,
		capture: (options, body) => execution.capture(options, (child) => body(localExecution(child))),
	};
}

/** Connect directly to a component or CLI through isolated Node streams. */
export async function createTerminal(options: TerminalOptions = {}): Promise<InProcessTerminal> {
	const { session, connection } = await TerminalSession.connect(options);
	const scope = createScope();
	const { appIO, run } = connection;
	const execution = new AsyncExecution({ session, scope, signal: appIO.signal });
	let closing: Promise<void> | undefined;
	const dispose = async (): Promise<void> => {
		try {
			await session.close();
		} finally {
			await scope[Symbol.asyncDispose]();
		}
	};
	const close = (): Promise<void> => (closing ??= Promise.resolve().then(dispose));
	return {
		...localExecution(execution),
		appIO,
		run,
		close,
		[Symbol.asyncDispose]: close,
	};
}

/** An owned execution scope. Locators and capture results do not own this lifetime. */
export class Terminal extends AsyncExecution implements AsyncDisposable {
	#disposing?: Promise<void>;
	#failureRecorded = false;
	private readonly disposeScope: () => Promise<void>;
	constructor(owner: {
		session: TerminalSession;
		scope: Scope;
		signal: AbortSignal;
		dispose(): Promise<void>;
	}) {
		super(owner);
		this.disposeScope = owner.dispose;
	}
	/** Runner fixtures can report failures that async disposal cannot observe. */
	recordFailure = async (error: unknown): Promise<void> => {
		this.#failureRecorded = true;
		await recordFailure(this.session, error);
	};
	// Publish the disposal promise before abort listeners can reenter this method.
	[Symbol.asyncDispose] = (): Promise<void> =>
		(this.#disposing ??= Promise.resolve().then(() => this.#dispose()));
	async #dispose(): Promise<void> {
		await this.disposeScope();
		if (!this.#failureRecorded) await recordSuccess(this.session);
	}
	close = (): Promise<void> => this[Symbol.asyncDispose]();
}

/** Launch an owned terminal. Use await using, close(), or a runner fixture to release it. */
export async function launchTerminal(options: TerminalLaunchOptions): Promise<Terminal> {
	const scope = createScope();
	const controller = new AbortController();
	const dispose = async (): Promise<void> => {
		controller.abort(new SessionClosedError('Terminal scope disposed'));
		await scope[Symbol.asyncDispose]();
	};
	let resolveReady!: (terminal: Terminal) => void;
	let rejectReady!: (error: unknown) => void;
	const ready = new Promise<Terminal>((resolve, reject) => {
		resolveReady = resolve;
		rejectReady = reject;
	});
	const lifetime = scope.run(function* () {
		const session = yield* useSession(options);
		const terminal = new Terminal({
			session,
			scope: yield* useScope(),
			signal: AbortSignal.any([controller.signal, yield* useAbortSignal()]),
			dispose,
		});
		resolveReady(terminal);
		yield* suspend();
	});
	// A failed launch rejects acquisition. Normal disposal halts this task after
	// acquisition; its rejection is still observed, rather than left unhandled.
	void lifetime.catch(rejectReady);
	try {
		return await ready;
	} catch (error) {
		await dispose();
		throw error;
	}
}

/** Run a test body with the same owned lifetime as launchTerminal. */
export async function withTerminal<T>(
	options: TerminalLaunchOptions,
	body: (terminal: AsyncExecution) => Promise<T>,
): Promise<T> {
	await using terminal = await launchTerminal(options);
	try {
		return await body(terminal);
	} catch (error) {
		await terminal.recordFailure(error);
		throw error;
	}
}
