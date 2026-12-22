import { isDeepStrictEqual } from 'node:util';
import { describeScreen } from '../diagnostics.ts';
import { call, type Operation, type Scope } from 'effection';
// oxlint-disable-next-line no-restricted-imports -- path module needed for path resolution
import { resolve } from 'node:path';
import {
	CoordinateRangeError,
	ExtensionLifecycleError,
	DenoPermissionError,
	GhostwrightError,
	HistoryEvictedError,
	InvalidOptionsError,
	LaunchError,
	ProcessExitedError,
	WriteInterruptedError,
	ReservedEnvironmentError,
	SessionClosedError,
	UnsupportedModifierError,
	TerminalAssertionError,
} from '../errors.ts';
import {
	assertSupportedRuntime,
	normalizeViewport,
	profileEnvironment,
	resolveAssets,
} from '../profile.ts';
import { openPty } from '../pty/local.ts';
import { FrameKind } from '../pty/protocol.ts';
import { initialScreen, screenRevision } from './revision.ts';
import { InProcessConnection } from './in-process.ts';
import { SidecarClient } from '../pty/client.ts';
import { InputStream } from '../tracing/io.ts';
import { DisplayHistory } from '../tracing/display-history.ts';
import { ArtifactStore } from '../tracing/artifacts.ts';
import { SessionTrace } from '../tracing/trace.ts';
import { isPointerInteraction } from './pointer.ts';
import { parseKey } from '../keys.ts';
import { DEFAULT_ASSERTION_TIMEOUT_MS } from '../types.ts';
import type {
	ActionReceipt,
	AsyncKeyboard,
	BackendScreen,
	CellChange,
	EmulatorOptions,
	KeyName,
	KeyPress,
	KittyImageSnapshot,
	HoverOptions,
	MouseOptions,
	Point,
	ProcessStatus,
	Rect,
	RevisionCollection,
	RevisionCollectionOptions,
	RevisionRangeQuery,
	ScreenReader,
	ScreenRevision,
	ScreenSnapshot,
	TerminalLaunchOptions,
	TerminalOptions,
	TerminalInteraction,
	TraceableInputOptions,
	Viewport,
} from '../types.ts';
import type { PointMouse } from '../mouse.ts';
import { createHistoryReader } from './history.ts';
import { ExtensionLifecycle } from './lifecycle.ts';
import { TerminalOutput } from './output.ts';
import type { Observations } from '../observations.ts';
import type { TerminalBackend, TerminalEffect } from '../backend.ts';
import { openBackend, type BackendScope } from './backend-scope.ts';
interface WriteOptions extends TraceableInputOptions {
	/** Pointer gestures already own a command-queue slot. */
	submit?: <T>(operation: () => Promise<T>) => Promise<T>;
	signal?: AbortSignal;
	interaction?: TerminalInteraction;
	press?: KeyPress;
	focus?: 'in' | 'out';
	button?: MouseOptions['button'];
}

type ControlCommand =
	| { kind: FrameKind.RESIZE; value: Required<Viewport> }
	| { kind: FrameKind.SIGNAL; value: { signal: string; target: 'child' | 'process-group' } };

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

