import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { resolveAssets } from '../profile.ts';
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
export class Pty {
	readonly input: AppIO['input'];
	readonly output: Output;
	readonly #host: SidecarClient;
	readonly stopInput: () => void;
	#mode?: Promise<void>;
	#writing?: Promise<void>;

	constructor(host: SidecarClient, size: Size) {
		this.#host = host;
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
		this.output = Object.assign(
			new Output({
				write: (chunk: Buffer, _encoding, done) => {
					this.#writing = writeOutput(host, chunk);
					void this.#writing.then(() => done(), done);
				},
			}),
			size,
		);
		this.stopInput = host.on('appInput', (bytes) => {
			if (!input.destroyed && !input.readableEnded)
				input.push(bytes.length ? Buffer.from(bytes) : null);
		});
	}

	attach(receive: (data: Uint8Array) => void, fail: (error: unknown) => void): void {
		this.#host.on('output', receive);
		this.#host.on('fatal', fail);
	}

	async deliver(bytes: Uint8Array, signal: AbortSignal): Promise<void> {
		await this.#mode;
		await this.#host.write(bytes, signal);
	}

	async resize(size: Size): Promise<void> {
		await this.#host.resize(size);
		const changed = this.output.columns !== size.columns || this.output.rows !== size.rows;
		Object.assign(this.output, size);
		if (changed) this.output.emit('resize');
	}

	async flush(): Promise<void> {
		// First cross the Writable queue, then drain the PTY master before the host ACK.
		if (this.output.destroyed) {
			// destroy() drops queued chunks, but the host still owns the current write.
			await this.#writing;
		} else if (this.output.writableEnded && !this.output.writableFinished)
			await finished(this.output, { cleanup: true });
		else if (this.output.writableLength)
			await new Promise<void>((resolve, reject) =>
				this.output.write('', (error) => (error ? reject(error) : resolve())),
			);
		await this.#mode;
		await this.#host.request(FrameKind.FLUSH);
	}

	async release(): Promise<void> {
		try {
			await this.flush();
		} finally {
			await this.#host.close();
		}
	}

	destroy(): void {
		this.#host.forceKill();
		this.input.destroy();
		this.output.destroy();
	}
}

/** Open the terminal's private PTY after the emulator is ready. */
export async function openPty(size: Size): Promise<Pty> {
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
