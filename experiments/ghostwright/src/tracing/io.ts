import { GhostwrightError } from '../errors.ts';
import { isNamedKey } from '../keys.ts';
import { isPointerInteraction } from '../terminal/pointer.ts';
import type {
	KeyPress,
	MouseOptions,
	PointerInteraction,
	PointerModifiers,
	TerminalInteraction,
	ResolvedViewport,
} from '../types.ts';
import type { Recording } from './recording.ts';

type InputAction =
	| ({ kind: 'press'; key?: string } & PointerModifiers)
	| { kind: 'type' | 'paste' | 'write' }
	| { kind: 'focus'; state: 'in' | 'out' }
	| (PointerInteraction & Pick<MouseOptions, 'button'>);

type Input = { direction: 'to-app' } & (
	| { kind: 'resize'; actionSequence: number; viewport: Readonly<ResolvedViewport> }
	| ({ bytes: number; base64?: string; redacted?: true } & (
			| { kind: 'reply' }
			| (InputAction & { actionSequence: number; offset: number })
	  ))
);

/** Dispatch order relative to the application. Timestamps are elapsed capture milliseconds. */
export type IOEvent = Readonly<
	{ timestamp: number } & (
		| (Input & {
				/** Zero-based draw at dispatch, or the next available display event in an unmarked clip. */
				frameIndex: number;
		  })
		| { direction: 'from-app'; kind: 'output'; bytes: number; base64: string }
	)
>;

export interface InputChunk {
	sequence: number;
	offset: number;
	data: Uint8Array;
	interaction?: TerminalInteraction;
	press?: KeyPress;
	focus?: 'in' | 'out';
	button?: MouseOptions['button'];
	redacted: boolean;
}

type Dispatch =
	| InputChunk
	| { reply: Uint8Array }
	| { viewport: ResolvedViewport; sequence: number };

function describe(chunk: InputChunk, includeBytes: boolean): InputAction {
	const action = chunk.interaction;
	if (chunk.focus) return { kind: 'focus', state: chunk.focus };
	if (!action || action.kind === 'write' || action.kind === 'resize') return { kind: 'write' };
	if (isPointerInteraction(action))
		return { ...action, ...(chunk.button !== undefined && { button: chunk.button }) };
	if (action.kind !== 'press') return { kind: action.kind };
	const { key, shift, control, alt, super: meta } = chunk.press!;

	return {
		kind: 'press',
		...((includeBytes || isNamedKey(key)) && { key }),
		...(shift && { shift: true }),
		...(control && { control: true }),
		...(alt && { alt: true }),
		...(meta && { super: true }),
	};
}

/** A session holds no input history here. Only active scopes can retain input. */
export class InputStream {
	readonly #listeners = new Set<(event: Dispatch) => void>();
	dispatch(event: Dispatch): void {
		for (const listener of this.#listeners) listener(event);
	}

	capture(options: {
		signal: AbortSignal;
		origin: number;
		frameCount: () => number;
		log: { readonly eventCount: number; readonly startedAt: number };
		input: 'metadata' | 'bytes';
		maxEvents: number;
		maxBytes: number;
	}) {
		const { log, signal, origin } = options;
		const start = log.eventCount;
		const inputs: { at: number; draw: number; event: Input & { timestamp: number } }[] = [];
		let retained = 0;
		let overflow = false;
		const onInput = (event: Dispatch): void => {
			if (overflow) return;
			if (inputs.length >= options.maxEvents) {
				overflow = true;
				return;
			}
			const timestamp = performance.now() - origin;
			const at = log.eventCount;
			const draw = options.frameCount();
			if ('viewport' in event) {
				inputs.push({
					at,
					draw,
					event: {
						timestamp,
						direction: 'to-app',
						kind: 'resize',
						viewport: Object.freeze({ ...event.viewport }),
						actionSequence: event.sequence,
					},
				});
				return;
			}
			const reply = 'reply' in event;
			const data = reply ? event.reply : event.data;
			const redacted = !reply && event.redacted;
			const include = options.input === 'bytes' && !redacted;
			if (include) retained += data.length;
			if (retained > options.maxBytes) {
				overflow = true;
				return;
			}
			const action = reply
				? { kind: 'reply' as const }
				: { ...describe(event, include), actionSequence: event.sequence, offset: event.offset };
			inputs.push({
				at,
				draw,
				event: {
					timestamp,
					direction: 'to-app',
					...action,
					bytes: data.length,
					...(include && { base64: Buffer.from(data).toString('base64') }),
					...(redacted && { redacted: true as const }),
				},
			});
		};
		const stop = (): void => {
			this.#listeners.delete(onInput);
			signal.removeEventListener('abort', stop);
		};
		this.#listeners.add(onInput);
		signal.addEventListener('abort', stop, { once: true });

		// Use the display position at dispatch, never timestamps, to order synchronous replies.
		return (recording: Recording, marked: boolean): readonly IOEvent[] => {
			stop();
			if (overflow)
				throw new GhostwrightError({
					code: 'GW_CAPTURE_LIMIT',
					message: 'Captured input exceeds the recording limit',
				});
			const io: IOEvent[] = [];
			let next = 0;
			for (let i = start; i <= recording.events.length; i++) {
				while (inputs[next]?.at === i) {
					const { draw, event } = inputs[next++]!;
					// Inputs can arrive after the last redraw, or during an explicitly held frame.
					const frameIndex = Math.min(marked ? draw : i - start, options.frameCount() - 1);
					io.push(Object.freeze({ ...event, frameIndex }));
				}
				const event = recording.events[i];
				if (event?.kind !== 'output') continue;
				const timestamp = Math.max(
					io.at(-1)?.timestamp ?? 0,
					log.startedAt + event.timestamp - origin,
				);
				io.push(
					Object.freeze({
						direction: 'from-app',
						kind: 'output',
						timestamp,
						bytes: Buffer.byteLength(event.base64, 'base64'),
						base64: event.base64,
					}),
				);
			}
			return Object.freeze(io);
		};
	}
}