/** Own the emulator, transport, observations and cleanup for one terminal. */
export class TerminalSession {
	readonly artifacts?: ArtifactStore;
	#host?: SidecarClient | InProcessConnection;
	observations!: Observations;
	#engine!: TerminalBackend;
	#backendScope!: BackendScope;
	readonly #started = performance.now();
	#snapshot!: ScreenSnapshot;
	#status: ProcessStatus = { state: 'starting', ptyEof: false };
	#closed = false;
	#closePromise?: Promise<void>;
	#action = 0;
	#revision = 0;
	#history: ScreenRevision[] = [];
	#historyDecodedBytes = 0;
	#historySizes: number[] = [];
	// This is a session-owned generation because the Ghostty ABI does not expose one.
	#terminalHistoryGeneration = 0;
	#raw: Uint8Array[] = [];
	#rawBytes = 0;
	display!: DisplayHistory;
	readonly inputs = new InputStream();
	#listeners = new Set<() => void>();
	#outputPump: Promise<void> = Promise.resolve();
	#commands: Promise<unknown> = Promise.resolve();
	#queuedCommands = 0;
	#mouseDown = false;
	#trace!: SessionTrace;
	#viewport;
	#fatalError?: Error;
	#outputStream!: TerminalOutput;
	#extensions!: ExtensionLifecycle;
	#sourceFrameSequence = 0;
	#exitResolve!: (s: ProcessStatus) => void;
	#exitPromise: Promise<ProcessStatus>;
	private constructor(readonly options: Partial<TerminalLaunchOptions>) {
		if (options.artifacts) this.artifacts = new ArtifactStore(options.artifacts, options.name);
		for (const [label, value] of [
			['commandTimeoutMs', options.commandTimeoutMs],
			['assertionTimeoutMs', options.assertionTimeoutMs],
			['hangupGraceMs', options.cleanup?.hangupGraceMs],
			['terminateGraceMs', options.cleanup?.terminateGraceMs],
			['postExitDrainMs', options.cleanup?.postExitDrainMs],
			['maxRevisions', options.history?.maxRevisions],
			['maxRawBytes', options.history?.maxRawBytes],
			['maxDecodedBytes', options.history?.maxDecodedBytes],
			['graphics.storageLimitBytes', options.graphics?.storageLimitBytes],
		] as const)
			if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
				throw new CoordinateRangeError(`${label} must be a nonnegative safe integer`);
		this.#viewport = normalizeViewport(options.viewport);
		this.#exitPromise = new Promise((r) => (this.#exitResolve = r));
	}
	async #initialize<T extends SidecarClient | InProcessConnection | undefined>(
		connect: () => Promise<T> | T,
		parent?: Scope,
	): Promise<T> {
		const { options } = this;
		this.#backendScope = await openBackend(
			{
				viewport: this.#viewport,
				graphicsStorageLimitBytes: options.graphics?.storageLimitBytes,
			},
			{ create: options.backend, parent },
		);
		this.#engine = this.#backendScope.backend;
		this.display = new DisplayHistory({
			viewport: this.#viewport,
			backend: this.#engine.identity,
			extensions: options.extensions ?? [],
		});
		this.history = createHistoryReader(this.#engine, {
			drain: () => this.#outputPump,
			generation: () => this.#terminalHistoryGeneration,
		});
		const trace = options.trace;
		this.#trace = new SessionTrace({
			options,
			backend: this.#engine.identity,
			// Opting into display artifacts alone must not also save raw PTY input.
			policy:
				typeof trace === 'string'
					? trace
					: (trace?.policy ?? (options.artifacts && !trace ? 'off' : 'retain-on-failure')),
			directory:
				typeof trace === 'object' && trace.directory !== undefined
					? trace.directory
					: '.ghostwright',
		});
		this.#extensions = new ExtensionLifecycle(() => this.#snapshot);
		try {
			this.#snapshot = initialScreen(this.#engine.snapshot());
			this.#outputStream = new TerminalOutput(
				options.extensions ?? [],
				() => this.#snapshot,
				(bytes) => {
					this.display.eventCount++;
					this.#extensions.output(bytes);
					const update = this.#engine.write(bytes);
					this.#terminalHistoryGeneration++;
					this.#publish(update.snapshot, 'pty-output');
					this.#effects(update.effects);
					return this.#snapshot;
				},
				(error) => this.#trace.add('extension-diagnostic', { message: error.message }),
			);
		} catch (error) {
			await this.#backendScope[Symbol.asyncDispose]();
			throw error;
		}
		this.observations = this.#outputStream.observations;
		this.observations.subscribe((observation) => {
			this.#trace.add('observation', {
				observation: observation.sequence,
				kind: observation.kind,
				screenSequence: observation.screen.sequence,
			});
			this.#notify();
		});
		this.#trace.add('kitty-capability', {
			supported: this.#snapshot.graphics.supported,
			storageLimitBytes: this.#snapshot.graphics.storageLimitBytes,
			profile: this.#snapshot.graphics.supported ? 'direct-raw-only' : 'disabled',
		});
		try {
			await this.#extensions.install(options.extensions ?? [], this.#engine.identity);
			const connection = await connect();
			this.#host = connection;
			return connection;
		} catch (error) {
			try {
				await this.#release();
			} catch (cleanupError) {
				throw new ExtensionLifecycleError('Terminal launch and extension cleanup failed', [
					error,
					cleanupError,
				]);
			}
			throw error;
		}
	}

	static async emulate(options: EmulatorOptions): Promise<TerminalSession> {
		assertSupportedRuntime();
		const session = new TerminalSession({ ...options, trace: 'off' });
		await session.#initialize(() => undefined);
		session.#status = { state: 'running', ptyEof: false };
		return session;
	}

	feed(data: string | Uint8Array): void {
		this.#ensure('write output');
		this.#output(
			typeof data === 'string' ? Buffer.from(data) : data,
			this.#sourceFrameSequence + 1,
		);
	}

	*flushOutput(): Operation<void> {
		if (this.#host instanceof InProcessConnection) {
			const pending = this.#host.flush();
			if (pending) yield* call(() => pending);
		}
	}

	static async connect(
		options: TerminalOptions,
	): Promise<{ session: TerminalSession; connection: InProcessConnection }> {
		assertSupportedRuntime();
		const { pty, transport, ...config } = options;
		if (pty && transport !== undefined)
			throw new InvalidOptionsError('Choose either transport or an open PTY');
		if (
			transport !== undefined &&
			(typeof transport !== 'object' ||
				(transport?.name !== 'streams' && transport?.name !== 'pty'))
		)
			throw new InvalidOptionsError('Expected a streams() or pty() transport');
		if (
			pty &&
			config.viewport &&
			!isDeepStrictEqual(pty.viewport, normalizeViewport(config.viewport))
		)
			throw new InvalidOptionsError('Terminal viewport must match the open PTY');
		const session = new TerminalSession({
			...config,
			viewport: pty?.viewport ?? config.viewport,
			trace: 'off',
		});
		let sequence = 0;
		const connection = await session.#initialize(async () => {
			const owned =
				!pty && transport?.name !== 'streams' ? await openPty(session.#viewport) : undefined;
			try {
				return new InProcessConnection({
					viewport: session.#viewport,
					receive: (bytes) => session.#output(bytes, ++sequence),
					pty: owned ?? pty,
					close: () => session.close(),
				});
			} catch (error) {
				await owned?.close();
				throw error;
			}
		});
		session.#status = { state: 'running', ptyEof: false };
		return { session, connection };
	}

	static async launch(options: TerminalLaunchOptions, parent?: Scope): Promise<TerminalSession> {
		assertSupportedRuntime();
		if (!options.command || options.command.includes('\0'))
			throw new GhostwrightError({
				code: 'GW_INVALID_ARGUMENT',
				message: 'command must be a nonempty NUL-free string',
			});
		for (const [label, value] of [
			...(options.args ?? []).map((arg, index) => [`argument ${index}`, arg] as const),
			...Object.entries(options.env ?? {}).flatMap(([key, envValue]) => [
				[`environment key ${key}`, key] as const,
				[`environment value ${key}`, envValue] as const,
			]),
			...(options.cwd ? [['cwd', options.cwd] as const] : []),
		])
			if (value.includes('\0'))
				throw new GhostwrightError({
					code: 'GW_INVALID_ARGUMENT',
					message: `${label} must not contain NUL`,
				});
		const self = new TerminalSession(options),
			assets = await resolveAssets(options),
			cwd = resolve(options.cwd ?? process.cwd());
		let env: Record<string, string>;
		try {
			env = profileEnvironment(options.env, assets.terminfo);
		} catch (cause) {
			if ('Deno' in globalThis && !(cause instanceof ReservedEnvironmentError))
				throw new DenoPermissionError(
					`Deno cannot inherit the launch environment. Add --allow-env together with --allow-read=${assets.root} --allow-run=${assets.host}`,
					{ cause },
				);
			throw cause;
		}
		const host = await self.#initialize(
			() => SidecarClient.start(assets.host, options.commandTimeoutMs ?? 5000),
			parent,
		);
		host.on('output', (b, seq) => {
			self.#outputPump = self.#outputPump
				.then(() => self.#output(b, seq))
				.catch((error) => {
					self.#fatalError = error;
					self.#status = { ...self.#status, state: 'failed' };
					self.#trace.add('output-pump-error', {
						message: error instanceof Error ? error.message : String(error),
					});
					self.#notify();
					self.#exitResolve(self.#status);
				});
		});
		host.on('exit', (x) => {
			self.#status = { ...self.#status, state: 'exited', ...x };
			self.#trace.add('process-exit', x);
			self.#notify();
			if (self.#status.ptyEof) self.#exitResolve(self.#status);
		});
		host.on('eof', () => {
			void self.#outputPump.then(() => {
				self.#status = { ...self.#status, ptyEof: true };
				self.#trace.add('pty-eof');
				self.#notify();
				if (self.#status.state === 'exited') self.#exitResolve(self.#status);
			});
		});
		host.on('fatal', (e) => {
			self.#fatalError = e;
			self.#status = { ...self.#status, state: 'failed' };
			self.#trace.add('sidecar-error', { message: e.message });
			self.#notify();
			self.#exitResolve(self.#status);
		});
		let spawned: { pid?: number; processGroupId?: number };
		try {
			spawned = await host.spawn({
				command: options.command,
				args: options.args ?? [],
				cwd,
				env,
				viewport: self.#viewport,
				cleanup: {
					hangupGraceMs: options.cleanup?.hangupGraceMs ?? 500,
					terminateGraceMs: options.cleanup?.terminateGraceMs ?? 500,
					postExitDrainMs: options.cleanup?.postExitDrainMs ?? 1_000,
				},
			});
		} catch (cause) {
			host.forceKill();
			await self.#outputPump;
			self.#closed = true;
			const failure = new LaunchError(
				`Unable to launch ${JSON.stringify(options.command)} in ${JSON.stringify(cwd)}`,
				{ cause },
			);
			try {
				await self.#release();
			} catch (error) {
				throw new ExtensionLifecycleError('Terminal launch and extension cleanup failed', [
					failure,
					error,
				]);
			}
			throw failure;
		}
		if (self.#fatalError) {
			host.forceKill();
			await self.#outputPump;
			self.#closed = true;
			const failure = new LaunchError(
				`Unable to launch ${JSON.stringify(options.command)} in ${JSON.stringify(cwd)}: ${self.#fatalError.message}`,
				{ cause: self.#fatalError },
			);
			try {
				await self.#release();
			} catch (error) {
				throw new ExtensionLifecycleError('Terminal launch and extension cleanup failed', [
					failure,
					error,
				]);
			}
			throw failure;
		}
		// A short-lived child can exit or reach EOF before spawn's promise resumes.
		// Preserve those observations while adding the acknowledged identity.
		self.#status = {
			...self.#status,
			state: self.#status.state === 'starting' ? 'running' : self.#status.state,
			pid: spawned.pid,
			processGroupId: spawned.processGroupId,
		};
		self.#trace.add('spawned', { pid: spawned.pid, processGroupId: spawned.processGroupId });
		return self;
	}
	get trace(): SessionTrace {
		return this.#trace;
	}
	hasExtension(id: string): boolean {
		return (this.options.extensions ?? []).some((extension) => extension.id === id);
	}
	now(): number {
		return performance.now() - this.#started;
	}
	#notify(): void {
		for (const f of this.#listeners) f();
	}
	subscribe(f: () => void) {
		this.#listeners.add(f);
		return () => this.#listeners.delete(f);
	}
	#output(bytes: Uint8Array, sourceFrameSequence: number): void {
		if (this.#closed) return;
		this.#trace.output(bytes, sourceFrameSequence);
		const raw = new Uint8Array(bytes);
		this.#raw.push(raw);
		this.#rawBytes += raw.length;
		this.display.append({ kind: 'output', bytes: raw });
		const max = this.options.history?.maxRawBytes ?? 4 * 1024 * 1024;
		while (this.#rawBytes > max) {
			this.#rawBytes -= this.#raw.shift()!.length;
			this.display.evict();
		}
		this.#sourceFrameSequence = sourceFrameSequence;
		this.#outputStream.push(bytes);
	}
	#effects(effects: readonly TerminalEffect[]): void {
		for (const effect of effects) {
			this.#trace.add('terminal-effect', {
				effect: effect.type,
				...(effect.type === 'write-pty' ? { bytes: effect.data.length } : {}),
			});
			const host = this.#host;
			if (effect.type === 'write-pty' && host) {
				this.#trace.input(effect.data, 0, false);
				// Parsing output must not wait for a child that has stopped reading replies.
				void this.#command(() => {
					this.inputs.dispatch({ reply: effect.data });
					return host.write(effect.data);
				}).catch((error) => {
					if (this.#closePromise) return;
					this.#fatalError = error;
					this.#status = { ...this.#status, state: 'failed' };
					this.#notify();
					void this.close().catch(() => undefined);
				});
			}
		}
	}
	#command<T>(operation: () => Promise<T>): Promise<T> {
		if (this.#queuedCommands >= 1024)
			return Promise.reject(
				new GhostwrightError({
					code: 'GW_BACKPRESSURE',
					message: 'Terminal command queue limit exceeded',
				}),
			);
		this.#queuedCommands++;
		const result = this.#commands
			.then(() => {
				// CLOSE overtakes the queue; never send another command behind it.
				this.#ensure('perform queued action');
				return operation();
			})
			.finally(() => {
				this.#queuedCommands--;
			});
		this.#commands = result.catch(() => undefined);
		return result;
	}
	#publish(decoded: BackendScreen, cause: ScreenRevision['cause']): void {
		const rev = screenRevision(this.#snapshot, {
			decoded,
			sequence: this.#revision + 1,
			timestamp: this.now(),
			cause,
			sourceFrameSequence: this.#sourceFrameSequence,
		});
		if (!rev) return;
		this.#revision = rev.sequence;
		this.#snapshot = rev.snapshot;
		this.#extensions.frame(this.#snapshot);
		this.#history.push(rev);
		const decodedSize = rev.changedRows.reduce(
			(total, row) => total + JSON.stringify(this.#snapshot.lines[row]).length * 2,
			512,
		);
		this.#historySizes.push(decodedSize);
		this.#historyDecodedBytes += decodedSize;
		const max = this.options.history?.maxRevisions ?? 1000,
			maxDecoded = this.options.history?.maxDecodedBytes ?? 64 * 1024 * 1024;
		while (this.#history.length > max || this.#historyDecodedBytes > maxDecoded) {
			this.#history.shift();
			this.#historyDecodedBytes -= this.#historySizes.shift() ?? 0;
		}
		this.#trace.add('revision', {
			revision: this.#revision,
			cause,
			changedRows: rev.changedRows,
			visualChange: rev.visualChange,
			graphics: {
				generation: this.#snapshot.graphics.generation,
				placements: this.#snapshot.graphics.placements.map((placement) => ({
					imageId: placement.imageId,
					placementId: placement.placementId,
					imageGeneration: placement.imageGeneration,
					sha256: placement.image?.sha256,
					visible: placement.viewport.visible,
					z: placement.z,
				})),
			},
		});
		this.#notify();
	}
	#ensure(op: string): void {
		if (this.#closed || this.#closePromise)
			throw new SessionClosedError(`Cannot ${op}: terminal session is closed`);
	}
	async #send(command: ControlCommand, signal?: AbortSignal): Promise<ActionReceipt> {
		signal?.throwIfAborted();
		this.#ensure('perform action');
		const before = this.#revision,
			sequence = ++this.#action;
		const ack = await this.#command(() => {
			signal?.throwIfAborted();
			if (command.kind === FrameKind.RESIZE) {
				this.inputs.dispatch({ sequence, viewport: command.value });
				this.display.append({ kind: 'resize', viewport: command.value });
				this.#extensions.action({ kind: 'resize', ...command.value });
				// Resize our terminal before notifying the child. Its repaint can
				// arrive before the PTY acknowledgement reaches the caller.
				this.#viewport = command.value;
				this.#trace.add('resize', { viewport: command.value });
				const update = this.#engine.resize(command.value);
				this.#terminalHistoryGeneration++;
				this.#publish(update.snapshot, 'resize');
				this.#effects(update.effects);
				this.observations.screen(this.#snapshot);
				return this.#host?.resize(command.value) ?? Promise.resolve({ bytesWritten: 0 });
			}
			if (!(this.#host instanceof SidecarClient)) throw new SessionClosedError('No child process');
			return this.#host.signal(command.value);
		});
		const receipt: Readonly<ActionReceipt> = Object.freeze({
			actionSequence: sequence,
			screenSequenceBefore: before,
			acknowledgedAt: this.now(),
			bytesWritten: ack.bytesWritten ?? 0,
		});
		this.#trace.add('action', {
			actionSequence: sequence,
			kind: command.kind,
			bytesWritten: ack.bytesWritten ?? 0,
		});
		return receipt;
	}
	#describeInput(data: Uint8Array, { trace, interaction }: WriteOptions): TerminalInteraction {
		if (trace === 'redact') return { kind: 'write', bytes: data.length, redacted: true };
		if (
			interaction &&
			(isPointerInteraction(interaction) || this.#host instanceof InProcessConnection)
		)
			return interaction;
		return {
			kind: 'write',
			bytes: data.length,
			redacted: false,
			base64: Buffer.from(data).toString('base64'),
		};
	}
	#dispatch(interaction: TerminalInteraction): void {
		if (isPointerInteraction(interaction)) {
			this.display.append(interaction);
			this.#trace.add(interaction.kind, { pointer: interaction });
		}
		this.#extensions.action(interaction);
	}
	async #write(data: Uint8Array, options: WriteOptions): Promise<ActionReceipt> {
		const { signal, interaction, submit = (operation) => this.#command(operation) } = options;
		signal?.throwIfAborted();
		this.#ensure('write input');
		const before = this.#revision,
			sequence = ++this.#action;
		let total = 0;
		this.#trace.input(data, sequence, options.trace === 'redact');
		const dispatch = (chunk: Uint8Array, offset: number): void => {
			this.inputs.dispatch({
				sequence,
				offset,
				data: chunk,
				interaction,
				press: options.press,
				focus: options.focus,
				button: options.button,
				redacted: options.trace === 'redact',
			});
		};
		// A gesture or focus change may have no wire representation in the active mode.
		if (!data.length) {
			await submit(async () => {
				signal?.throwIfAborted();
				dispatch(data, 0);
				if (interaction && isPointerInteraction(interaction)) this.#dispatch(interaction);
			});
		}
		for (let offset = 0; offset < data.length; offset += 65_536) {
			const chunk = data.slice(offset, offset + 65_536);
			try {
				const ack = await submit(() => {
					if (signal?.aborted)
						throw new WriteInterruptedError(0, 'Input cancelled before the next chunk', {
							cause: signal.reason,
						});
					dispatch(chunk, offset);
					if (offset === 0) this.#dispatch(this.#describeInput(data, options));
					if (!this.#host) throw new SessionClosedError('No application connected');
					return this.#host.write(chunk, signal);
				});
				total += ack.bytesWritten ?? 0;
			} catch (cause) {
				if (cause instanceof WriteInterruptedError)
					throw new WriteInterruptedError(total + cause.bytesWritten, cause.message, { cause });
				throw cause; // Transport failure cannot prove the current chunk's delivery.
			}
		}
		const receipt = Object.freeze({
			actionSequence: sequence,
			screenSequenceBefore: before,
			acknowledgedAt: this.now(),
			bytesWritten: total,
		});
		this.#trace.add('action', {
			actionSequence: sequence,
			kind: FrameKind.WRITE,
			bytesWritten: total,
		});
		return receipt;
	}
	keyboardFor(signal?: AbortSignal): AsyncKeyboard {
		return {
			press: async (key: KeyName | KeyPress) => {
				signal?.throwIfAborted();
				const press = { ...parseKey(key) };
				return this.#write(this.#engine.encodeKey(press), {
					press,
					signal,
					interaction: { kind: 'press', key },
				});
			},
			type: async (text, options) =>
				this.#write(concatBytes(Array.from(text, (key) => this.#engine.encodeKey(key))), {
					signal,
					trace: options?.trace,
					interaction: { kind: 'type', text },
				}),
			paste: async (text, options) =>
				this.#write(this.#engine.encodePaste(text), {
					signal,
					trace: options?.trace,
					interaction: { kind: 'paste', text },
				}),
			focus: async (state) =>
				this.#write(this.#engine.encodeFocus(state), { signal, focus: state }),
			write: async (data) => this.#write(data, { signal }),
		};
	}
	#point(p: Point): void {
		if (
			!Number.isInteger(p.column) ||
			!Number.isInteger(p.row) ||
			p.column < 0 ||
			p.row < 0 ||
			p.column >= this.#viewport.columns ||
			p.row >= this.#viewport.rows
		)
			throw new CoordinateRangeError(
				`Coordinate (${p.column},${p.row}) is outside ${this.#viewport.columns}x${this.#viewport.rows}`,
			);
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- internal method
	async #mouse(
		action: 'move' | 'down' | 'up',
		p: Point,
		o: MouseOptions & HoverOptions = {},
		signal?: AbortSignal,
	): Promise<ActionReceipt> {
		signal?.throwIfAborted();
		this.#ensure('perform mouse action');
		if (o.super && (action !== 'move' || this.#snapshot.modes.mouseTracking !== 'none'))
			throw new UnsupportedModifierError(
				`Terminal mouse reports cannot encode Super/Command (mouse tracking: ${this.#snapshot.modes.mouseTracking})`,
			);
		this.#point(p);
		const bytes = o.super
			? new Uint8Array()
			: this.#engine.encodeMouse(action, p, o, action === 'down' || this.#mouseDown);
		const receipt = await this.#write(bytes, {
			signal,
			submit: (operation) => operation(),
			button: action === 'move' ? undefined : (o.button ?? 'left'),
			interaction: Object.freeze({
				kind: action,
				column: p.column,
				row: p.row,
				...(o.control && { control: true }),
				...(o.shift && { shift: true }),
				...(o.alt && { alt: true }),
				...(o.super && { super: true }),
			}),
		});
		if (action === 'down') this.#mouseDown = true;
		if (action === 'up') this.#mouseDown = false;
		return receipt;
	}
	mouseFor(signal?: AbortSignal): PointMouse {
		const clickOrDrag = async (
			{ start, end }: { start: Point; end?: Point },
			options?: MouseOptions,
		): Promise<ActionReceipt> => {
			this.#point(start);
			if (end) this.#point(end);
			await this.#mouse('down', start, options, signal);
			try {
				if (end) await this.#mouse('move', end, options, signal);
			} catch (error) {
				// Attempt release while this scope can still send input. Preserve the move failure.
				await this.#mouse('up', start, options, signal).catch(() => undefined);
				this.#mouseDown = false;
				throw error;
			}
			try {
				return await this.#mouse('up', end ?? start, options, signal);
			} finally {
				this.#mouseDown = false;
			}
		};
		return {
			move: (p, o) => this.#command(() => this.#mouse('move', p, o, signal)),
			down: (p, o) => this.#command(() => this.#mouse('down', p, o, signal)),
			up: (p, o) => this.#command(() => this.#mouse('up', p, o, signal)),
			click: (p, o) => this.#command(() => clickOrDrag({ start: p }, o)),
			doubleClick: (p, o) =>
				this.#command(async () => {
					await clickOrDrag({ start: p }, o);
					return clickOrDrag({ start: p }, o);
				}),
			drag: (start, end, options) => this.#command(() => clickOrDrag({ start, end }, options)),
			wheel: (point, { deltaRows = 0, deltaColumns = 0 }) =>
				this.#command(async () => {
					signal?.throwIfAborted();
					this.#ensure('scroll');
					this.#point(point);
					if (
						!Number.isSafeInteger(deltaRows) ||
						!Number.isSafeInteger(deltaColumns) ||
						(!deltaRows && !deltaColumns)
					)
						throw new CoordinateRangeError(
							'Wheel deltas must be safe integers with at least one nonzero axis',
						);
					const parts: Uint8Array[] = [];
					for (let index = 0; index < Math.abs(deltaRows); index++)
						parts.push(
							this.#engine.encodeMouse('down', point, { button: deltaRows < 0 ? 4 : 5 }, false),
						);
					for (let index = 0; index < Math.abs(deltaColumns); index++)
						parts.push(
							this.#engine.encodeMouse('down', point, { button: deltaColumns < 0 ? 6 : 7 }, false),
						);
					const bytes = concatBytes(parts);
					const wheel = Object.freeze({
						kind: 'wheel' as const,
						column: point.column,
						row: point.row,
						deltaRows,
						deltaColumns,
					});
					return this.#write(bytes, {
						signal,
						submit: (operation) => operation(),
						interaction: wheel,
					});
				}),
		};
	}
	process = {
		status: () => ({ ...this.#status }),
		signal: (
			name: string,
			{
				target = 'process-group',
				signal,
			}: {
				target?: 'child' | 'process-group';
				signal?: AbortSignal;
			},
		) => this.#send({ kind: FrameKind.SIGNAL, value: { signal: name, target } }, signal),
		waitForExit: (options?: { timeoutMs?: number; signal?: AbortSignal }) =>
			this.#waitForExit(options),
	};
	history!: ReturnType<typeof createHistoryReader>;
	graphics = {
		inspectImage: async (id: number): Promise<KittyImageSnapshot | undefined> => {
			await this.#outputPump;
			return this.#engine.inspectImage(id);
		},
		copyImageData: async (id: number): Promise<Uint8Array | undefined> => {
			await this.#outputPump;
			return this.#engine.copyImageData(id);
		},
	};
	#rect(r: Rect): void {
		if (!Number.isInteger(r.width) || !Number.isInteger(r.height) || r.width <= 0 || r.height <= 0)
			throw new CoordinateRangeError(
				`Expected positive integer dimensions, received ${r.width}×${r.height}`,
			);
		this.#point(r);
		this.#point({ column: r.column + r.width - 1, row: r.row + r.height - 1 });
	}
	resize(v: Viewport, signal?: AbortSignal): Promise<ActionReceipt> {
		return this.#send({ kind: FrameKind.RESIZE, value: normalizeViewport(v) }, signal);
	}
	close(): Promise<void> {
		return (this.#closePromise ??= this.#close());
	}
	async #close(): Promise<void> {
		if (this.#closed) return;
		const sequence = ++this.#action;
		try {
			const c = this.options.cleanup ?? {},
				timeout = Math.max(
					this.options.commandTimeoutMs ?? 5000,
					(c.hangupGraceMs ?? 500) +
						(c.terminateGraceMs ?? 500) +
						(c.postExitDrainMs ?? 1000) +
						1000,
				);
			// Closing must interrupt blocked writes before waiting for their queue.
			try {
				await this.#host?.close(timeout);
			} finally {
				await this.#outputPump;
				await this.#commands;
			}
			this.#trace.add('action', { actionSequence: sequence, kind: FrameKind.CLOSE });
		} finally {
			this.#closed = true;
			this.#status = { ...this.#status, state: 'closed' };
			this.#trace.add('cleanup');
			this.#notify();
			await this.#release();
		}
	}
	async #release(): Promise<void> {
		const failures: unknown[] = [];
		for (const close of [
			() => this.#backendScope[Symbol.asyncDispose](),
			() => this.#extensions.close(),
		]) {
			try {
				await close();
			} catch (error) {
				failures.push(error);
			}
		}
		if (failures.length === 1 && failures[0] instanceof ExtensionLifecycleError) throw failures[0];
		if (failures.length)
			throw new ExtensionLifecycleError('Terminal resource cleanup failed', failures);
	}

	async #waitForExit({
		timeoutMs,
		signal,
	}: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ProcessStatus> {
		signal?.throwIfAborted();
		const ms = timeoutMs ?? this.options.assertionTimeoutMs ?? DEFAULT_ASSERTION_TIMEOUT_MS;
		return new Promise<ProcessStatus>((resolveExit, reject) => {
			const cleanup = (): void => {
				clearTimeout(timer);
				signal?.removeEventListener('abort', abort);
			};
			const abort = (): void => {
				cleanup();
				reject(signal!.reason);
			};
			const timer = setTimeout(() => {
				cleanup();
				reject(
					new ProcessExitedError(
						`Timed out waiting for process exit\n${describeScreen(this.#snapshot)}`,
					),
				);
			}, ms);
			signal?.addEventListener('abort', abort, { once: true });
			if (signal?.aborted) abort();
			this.#exitPromise.then(
				(value) => {
					cleanup();
					resolveExit(value);
				},
				(cause) => {
					cleanup();
					reject(cause);
				},
			);
		});
	}
	#baselineSequence(value: ActionReceipt | ScreenRevision | number): number {
		if (typeof value === 'number') {
			if (!Number.isSafeInteger(value) || value < 0)
				throw new CoordinateRangeError('revision sequence must be a nonnegative safe integer');
			return value;
		}
		return 'screenSequenceBefore' in value ? value.screenSequenceBefore : value.sequence;
	}
	revisionsSince(sequence: number): ScreenRevision[] {
		const earliest = this.#history[0]?.sequence ?? this.#revision,
			latest = this.#history.at(-1)?.sequence ?? this.#revision;
		if (sequence < earliest - 1)
			throw new HistoryEvictedError(
				`Revision baseline ${sequence} was evicted; retained range is ${earliest} through ${latest}`,
			);
		return this.#history.filter((revision) => revision.sequence > sequence);
	}
	revisionRange(query: RevisionRangeQuery): readonly ScreenRevision[] {
		const since = this.#baselineSequence(query.since),
			until = query.until === undefined ? undefined : this.#baselineSequence(query.until),
			max = this.options.history?.maxRevisions ?? 1000,
			limit = query.limit ?? max;
		if (!Number.isSafeInteger(limit) || limit <= 0)
			throw new CoordinateRangeError('revision limit must be positive');
		if (limit > max)
			throw new CoordinateRangeError(
				`revision limit ${limit} exceeds the configured retained maximum ${max}`,
			);
		if (until !== undefined && until < since)
			throw new CoordinateRangeError(
				'revision until sequence must not precede its exclusive baseline',
			);
		const revisions = this.revisionsSince(since);
		if (until !== undefined) {
			const latest = this.#history.at(-1)?.sequence ?? this.#revision;
			if (until < (this.#history[0]?.sequence ?? this.#revision) || until > latest)
				throw new HistoryEvictedError(
					`Revision endpoint ${until} cannot be proven from retained range ${this.#history[0]?.sequence ?? this.#revision} through ${latest}`,
				);
		}
		return Object.freeze(
			revisions
				.filter((revision) => until === undefined || revision.sequence <= until)
				.slice(0, limit),
		);
	}
	async collectRevisions(
		options: RevisionCollectionOptions,
		signal?: AbortSignal,
	): Promise<RevisionCollection> {
		signal?.throwIfAborted();
		const baseline = this.#baselineSequence(options.since),
			configuredMax = this.options.history?.maxRevisions ?? 1000,
			max = options.maxRevisions ?? configuredMax,
			timeout =
				options.timeoutMs ?? this.options.assertionTimeoutMs ?? DEFAULT_ASSERTION_TIMEOUT_MS,
			startedAt = this.now();
		if (!Number.isSafeInteger(max) || max <= 0 || max > configuredMax)
			throw new CoordinateRangeError(
				`maxRevisions must be positive and no greater than ${configuredMax}`,
			);
		if (!Number.isSafeInteger(timeout) || timeout < 0)
			throw new CoordinateRangeError('timeoutMs must be nonnegative');
		const samples: ScreenRevision[] = [];
		const collect = (): boolean => {
			const since = samples.at(-1)?.sequence ?? baseline;
			for (const revision of this.revisionsSince(since)) {
				samples.push(revision);
				if (options.until(revision.snapshot, revision)) return true;
				if (samples.length === max)
					throw new HistoryEvictedError(
						`Revision collection reached its ${max} sample limit before its predicate matched`,
					);
			}
			if (this.#status.state === 'closed' || this.#status.state === 'failed')
				throw new SessionClosedError('Session closed during revision collection');
			if (this.#status.ptyEof)
				throw new ProcessExitedError('Process exited during revision collection');
			return false;
		};
		if (!collect())
			await new Promise<void>((resolveCollection, reject) => {
				const cleanup = (): void => {
					clearTimeout(timer);
					off();
					signal?.removeEventListener('abort', abort);
				};
				const abort = (): void => {
					cleanup();
					reject(signal!.reason);
				};
				const off = this.subscribe(() => {
					try {
						if (collect()) {
							cleanup();
							resolveCollection();
						}
					} catch (error) {
						cleanup();
						reject(error);
					}
				});
				const timer = setTimeout(() => {
					cleanup();
					reject(
						new TerminalAssertionError(
							`Timed out collecting revisions after ${timeout} ms\n${describeScreen(this.#snapshot)}`,
						),
					);
				}, timeout);
				signal?.addEventListener('abort', abort, { once: true });
				if (signal?.aborted) abort();
			});
		return Object.freeze({
			baselineSequence: baseline,
			startedAt,
			completedAt: this.now(),
			revisions: Object.freeze(samples),
		});
	}
	screen: ScreenReader = {
		current: () => this.#snapshot,
		getCell: (p: Point) => {
			this.#point(p);
			return this.#snapshot.lines[p.row].cells[p.column];
		},
		getCells: (r: Rect) => {
			this.#rect(r);
			return Object.freeze(
				this.#snapshot.lines
					.slice(r.row, r.row + r.height)
					.flatMap((line) => line.cells.slice(r.column, r.column + r.width)),
			);
		},
		getText: (r?: Rect) => {
			if (!r) return this.#snapshot.lines.map((l) => l.text).join('\n');
			this.#rect(r);
			return this.#snapshot.lines
				.slice(r.row, r.row + r.height)
				.map((l) =>
					l.cells
						.slice(r.column, r.column + r.width)
						.map((c) => (c.continuation ? '' : c.style.invisible ? ' ' : c.text || ' '))
						.join(''),
				)
				.join('\n');
		},
		changedCells: (since: ScreenSnapshot | number) => {
			const seq = typeof since === 'number' ? since : since.sequence,
				old =
					typeof since === 'number'
						? this.#history.find((r) => r.sequence === seq)?.snapshot
						: since;
			if (!old) throw new HistoryEvictedError(`Snapshot ${seq} is no longer retained`);
			const out: CellChange[] = [];
			for (let r = 0; r < this.#snapshot.lines.length; r++)
				for (let c = 0; c < this.#snapshot.lines[r].cells.length; c++) {
					const a = old.lines[r]?.cells[c],
						b = this.#snapshot.lines[r].cells[c];
					if (a && !isDeepStrictEqual(a, b))
						out.push({ point: { column: c, row: r }, before: a, after: b });
				}
			return out;
		},
		revisions: (query) => this.revisionRange(query),
		getKittyImage: (id: number): KittyImageSnapshot | undefined => this.#engine.cachedImage(id),
		rawOutput: () => concatBytes(this.#raw),
		clipboard: () => this.#engine.clipboard(),
	};
}
