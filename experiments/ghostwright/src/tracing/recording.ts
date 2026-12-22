import type { IOEvent } from './io.ts';
import type { TerminalSession } from '../terminal/session.ts';
import type { Operation } from 'effection';
import { AssetIntegrityError, GhostwrightError, InvalidOptionsError } from '../errors.ts';
import { normalizeViewport, validateViewport } from '../profile.ts';
import { openBackend } from '../terminal/backend-scope.ts';
import { isPointerInteraction } from '../terminal/pointer.ts';
import { initialScreen, screenRevision } from '../terminal/revision.ts';
import type { BackendIdentity, CreateBackend } from '../backend.ts';
import type {
	ScreenReader,
	ScreenSnapshot,
	TerminalExtensionDefinition,
	PointerInteraction,
	ResolvedViewport,
} from '../types.ts';

type Size = Readonly<ResolvedViewport>;
type Change =
	| { kind: 'output'; base64: string }
	| { kind: 'resize'; viewport: Size }
	| PointerInteraction;

/** Elapsed milliseconds from capture start. Array order breaks timestamp ties. */
export type RecordingEvent = Readonly<Change & { timestamp: number }>;

/** The display after eventCount events, at an application-supplied time in milliseconds. */
export interface FrameMark {
	readonly eventCount: number;
	readonly timestamp: number;
}

/** A portable display history. It contains terminal output, never a copy of typed input. */
export interface Recording {
	readonly version: 1;
	/** Producer identity, when available. Display recordings can travel between renderers. */
	readonly backend?: BackendIdentity;
	readonly viewport: Size;
	readonly events: readonly RecordingEvent[];
	/** Optional draw boundaries. Several draws may share an event or a timestamp. */
	readonly frames?: readonly FrameMark[];
}

export interface Recorder extends TerminalExtensionDefinition {
	/** Mark a completed draw, including one that produced no output. */
	markFrame(timestamp: number): void;
	/** Freeze the history so far. Valid during the session and after disposal. */
	snapshot(): Recording;
}

const maxBytes = 4 * 1024 * 1024;
export const maxEvents = 10_000;

