import { createScope, suspend, useAbortSignal, useScope, type Scope } from 'effection';
import { TerminalSession } from './terminal/session.ts';
import type { EmulatorOptions, TerminalLaunchOptions, TerminalOptions } from './types.ts';
import { AsyncExecution, asyncCapture, type AsyncCapture, useSession } from './execution.ts';
import { recordFailure, recordSuccess } from './tracing/outcome.ts';
import { SessionClosedError } from './errors.ts';
import type { AppIO } from './terminal/in-process.ts';
export type { AppIO } from './terminal/in-process.ts';

type Display = Pick<
	AsyncExecution,
	'screen' | 'waitFor' | 'resize' | 'revisions' | 'history' | 'graphics' | 'signal'
>;

export interface EmulatorExecution extends Display {
	/** Apply VT output synchronously. Terminal replies have no application to receive them. */
	write(data: string | Uint8Array): void;
	capture: AsyncCapture<EmulatorExecution>;
}

export interface Emulator extends EmulatorExecution, AsyncDisposable {
	close(): Promise<void>;
}

export interface InProcessExecution
	extends Display, Pick<AsyncExecution, 'keyboard' | 'mouse' | 'execute'> {
	capture: AsyncCapture<InProcessExecution>;
}

export interface InProcessTerminal extends InProcessExecution, AsyncDisposable {
	readonly appIO: AppIO;
	/** Start an application loop and join it during disposal. */
	run(body: (io: AppIO) => Promise<unknown> | void): void;
	close(): Promise<void>;
}

function display(execution: AsyncExecution): Display {
	return {
		screen: execution.screen,
		waitFor: execution.waitFor,
		resize: execution.resize,
		revisions: execution.revisions,
		history: execution.history,
		graphics: execution.graphics,
		signal: execution.signal,
	};
}

function emulatorExecution(execution: AsyncExecution): EmulatorExecution {
	return {
		...display(execution),
		write(data) {
			execution.signal.throwIfAborted();
			execution.session.feed(data);
		},
		capture: asyncCapture(execution, emulatorExecution),
	};
}

function localExecution(execution: AsyncExecution): InProcessExecution {
	return {
		...display(execution),
		keyboard: execution.keyboard,
		mouse: execution.mouse,
		execute: execution.execute,
		capture: asyncCapture(execution, localExecution),
	};
}

function own(
	session: TerminalSession,
	appSignal?: AbortSignal,
): AsyncDisposable & {
	execution: AsyncExecution;
	close(): Promise<void>;
} {
	const controller = new AbortController();
	const signal = appSignal ?? controller.signal;
	const scope = createScope();
	const execution = new AsyncExecution({ session, scope, signal });
	let closing: Promise<void> | undefined;
	const dispose = async (): Promise<void> => {
		if (!appSignal) controller.abort(new SessionClosedError('Emulator closed'));
		try {
			await session.close();
		} finally {
			await scope[Symbol.asyncDispose]();
		}
	};
	const close = (): Promise<void> => (closing ??= Promise.resolve().then(dispose));
	return { execution, close, [Symbol.asyncDispose]: close };
}

/** Feed output directly into the VT engine, without starting an application. */
export async function createEmulator(options: EmulatorOptions = {}): Promise<Emulator> {
	const session = await TerminalSession.emulate(options);
	const { execution, ...lifetime } = own(session);
	return { ...emulatorExecution(execution), ...lifetime };
}

/** Connect an application through a private PTY by default. Pass transport: streams() for isolated streams. */
export async function createTerminal(options: TerminalOptions = {}): Promise<InProcessTerminal> {
	const { session, connection } = await TerminalSession.connect(options);
	const { appIO } = connection;
	const { execution, ...lifetime } = own(session, appIO.signal);
	return {
		...localExecution(execution),
		appIO,
		run(body) {
			appIO.signal.throwIfAborted();
			connection.track(Promise.resolve().then(() => body(appIO)));
		},
		...lifetime,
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
