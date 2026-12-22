import { PACKAGE_VERSION } from '../assets.ts';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
// oxlint-disable-next-line no-restricted-imports -- path module needed for path resolution
import { dirname } from 'node:path';
import {
	DenoPermissionError,
	GhostwrightError,
	HostCommandTimeoutError,
	ProtocolError,
	SidecarExitedError,
	WriteInterruptedError,
} from '../errors.ts';
import {
	decodeCbor,
	encodeCbor,
	encodeFrame,
	FrameDecoder,
	FrameKind,
	PROTOCOL_VERSION,
	type Frame,
} from './protocol.ts';

export interface SidecarEvents {
	appInput: (data: Uint8Array) => void;
	output: (data: Uint8Array, sequence: number) => void;
	exit: (value: { exitCode: number | null; signal: string | null }) => void;
	eof: () => void;
	fatal: (error: Error) => void;
}
type Key = keyof SidecarEvents;
type SpawnResponse = { pid?: number; processGroupId?: number };
type AckResponse = { bytesWritten?: number };
/** IPC client that communicates with a PTY host sidecar process. */
export class SidecarClient {
	#child: ChildProcessWithoutNullStreams;
	#sequence = 1;
	#pending = new Map<
		number,
		{
			kind: FrameKind;
			resolve: (v: unknown) => void;
			reject: (e: unknown) => void;
			timer: ReturnType<typeof setTimeout> | undefined;
			interim?: Record<string, unknown>;
		}
	>();
	#listeners: { [K in Key]: Set<SidecarEvents[K]> } = {
		appInput: new Set(),
		output: new Set(),
		exit: new Set(),
		eof: new Set(),
		fatal: new Set(),
	};
	#decoder = new FrameDecoder();
	#stderr = '';
	#closed = false;
	#local = false;
	#applicationPid?: number;
	#applicationPgid?: number;
	#exited: Promise<void>;
	private constructor(
		child: ChildProcessWithoutNullStreams,
		readonly commandTimeoutMs: number,
	) {
		this.#child = child;
		this.#exited = new Promise((resolve) => child.once('close', () => resolve()));
		child.stdin.on('error', (error) => this.#fail(error));
		child.stdout.on('data', (b: Buffer) => {
			try {
				for (const f of this.#decoder.push(b)) this.#frame(f);
			} catch (e) {
				this.#fail(e as Error);
			}
		});
		child.stderr.on('data', (b: Buffer) => {
			this.#stderr = (this.#stderr + b.toString()).slice(-8192);
		});
		// Process exit can precede the final stdout ACK. Drain stdio before
		// deciding that the host disappeared without completing its requests.
		child.on('close', (code, signal) => {
			if (!this.#closed)
				this.#fail(new SidecarExitedError(`PTY host exited (${code ?? signal}); ${this.#stderr}`));
		});
		child.on('error', (error) =>
			this.#fail(
				'Deno' in globalThis && /permission|denied|EACCES|requires run access/i.test(error.message)
					? new DenoPermissionError(
							`Deno cannot execute Ghostwright's PTY host. Retry with --allow-read=${dirname(child.spawnfile)} --allow-run=${child.spawnfile}`,
							{ cause: error },
						)
					: new SidecarExitedError(`PTY host failed: ${error.message}`, { cause: error }),
			),
		);
	}
	static async start(path: string, timeoutMs = 5000): Promise<SidecarClient> {
		const child = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'] });
		const c = new SidecarClient(child, timeoutMs);
		await c.request(FrameKind.HELLO, {
			minVersion: PROTOCOL_VERSION,
			maxVersion: PROTOCOL_VERSION,
			clientVersion: PACKAGE_VERSION,
		});
		return c;
	}
	on<K extends Key>(key: K, listener: SidecarEvents[K]): () => boolean {
		this.#listeners[key].add(listener);
		return () => this.#listeners[key].delete(listener);
	}
	#emit<K extends Key>(key: K, ...args: Parameters<SidecarEvents[K]>): void {
		for (const f of this.#listeners[key])
			try {
				(f as (...a: readonly unknown[]) => void)(...args);
			} catch (e) {
				this.#fail(e as Error);
			}
	}
	#frame(f: Frame): void {
		if (f.kind === FrameKind.APP_INPUT) {
			this.#emit('appInput', f.payload);
			return;
		}
		if (f.kind === FrameKind.OUTPUT) {
			this.#emit('output', f.payload, f.sequence);
			return;
		}
		if (f.kind === FrameKind.PROCESS_EXIT) {
			this.#emit(
				'exit',
				decodeCbor(f.payload) as { exitCode: number | null; signal: string | null },
			);
			return;
		}
		if (f.kind === FrameKind.PTY_EOF) {
			this.#emit('eof');
			return;
		}
		if (f.kind === FrameKind.ERROR && f.correlation === 0) {
			const d = decodeCbor(f.payload) as { code: string; message: string };
			this.#fail(new ProtocolError(`${d.code}: ${d.message}`));
			return;
		}
		const p = this.#pending.get(f.correlation);
		if (!p) throw new ProtocolError(`Uncorrelated sidecar response ${f.correlation}`);
		if (f.kind === FrameKind.SPAWNED && p.kind === FrameKind.SPAWN) {
			const spawned = decodeCbor(f.payload) as Record<string, unknown>;
			p.interim = spawned;
			this.#applicationPid = spawned.pid as number;
			this.#applicationPgid = spawned.processGroupId as number;
			return;
		}
		clearTimeout(p.timer);
		this.#pending.delete(f.correlation);
		if (f.kind === FrameKind.ERROR) {
			const d = decodeCbor(f.payload) as { code: string; message: string; bytesWritten?: number };
			p.reject(
				d.code === 'GW_WRITE_INTERRUPTED' && d.bytesWritten !== undefined
					? new WriteInterruptedError(d.bytesWritten, d.message)
					: new GhostwrightError({ code: d.code, message: d.message }),
			);
		} else {
			if (p.kind === FrameKind.OPEN) this.#local = true;
			const response = f.payload.length ? decodeCbor(f.payload) : {};
			p.resolve(
				p.interim ? { ...p.interim, ...(response as object), execPending: false } : response,
			);
		}
	}
	#rejectPending(error: Error): void {
		for (const p of this.#pending.values()) {
			clearTimeout(p.timer);
			p.reject(error);
		}
		this.#pending.clear();
	}
	#fail(error: Error): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#rejectPending(error);
		this.#emit('fatal', error);
		// A killed sidecar cannot run Rust Drop. Own this last-resort cleanup here.
		if (
			this.#applicationPgid &&
			this.#applicationPgid === this.#applicationPid &&
			this.#applicationPgid > 1
		) {
			try {
				process.kill(-this.#applicationPgid, 'SIGKILL');
			} catch {}
		}
		this.#child.kill('SIGKILL');
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- request needs kind, value, raw flag, and timeout
	request<T = unknown>(
		kind: FrameKind,
		value?: unknown,
		raw = false,
		timeout = this.commandTimeoutMs,
	): Promise<T> {
		if (this.#closed) return Promise.reject(new SidecarExitedError('PTY host is closed'));
		if (this.#sequence === 0xffffffff)
			return Promise.reject(new ProtocolError('Client sequence exhausted'));
		const sequence = this.#sequence++,
			payload = raw
				? (value as Uint8Array)
				: value === undefined
					? new Uint8Array()
					: encodeCbor(value);
		const data = encodeFrame({ kind, sequence, correlation: 0, payload });
		return new Promise<T>((resolve, reject) => {
			// A private PTY shares the application's event loop. A pause or a slow
			// reader can delay any I/O acknowledgement for as long as necessary.
			const onTimeout = (): void => {
				this.#pending.delete(sequence);
				let fallback = 'not attempted: no trusted application process group';
				if (
					this.#applicationPgid &&
					this.#applicationPid &&
					this.#applicationPgid === this.#applicationPid &&
					this.#applicationPgid > 1
				) {
					try {
						process.kill(-this.#applicationPgid, 'SIGKILL');
						fallback = `sent SIGKILL to process group ${this.#applicationPgid}`;
					} catch (cause) {
						fallback = `process-group fallback failed: ${cause instanceof Error ? cause.message : String(cause)}`;
					}
				}
				const error = new HostCommandTimeoutError(
					`PTY host did not acknowledge command ${kind} sequence ${sequence} within ${timeout} ms; ${fallback}`,
				);
				reject(error);
				this.#fail(error);
			};
			const timer =
				this.#local && kind !== FrameKind.CLOSE ? undefined : setTimeout(onTimeout, timeout);
			this.#pending.set(sequence, {
				kind,
				resolve: resolve as (v: unknown) => void,
				reject,
				timer,
			});
			this.#child.stdin.write(data, (e) => {
				if (e) {
					clearTimeout(timer);
					this.#pending.delete(sequence);
					reject(e);
				}
			});
		});
	}
	async spawn(value: unknown): Promise<SpawnResponse> {
		const result = await this.request<SpawnResponse>(FrameKind.SPAWN, value);
		this.#applicationPid = result.pid;
		this.#applicationPgid = result.processGroupId;
		return result;
	}
	async write(data: Uint8Array, signal?: AbortSignal): Promise<AckResponse> {
		signal?.throwIfAborted();
		const sequence = this.#sequence;
		const response = this.request<AckResponse>(FrameKind.WRITE, data, true);
		const abort = (): void => {
			void this.request(FrameKind.CANCEL_WRITE, { sequence }).catch(() => undefined);
		};
		signal?.addEventListener('abort', abort, { once: true });
		if (signal?.aborted) abort();
		try {
			return await response;
		} finally {
			signal?.removeEventListener('abort', abort);
		}
	}
	resize(value: unknown): Promise<AckResponse> {
		return this.request<AckResponse>(FrameKind.RESIZE, value);
	}
	signal(value: unknown): Promise<AckResponse> {
		return this.request<AckResponse>(FrameKind.SIGNAL, value);
	}
	async close(timeout?: number): Promise<void> {
		if (this.#closed) return;
		try {
			await this.request(FrameKind.CLOSE, undefined, false, timeout);
		} finally {
			this.#closed = true;
			this.#rejectPending(new SidecarExitedError('PTY host is closed'));
			this.#child.stdin.end();
			const timer = setTimeout(() => this.#child.kill('SIGKILL'), timeout ?? this.commandTimeoutMs);
			try {
				await this.#exited;
			} finally {
				clearTimeout(timer);
			}
		}
	}
	forceKill(): void {
		this.#fail(new SidecarExitedError('PTY host stopped during cleanup'));
	}
}