/** Shared by live capture and projection from a diagnostic trace. */
export class RecordingLog {
	readonly #viewport: Size;
	readonly #backend?: BackendIdentity;
	readonly #events: RecordingEvent[] = [];
	readonly #frames: FrameMark[] = [];
	#bytes = 0;
	#overflow = false;
	readonly startedAt = performance.now();
	get eventCount(): number {
		return this.#events.length;
	}
	constructor(viewport: ResolvedViewport, backend?: BackendIdentity) {
		if (backend !== undefined) {
			if (
				typeof backend?.name !== 'string' ||
				!backend.name ||
				typeof backend.version !== 'string' ||
				!backend.version
			)
				throw new AssetIntegrityError('Invalid recording backend identity');
			this.#backend = Object.freeze({ name: backend.name, version: backend.version });
		}
		this.#viewport = Object.freeze(validateViewport(viewport));
	}
	#append(change: Change, timestamp: number): void {
		if (this.#events.length >= maxEvents) this.#overflow = true;
		if (!this.#overflow) this.#events.push(Object.freeze({ ...change, timestamp }));
	}
	output(bytes: Uint8Array, timestamp: number): void {
		this.#bytes += bytes.length;
		if (this.#bytes > maxBytes) this.#overflow = true;
		if (!this.#overflow)
			this.#append({ kind: 'output', base64: Buffer.from(bytes).toString('base64') }, timestamp);
	}
	resize(viewport: ResolvedViewport, timestamp: number): void {
		this.#append(
			{ kind: 'resize', viewport: Object.freeze(validateViewport(viewport)) },
			timestamp,
		);
	}
	pointer(pointer: PointerInteraction, timestamp: number): void {
		const { column, row, control, alt, shift, super: meta } = pointer;
		this.#append(
			{
				...(pointer.kind === 'wheel'
					? { kind: pointer.kind, deltaRows: pointer.deltaRows, deltaColumns: pointer.deltaColumns }
					: { kind: pointer.kind }),
				column,
				row,
				...(control && { control: true }),
				...(alt && { alt: true }),
				...(shift && { shift: true }),
				...(meta && { super: true }),
			},
			timestamp,
		);
	}
	markFrame(timestamp: number, eventCount = this.#events.length): void {
		const previous = this.#frames.at(-1);
		if (
			!Number.isFinite(timestamp) ||
			timestamp < (previous?.timestamp ?? 0) ||
			!Number.isSafeInteger(eventCount) ||
			eventCount < (previous?.eventCount ?? 0) ||
			eventCount > this.#events.length
		)
			throw new InvalidOptionsError('Invalid recording frame time or event count');
		if (this.#frames.length >= maxEvents) this.#overflow = true;
		if (!this.#overflow) this.#frames.push(Object.freeze({ eventCount, timestamp }));
	}
	snapshot(): Recording {
		if (this.#overflow)
			throw new GhostwrightError({
				code: 'GW_RECORDING_LIMIT',
				message:
					'Recording exceeds 4 MiB, 10,000 events or 10,000 frames. Replay would be incomplete.',
			});
		return Object.freeze({
			version: 1,
			...(this.#backend && { backend: this.#backend }),
			viewport: this.#viewport,
			events: Object.freeze(this.#events.slice()),
			...(this.#frames.length && { frames: Object.freeze(this.#frames.slice()) }),
		});
	}
}

const liveRecordings = new WeakMap<ScreenSnapshot, RecordingLog>();

/** Freeze the display history of a live screen with an attached recorder. */
export function recordingFor(screen: ScreenReader): Recording {
	return liveLog(screen).snapshot();
}

function liveLog(screen: ScreenReader): RecordingLog {
	const log = liveRecordings.get(screen.current());
	if (!log)
		throw new InvalidOptionsError(
			'Pass a live screen with createRecorder() in its terminal extensions',
		);
	return log;
}

/** Produce one PNG per presentation frame, using only portable display data. */
export type RecordingRenderer = (recording: Recording) => Promise<{
	readonly images: readonly Uint8Array[];
	/** Source pixels per CSS pixel. Defaults to 1. */
	readonly pixelRatio?: number;
}>;

export interface CaptureEvidence {
	/** Used only when exporting a viewer. Never serialized into the recording. */
	readonly renderer?: RecordingRenderer;
	readonly recording: Recording;
	readonly io: readonly IOEvent[];
}

const failedClips = new WeakMap<object, { evidence: CaptureEvidence; start: number }>();

/** Recover scoped display and I/O evidence without modifying the thrown error. */
export function failedCapture(error: unknown): CaptureEvidence | undefined {
	return error instanceof Object ? failedClips.get(error)?.evidence : undefined;
}

/** Recover the innermost failed clip without changing or serializing the thrown error. */
export function failedRecording(error: unknown): Recording | undefined {
	return failedCapture(error)?.recording;
}

interface Clip {
	frame<T>(timestamp: number, draw: () => Operation<T>): Operation<T>;
	finish(): CaptureEvidence;
	fail(error: unknown): void;
}

/** Keep earlier events for replay, but present just this scope's draws. */
export function beginClip(
	session: TerminalSession,
	{ signal, input = 'metadata' }: { signal: AbortSignal; input?: 'metadata' | 'bytes' },
): Clip {
	if (input !== 'metadata' && input !== 'bytes')
		throw new InvalidOptionsError('input must be metadata or bytes');
	const attached = liveRecordings.get(session.screen.current());
	if (!attached) session.display.check();
	const log = attached ?? session.display;
	const start = log.eventCount;
	const startedAt = performance.now();
	const origin = startedAt - log.startedAt;
	const frames: FrameMark[] = [];
	const finishIO = session.inputs.capture({
		frameCount: () => frames.length,
		log,
		signal,
		origin: startedAt,
		input,
		maxBytes,
		maxEvents,
	});
	let completed: CaptureEvidence | undefined;
	let drawing = false;
	let pending: number | undefined;
	return {
		*frame(timestamp, draw) {
			signal.throwIfAborted();
			if (drawing) throw new InvalidOptionsError('Finish the previous frame first');
			if (!Number.isFinite(timestamp) || timestamp < (frames.at(-1)?.timestamp ?? 0))
				throw new InvalidOptionsError('Invalid recording frame time');
			if (frames.length >= maxEvents)
				throw new GhostwrightError({ code: 'GW_RECORDING_LIMIT', message: 'Too many frames' });
			drawing = true;
			pending = timestamp;
			try {
				const value = yield* draw();
				yield* session.flushOutput();
				signal.throwIfAborted();
				frames.push(Object.freeze({ timestamp, eventCount: log.eventCount }));
				pending = undefined;
				return value;
			} finally {
				drawing = false;
			}
		},
		fail(error) {
			if (!(error instanceof Object)) return;
			// Keep an inner capture when the same exception bubbles through its parent.
			const previous = failedClips.get(error);
			if (
				previous &&
				previous.start >= startedAt &&
				session.trace.failedClips.get(error) === previous.evidence.recording
			)
				return;
			failedClips.delete(error);
			session.trace.failedClips.delete(error);
			try {
				const last = frames.at(-1);
				if (!completed && (pending !== undefined || (last && last.eventCount !== log.eventCount))) {
					if (frames.length >= maxEvents) return;
					frames.push(
						Object.freeze({ timestamp: pending ?? last!.timestamp, eventCount: log.eventCount }),
					);
				}
				const evidence = this.finish();
				failedClips.set(error, { evidence, start: startedAt });
				session.trace.failedClips.set(error, evidence.recording);
			} catch {
				// Evicted or oversized evidence must never replace the application error.
			}
		},
		finish(): CaptureEvidence {
			if (completed) return completed;
			const snapshot = log.snapshot();
			if (drawing) throw new InvalidOptionsError('Await the last frame before leaving capture');
			const marked = frames.length > 0;
			if (!marked) {
				for (let i = start; i < snapshot.events.length; i++)
					frames.push(
						Object.freeze({
							eventCount: i + 1,
							timestamp: Math.max(0, snapshot.events[i]!.timestamp - origin),
						}),
					);
				if (!frames.length) frames.push(Object.freeze({ eventCount: start, timestamp: 0 }));
			}
			if (frames.at(-1)!.eventCount !== snapshot.events.length)
				throw new InvalidOptionsError(
					'Output after the last frame. Include it in a frame before leaving capture',
				);
			const recording = Object.freeze({ ...snapshot, frames: Object.freeze(frames) });
			const { renderer } = session.options;
			completed = Object.freeze({
				recording,
				io: finishIO(recording, marked),
				...(renderer && { renderer }),
			});
			return completed;
		},
	};
}

/** Attach once as a terminal extension. Input and private OSC descriptions stay out of the recording. */
export function createRecorder(): Recorder {
	let log: RecordingLog | undefined;
	function attached(): RecordingLog {
		if (!log)
			throw new GhostwrightError({
				code: 'GW_RECORDING_STATE',
				message: 'Attach the recorder to a terminal first',
			});
		return log;
	}
	return {
		id: 'ghostwright.recording',
		setup({ current, backend, onOutput, onAction, onFrame }) {
			if (log)
				throw new GhostwrightError({
					code: 'GW_RECORDING_STATE',
					message: 'Create a new recorder for each terminal',
				});
			let frame = current();
			const history = new RecordingLog(frame.viewport, backend);
			liveRecordings.set(frame, history);
			onFrame((next) => {
				liveRecordings.delete(frame);
				frame = next;
				liveRecordings.set(frame, history);
			});
			log = history;
			const start = history.startedAt;
			const now = (): number => performance.now() - start;
			onOutput((bytes) => history.output(bytes, now()));
			onAction((action) => {
				if (isPointerInteraction(action)) history.pointer(action, now());
				if (action.kind === 'resize') history.resize(action, now());
			});
			return () => {
				liveRecordings.delete(frame);
			};
		},
		markFrame: (timestamp) => attached().markFrame(timestamp),
		snapshot: () => attached().snapshot(),
	};
}

/** Read a versioned recording written with JSON.stringify. No commands or input are executed. */
export function parseRecording(json: string): Recording {
	if (Buffer.byteLength(json) > 8 * 1024 * 1024)
		throw new AssetIntegrityError('Recording exceeds 8 MiB');
	let data: Recording;
	try {
		data = JSON.parse(json);
	} catch (cause) {
		throw new AssetIntegrityError('Invalid recording JSON', { cause });
	}
	if (data?.version !== 1 || !Array.isArray(data.events) || data.events.length > maxEvents)
		throw new AssetIntegrityError('Unsupported recording format');
	let size = checkedSize(data.viewport);
	const log = new RecordingLog(size, data.backend);
	let last = 0;
	for (const event of data.events) {
		if (!Number.isFinite(event?.timestamp) || event.timestamp < last)
			throw new AssetIntegrityError('Invalid recording timestamp');
		last = event.timestamp;
		switch (event.kind) {
			case 'output': {
				if (typeof event.base64 !== 'string')
					throw new AssetIntegrityError('Missing recorded output');
				const bytes = Buffer.from(event.base64, 'base64');
				if (bytes.toString('base64') !== event.base64)
					throw new AssetIntegrityError('Invalid recorded output');
				log.output(bytes, last);
				break;
			}
			case 'resize':
				size = checkedSize(event.viewport);
				log.resize(size, last);
				break;
			case 'down':
			case 'up':
			case 'wheel':
			case 'move':
				if (
					event.kind === 'wheel' &&
					(!Number.isSafeInteger(event.deltaRows) ||
						!Number.isSafeInteger(event.deltaColumns) ||
						(!event.deltaRows && !event.deltaColumns))
				)
					throw new AssetIntegrityError('Invalid recorded wheel delta');
				if (
					!Number.isInteger(event.column) ||
					event.column < 0 ||
					event.column >= size.columns ||
					!Number.isInteger(event.row) ||
					event.row < 0 ||
					event.row >= size.rows ||
					[event.control, event.alt, event.super, event.shift].some(
						(mod) => mod !== undefined && typeof mod !== 'boolean',
					)
				)
					throw new AssetIntegrityError('Invalid recorded pointer');
				log.pointer(event, last);
				break;
			default:
				throw new AssetIntegrityError('Unknown recording event');
		}
	}
	if (data.frames !== undefined) {
		if (!Array.isArray(data.frames) || data.frames.length > maxEvents)
			throw new AssetIntegrityError('Invalid recording frames');
		for (const frame of data.frames) {
			if (!Number.isSafeInteger(frame?.eventCount))
				throw new AssetIntegrityError('Invalid recording frame event count');
			try {
				log.markFrame(frame.timestamp, frame.eventCount);
			} catch (cause) {
				throw new AssetIntegrityError('Invalid recording frame', { cause });
			}
		}
	}
	return log.snapshot();
}

function checkedSize(viewport: ResolvedViewport): Size {
	if (!Number.isInteger(viewport?.columns) || !Number.isInteger(viewport?.rows))
		throw new AssetIntegrityError('Missing recording viewport');
	try {
		if (viewport.widthPixels === undefined && viewport.heightPixels === undefined)
			return normalizeViewport({ columns: viewport.columns, rows: viewport.rows });
		return validateViewport(viewport);
	} catch (cause) {
		throw new AssetIntegrityError('Invalid recording viewport', { cause });
	}
}

export interface RecordingFrame {
	readonly event: RecordingEvent;
	readonly pointer?: Readonly<PointerInteraction>;
	readonly screen: ScreenSnapshot;
}

/** Replay display events without a PTY or an application. No terminal replies are delivered. */
export async function* replayRecording(
	recording: Recording,
	options: {
		backend?: CreateBackend;
		/** Reject missing or different emulator identities when verifying a recorded result. */
		requireMatchingBackend?: boolean;
	} = {},
): AsyncGenerator<RecordingFrame, ScreenSnapshot> {
	if (recording.version !== 1) throw new AssetIntegrityError('Unsupported recording version');
	await using owner = await openBackend(
		{ viewport: validateViewport(recording.viewport) },
		{ create: options.backend },
	);
	const engine = owner.backend;
	if (
		options.requireMatchingBackend &&
		(recording.backend?.name !== engine.identity.name ||
			recording.backend.version !== engine.identity.version)
	)
		throw new AssetIntegrityError('Recording requires a matching backend name and version');
	let screen = initialScreen(engine.snapshot());
	let pointer: Readonly<PointerInteraction> | undefined;
	for (const event of recording.events) {
		if (isPointerInteraction(event)) {
			pointer = event;
		} else {
			const update =
				event.kind === 'resize'
					? engine.resize(event.viewport)
					: engine.write(Buffer.from(event.base64, 'base64'));
			screen =
				screenRevision(screen, {
					decoded: update.snapshot,
					sequence: screen.sequence + 1,
					cause: event.kind === 'resize' ? 'resize' : 'pty-output',
					timestamp: event.timestamp,
				})?.snapshot ?? screen;
			if (
				pointer &&
				(pointer.column >= screen.viewport.columns || pointer.row >= screen.viewport.rows)
			)
				pointer = undefined;
		}
		yield Object.freeze({ event, pointer, screen });
	}
	return screen;
}
