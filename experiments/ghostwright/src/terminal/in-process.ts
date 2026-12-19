import { Readable, Writable } from 'node:stream';
import { GhostwrightError, SessionClosedError, WriteInterruptedError } from '../errors.ts';
import type { Viewport } from '../types.ts';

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

class Output extends Writable {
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

/** Streams owned by one terminal. The application can write restoration bytes while stopping. */
export interface AppIO {
	readonly input: Readable & Pick<Input, 'isTTY' | 'isRaw' | 'setRawMode'>;
	readonly output: Output;
	readonly signal: AbortSignal;
}

/** Connect the session's byte transport directly to an application's streams. */
export class InProcessConnection {
	readonly appIO: AppIO;
	readonly #controller = new AbortController();
	readonly #input = new Input();
	readonly #applications: Promise<void>[] = [];
	#failure?: Error;

	constructor(viewport: Required<Viewport>, receive: (bytes: Uint8Array) => void) {
		const input = this.#input;
		const output = new Output({
			write(chunk: Buffer, _encoding, done) {
				try {
					receive(chunk);
					done();
				} catch (error) {
					done(error instanceof Error ? error : new Error(String(error)));
				}
			},
		});
		Object.assign(output, viewport);
		this.appIO = Object.freeze({ input, output, signal: this.#controller.signal });
		input.on('error', this.#fail);
		output.on('error', this.#fail);
	}
	#fail = (cause: unknown): void => {
		this.#failure ??= cause instanceof Error ? cause : new Error(String(cause));
		this.#controller.abort(this.#failure);
	};
	run = (body: () => Promise<unknown> | void): void => {
		this.appIO.signal.throwIfAborted();
		this.#applications.push(
			Promise.resolve().then(async () => {
				try {
					await body();
				} catch (cause) {
					const { signal } = this.appIO;
					if (!signal.aborted || cause !== signal.reason) this.#fail(cause);
				}
			}),
		);
	};
	async write(data: Uint8Array, signal?: AbortSignal): Promise<{ bytesWritten: number }> {
		const { signal: owner } = this.appIO;
		await this.#input.deliver(data, signal ? AbortSignal.any([owner, signal]) : owner);
		return { bytesWritten: data.length };
	}
	async resize(viewport: Required<Viewport>): Promise<{ bytesWritten: number }> {
		const { output } = this.appIO;
		Object.assign(output, viewport);
		output.emit('resize');
		return { bytesWritten: 0 };
	}
	async close(): Promise<void> {
		const { input, output } = this.appIO;
		this.#controller.abort(new SessionClosedError('In-process terminal closed'));
		input.push(null);
		let deadline: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.all(this.#applications),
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
			if (this.#failure) throw this.#failure;
		} finally {
			clearTimeout(deadline);
			input.destroy();
			output.destroy();
		}
	}
}
