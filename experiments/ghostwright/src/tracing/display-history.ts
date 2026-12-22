import type { BackendIdentity } from '../backend.ts';
import { HistoryEvictedError } from '../errors.ts';
import { RegisteredOscStream } from '../terminal/extensions.ts';
import type {
	PointerInteraction,
	TerminalExtensionDefinition,
	ResolvedViewport,
	OscRegistration,
} from '../types.ts';
import { RecordingLog, maxEvents, type Recording } from './recording.ts';

type DisplayEvent =
	| { kind: 'output'; bytes: Uint8Array }
	| { kind: 'resize'; viewport: ResolvedViewport }
	| PointerInteraction;

/** Index the session's existing raw buffers. Encode only when a clip is requested. */
export class DisplayHistory {
	readonly startedAt = performance.now();
	eventCount = 0;
	#events: (DisplayEvent & { timestamp: number })[] | undefined = [];
	readonly #registrations: readonly OscRegistration[];
	constructor(
		private readonly options: {
			backend: BackendIdentity;
			viewport: ResolvedViewport;
			extensions: readonly TerminalExtensionDefinition[];
		},
	) {
		this.#registrations = options.extensions.flatMap((ext) => (ext.osc ? [{ ...ext.osc }] : []));
	}
	evict(): void {
		this.#events = undefined;
	}
	append(event: DisplayEvent): void {
		if (this.#events?.length === maxEvents) this.evict();
		if (!this.#events) return;
		this.#events.push({ ...event, timestamp: performance.now() - this.startedAt });
		if (event.kind !== 'output') this.eventCount++;
	}
	check(): void {
		if (!this.#events)
			throw new HistoryEvictedError(
				'Cannot reconstruct this capture. Start a new session or attach createRecorder() at launch.',
			);
	}
	snapshot(): Recording {
		this.check();
		const { viewport, backend } = this.options;
		const log = new RecordingLog(viewport, backend);
		// Strip private descriptions again without invoking application decoders.
		const osc = new RegisteredOscStream(this.#registrations);
		// A condition can match midway through one read, before later OSC-separated writes.
		for (const event of this.#events!) {
			if (log.eventCount === this.eventCount) break;
			if (event.kind === 'output') {
				for (const part of osc.push(event.bytes).items)
					if (part.kind === 'ordinary' && log.eventCount < this.eventCount)
						log.output(part.bytes, event.timestamp);
			} else if (event.kind === 'resize') log.resize(event.viewport, event.timestamp);
			else log.pointer(event, event.timestamp);
		}
		return log.snapshot();
	}
}
