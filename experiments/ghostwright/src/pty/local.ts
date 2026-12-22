import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { InvalidOptionsError, SessionClosedError } from '../errors.ts';
import { assertSupportedRuntime, normalizeViewport, resolveAssets } from '../profile.ts';
import { Output, type AppIO } from '../terminal/in-process.ts';
import type { Viewport } from '../types.ts';
import { SidecarClient } from './client.ts';
import { FrameKind, RAW_LIMIT } from './protocol.ts';

type Size = Required<Viewport>;

async function writeOutput(host: SidecarClient, chunk: Buffer): Promise<void> {
	for (let offset = 0; offset < chunk.length; offset += RAW_LIMIT)
		await host.request(FrameKind.APP_WRITE, chunk.subarray(offset, offset + RAW_LIMIT), true);
}

/** One private PTY. The native host owns both descriptors for its entire lifetime. */
export class Pty implements AsyncDisposable {
	readonly input: AppIO['input'];
	readonly #output: Output;
	readonly #host: SidecarClient;
	readonly stopInput: () => void;
	#viewport: Size;
	#owner?: () => Promise<void>;
	#closing?: Promise<void>;
	#closed = false;
	#failure?: Error;
	#mode?: Promise<void>;

	/** @internal */
	constructor(host: SidecarClient, size: Size) {
		this.#host = host;
		this.#viewport = Object.freeze(size);
		const input: AppIO['input'] = Object.assign(
			new Readable({
				read() {
					void host.request(FrameKind.APP_READ).catch((error) => input.destroy(error));
				},
			}),
			{
				isTTY: true as const,
				isRaw: false,
				setRawMode: (raw: boolean) => {
					input.isRaw = raw;
					this.#mode = host.request<void>(FrameKind.SET_RAW, raw);
					void this.#mode.catch((error) => input.destroy(error));
					return input;
				},
			},
		);
		this.input = input;
		this.#output = Object.assign(
			new Output({
				write(chunk: Buffer, _encoding, done) {
					void writeOutput(host, chunk).then(() => done(), done);
				},
			}),
			size,
		);
		this.stopInput = host.on('appInput', (bytes) => {
			if (!input.destroyed && !input.readableEnded && !this.#closing)
				input.push(bytes.length ? Buffer.from(bytes) : null);
		});
		host.on('fatal', (error) => {
			this.#failure = error;
		});
	}

	get output(): Output {
		if (!this.#owner)
			throw new InvalidOptionsError('Attach the PTY before writing application output');
		return this.#output;
	}

	get viewport(): Readonly<Size> {
		return this.#viewport;
	}

	/** @internal */
	attach({
		receive,
		fail,
		close,
	}: {
		receive(data: Uint8Array): void;
		fail(error: unknown): void;
		close(): Promise<void>;
	}): void {
		if (this.#failure) throw this.#failure;
		if (this.#closing || this.#closed) throw new SessionClosedError('PTY is closed');
		if (this.#owner) throw new InvalidOptionsError('PTY already belongs to a terminal');
		this.#owner = close;
		this.#host.on('output', receive);
		this.#host.on('fatal', fail);
	}

	/** @internal */
	async deliver(bytes: Uint8Array, signal: AbortSignal): Promise<void> {
		await this.#mode;
		await this.#host.write(bytes, signal);
	}

	/** @internal */
	async resize(size: Size): Promise<void> {
		await this.#host.resize(size);
		this.#viewport = Object.freeze(size);
		const changed = this.#output.columns !== size.columns || this.#output.rows !== size.rows;
		Object.assign(this.#output, size);
		if (changed) this.#output.emit('resize');
	}

	/** @internal */
	async flush(): Promise<void> {
		// First cross the Writable queue, then drain the PTY master before the host ACK.
		if (this.#output.writableEnded && !this.#output.writableFinished)
			await finished(this.#output, { cleanup: true });
		else if (this.#output.writableLength)
			await new Promise<void>((resolve, reject) =>
				this.#output.write('', (error) => (error ? reject(error) : resolve())),
			);
		await this.#mode;
		await this.#host.request(FrameKind.FLUSH);
	}

	async #drain(): Promise<void> {
		try {
			await this.flush();
		} finally {
			try {
				await this.#host.close();
			} finally {
				this.#closed = true;
				this.destroy();
			}
		}
	}

	/** @internal */
	destroy(): void {
		if (!this.#closed) this.#host.forceKill();
		this.#closed = true;
		this.input.destroy();
		this.#output.destroy();
	}

	/** @internal */
	release(): Promise<void> {
		return (this.#closing ??= this.#drain());
	}

	close(): Promise<void> {
		return this.#closing ?? this.#owner?.() ?? this.release();
	}

	[Symbol.asyncDispose](): Promise<void> {
		return this.close();
	}
}

/** Open a private PTY for an application that runs in the test process. */
export async function openPty(viewport?: Viewport): Promise<Pty> {
	assertSupportedRuntime();
	const size = normalizeViewport(viewport);
	const assets = await resolveAssets();
	const host = await SidecarClient.start(assets.host);
	try {
		await host.request(FrameKind.OPEN, size);
		return new Pty(host, size);
	} catch (error) {
		await host.close().catch(() => host.forceKill());
		throw error;
	}
}
