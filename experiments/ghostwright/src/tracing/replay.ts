import { readFile } from 'node:fs/promises';
// oxlint-disable-next-line no-restricted-imports -- Resolve files within a caller-supplied trace directory.
import { join } from 'node:path';
import { AssetIntegrityError } from '../errors.ts';
import type {
	BackendScreen,
	ScreenRevision,
	ScreenSnapshot,
	TerminalExtensionDefinition,
	ResolvedViewport,
} from '../types.ts';
import type { Observation } from '../observations.ts';
import { initialScreen, screenRevision } from '../terminal/revision.ts';
import { TerminalOutput } from '../terminal/output.ts';
import { RecordingLog, type Recording } from './recording.ts';
import { TRACE_SCHEMA_VERSION } from './trace.ts';
import type { CreateBackend } from '../backend.ts';
import { openBackend } from '../terminal/backend-scope.ts';

export interface ReplayResult {
	/** The display-only projection, suitable for offline screenshot rendering. */
	toRecording(): Recording;
	readonly revisions: readonly ScreenRevision[];
	readonly observations: readonly Observation[];
	readonly finalSnapshot: ScreenSnapshot;
}
export interface ReplayOptions {
	readonly backend?: CreateBackend;
	readonly extensions?: readonly TerminalExtensionDefinition[];
}

/** Replay uses the same byte splitter, pure extension decoders, and pairing pipeline as live capture. */
export async function replayTrace(
	directory: string,
	options: ReplayOptions = {},
): Promise<ReplayResult> {
	const metadata = JSON.parse(await readFile(join(directory, 'metadata.json'), 'utf8'));
	if (metadata.schemaVersion !== TRACE_SCHEMA_VERSION)
		throw new AssetIntegrityError('Unsupported trace schema');
	const viewport = metadata.profile?.viewport as ResolvedViewport | undefined;
	if (!viewport) throw new AssetIntegrityError('Trace lacks its initial viewport');
	const identity = metadata.backend;
	if (typeof identity?.name !== 'string' || typeof identity.version !== 'string')
		throw new AssetIntegrityError('Trace lacks its backend identity');
	if (
		!Array.isArray(metadata.extensions) ||
		!metadata.extensions.every((id: unknown) => typeof id === 'string')
	)
		throw new AssetIntegrityError('Trace lacks its extension list');
	const extensions = options.extensions ?? [];
	for (const id of metadata.extensions)
		if (!extensions.some((extension) => extension.id === id))
			throw new AssetIntegrityError(`Replay requires extension decoder ${id}`);
	const raw = new Uint8Array(await readFile(join(directory, 'output.bin')));
	const events = (await readFile(join(directory, 'trace.jsonl'), 'utf8'))
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	if (events.some((event) => event.schemaVersion !== TRACE_SCHEMA_VERSION))
		throw new AssetIntegrityError('Unsupported trace event schema');
	if (events[0]?.sequence !== 1)
		throw new AssetIntegrityError('Trace beginning was evicted; replay would be incomplete');
	await using owner = await openBackend(
		{ viewport, graphicsStorageLimitBytes: metadata.graphics?.storageLimitBytes },
		{ create: options.backend },
	);
	const engine = owner.backend;
	if (engine.identity.name !== identity.name || engine.identity.version !== identity.version)
		throw new AssetIntegrityError(
			'Trace backend is incompatible; supply the matching backend factory',
		);
	const revisions: ScreenRevision[] = [],
		observations: Observation[] = [];
	let previous = initialScreen(engine.snapshot()),
		sourceFrameSequence = 0,
		timestamp = 0;
	const publish = (next: BackendScreen, cause: ScreenRevision['cause']): ScreenSnapshot => {
		const revision = screenRevision(previous, {
			decoded: next,
			sequence: revisions.length + 1,
			timestamp,
			cause,
			sourceFrameSequence,
		});
		if (revision) {
			revisions.push(revision);
			previous = revision.snapshot;
		}
		return previous;
	};
	const recording = new RecordingLog(viewport, engine.identity);
	const output = new TerminalOutput(
		extensions,
		() => previous,
		(bytes) => {
			recording.output(bytes, timestamp);
			// Replay consumes output; returned PTY effects were handled during capture.
			return publish(engine.write(bytes).snapshot, 'pty-output');
		},
	);
	output.observations.subscribe((observation) =>
		observations.push(Object.freeze({ ...observation, timestamp })),
	);
	for (const event of events) {
		timestamp = event.timestamp;
		if (event.type === 'output' && event.raw?.direction === 'from-pty') {
			const { offset, length } = event.raw;
			if (
				!Number.isSafeInteger(offset) ||
				!Number.isSafeInteger(length) ||
				offset < 0 ||
				length < 0 ||
				offset + length > raw.length
			)
				throw new AssetIntegrityError('Trace raw range is incomplete');
			sourceFrameSequence = event.frameSequence;
			output.push(raw.slice(offset, offset + length));
		} else if (['move', 'down', 'up', 'wheel'].includes(event.type)) {
			recording.pointer(event.pointer, timestamp);
		} else if (event.type === 'resize' && event.viewport) {
			recording.resize(event.viewport, timestamp);
			output.observations.screen(publish(engine.resize(event.viewport).snapshot, 'resize'));
		}
	}
	return Object.freeze({
		revisions: Object.freeze(revisions),
		observations: Object.freeze(observations),
		finalSnapshot: previous,
		toRecording() {
			return recording.snapshot();
		},
	});
}
