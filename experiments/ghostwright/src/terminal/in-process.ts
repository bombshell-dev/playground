import type { Pty } from '../pty/local.ts';
import { Readable, Writable } from 'node:stream';
import { GhostwrightError, SessionClosedError, WriteInterruptedError } from '../errors.ts';
import type { Viewport } from '../types.ts';

/** A reusable connection choice. Each terminal owns the resources it opens. */
export interface TerminalTransport {
	readonly name: 'streams' | 'pty';
}

// oxlint-disable bombshell-dev/exported-function-async -- Test runners collect transport choices synchronously before opening terminals.
/** Deliver input directly to the application's isolated streams. */
export function streams(): TerminalTransport {
	return Object.freeze({ name: 'streams' });
}

/** Run application I/O through a fresh kernel PTY when the terminal opens. */
export function pty(): TerminalTransport {
	return Object.freeze({ name: 'pty' });
}

// oxlint-enable bombshell-dev/exported-function-async

/** Application input. Buffer early keystrokes until a reader attaches. */
class Input extends Readable {
	readonly isTTY = true;
	isRaw = false;
	#ready?: () => void;
	override _read(): void {
		this.#ready?.();
	}
	setRawMode(raw: boolean): this {
		this.isRaw = raw;
		return this;
	}
	override resume(): this {
		return this.listenerCount('data') ? super.resume() : this;
	}
	/** The session serializes writes, so at most one chunk waits for a reader. */
	async deliver(bytes: Uint8Array, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		if (this.destroyed) throw new SessionClosedError('Application input closed');
		if (this.readableLength >= this.readableHighWaterMark) {
			await new Promise<void>((resolve, reject) => {
				const cancel = (): void => {
					cleanup();
					reject(new WriteInterruptedError(0, 'Application input interrupted'));
				};
				const cleanup = (): void => {
					this.#ready = undefined;
					signal.removeEventListener('abort', cancel);
					this.off('close', cancel);
				};
				this.#ready = () => {
					cleanup();
					resolve();
				};
				signal.addEventListener('abort', cancel, { once: true });
				this.once('close', cancel);
			});
			signal.throwIfAborted();
		}
		this.push(Buffer.from(bytes));
	}
}

/** Window and color capabilities shared by both application transports. */
export class Output extends Writable {
	readonly isTTY = true;
	columns = 80;
	rows = 24;
	getColorDepth(): number {
		return 24;
	}
	hasColors(): boolean {
		return true;
	}
	getWindowSize(): [number, number] {
		return [this.columns, this.rows];
	}
}

class Streams {
	readonly input = new Input();
	readonly output: Output;

	constructor(viewport: Required<Viewport>, receive: (bytes: Uint8Array) => void) {
		this.output = new Output({
			write(chunk: Buffer, _encoding, done) {
				try {
					receive(chunk);
					done();
				} catch (error) {
					done(error instanceof Error ? error : new Error(String(error)));
				}
			},
		});
		Object.assign(this.output, viewport);
	}

	deliver(data: Uint8Array, signal: AbortSignal): Promise<void> {
		return this.input.deliver(data, signal);
	}

	resize(viewport: Required<Viewport>): void {
		Object.assign(this.output, viewport);
		this.output.emit('resize');
	}

	destroy(): void {
		this.input.destroy();
		this.output.destroy();
	}
}

/** Streams owned by one terminal. The application can write restoration bytes while stopping. */
export interface AppIO {
	readonly input: Readable & {
		readonly isTTY: true;
		isRaw: boolean;
		setRawMode(raw: boolean): AppIO['input'];
	};
	readonly output: Output;
	readonly signal: AbortSignal;
}

/** Connect the session's byte transport directly to an application's streams. */
export class InProcessConnection {
	readonly appIO: AppIO;
	readonly #controller = new AbortController();
	readonly #transport: Streams | Pty;
	readonly #applications: Promise<void>[] = [];
	#failure?: Error;

	constructor({
		viewport,
		receive,
		pty: pair,
	}: {
		viewport: Required<Viewport>;
		receive(bytes: Uint8Array): void;
		pty?: Pty;
	}) {
		pair?.attach(receive, this.#fail);
		this.#transport = pair ?? new Streams(viewport, receive);
		const { input, output } = this.#transport;
		this.appIO = Object.freeze({ input, output, signal: this.#controller.signal });
		input.on('error', this.#fail);
		output.on('error', this.#fail);
	}
	#fail = (cause: unknown): void => {
		this.#failure ??= cause instanceof Error ? cause : new Error(String(cause));
		this.#controller.abort(this.#failure);
	};
	/** Join the application before releasing its streams, including restoration writes. */
	track(work: Promise<unknown>): void {
		this.#applications.push(
			work.then(
				() => {},
				(cause) => {
					const { signal } = this.appIO;
					if (!signal.aborted || cause !== signal.reason) this.#fail(cause);
				},
			),
		);
	}
	async write(data: Uint8Array, signal?: AbortSignal): Promise<{ bytesWritten: number }> {
		const { signal: owner } = this.appIO;
		await this.#transport.deliver(data, signal ? AbortSignal.any([owner, signal]) : owner);
		return { bytesWritten: data.length };
	}
	async resize(viewport: Required<Viewport>): Promise<{ bytesWritten: number }> {
		await this.#transport.resize(viewport);
		return { bytesWritten: 0 };
	}
	flush(): Promise<void> | undefined {
		if ('flush' in this.#transport) return this.#transport.flush();
	}
	async close(): Promise<void> {
		const { input } = this.appIO;
		this.#controller.abort(new SessionClosedError('In-process terminal closed'));

		// A pending APP_READ can still complete before the application finishes cleanup.
		if ('stopInput' in this.#transport) this.#transport.stopInput();
		if (!input.readableEnded && !input.destroyed) input.push(null);
		let deadline: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.all(this.#applications).then(() => {
					if ('release' in this.#transport) return this.#transport.release();
				}),
				new Promise<never>((_resolve, reject) => {
					deadline = setTimeout(
						() =>
							reject(
								new GhostwrightError({
									code: 'GW_IN_PROCESS_CLEANUP',
									message: 'Application did not finish after abort and input EOF',
								}),
							),
						1000,
					);
				}),
			]);
		} catch (cause) {
			// A final flush on a dead PTY must not mask the error that stopped the app.
			throw this.#failure ?? cause;
		} finally {
			clearTimeout(deadline);
			this.#transport.destroy();
		}
		if (this.#failure) throw this.#failure;
	}
}
