import { readFile } from 'node:fs/promises';
import { InvalidOptionsError } from './errors.ts';
import { formatColor } from './styles.ts';
import {
	replayRecording,
	type CaptureEvidence,
	type FrameMark,
	type Recording,
	type RecordingRenderer,
} from './tracing/recording.ts';
import type { ScreenSnapshot } from './types.ts';

export interface ViewerOptions {
	/** Overrides the terminal default. Pass null to inspect only the cells. */
	renderer?: RecordingRenderer | null;
	title?: string;
	/** Open on the last draw and show the assertion beside the recording. */
	failure?: string;
	/** A native renderer can supply one PNG per draw, in presentation order. */
	images?: readonly Uint8Array[];
}

/** Marked draws follow the application clock. Older recordings show each display event. */
export function presentationFrames(recording: Recording): readonly FrameMark[] {
	if (recording.frames?.length) return recording.frames;
	return recording.events.map(({ timestamp }, i) => ({ timestamp, eventCount: i + 1 }));
}

function previewCells(screen: ScreenSnapshot): unknown[][] {
	return screen.lines.map(({ cells }) =>
		cells.map(({ text, width, style }) => ({
			text: style.invisible ? ' ' : text || ' ',
			width,
			fg: formatColor(style.foreground),
			bg: formatColor(style.background),
			bold: style.bold || undefined,
			italic: style.italic || undefined,
			underline: style.underline || undefined,
			inverse: style.inverse || undefined,
		})),
	);
}

/** Build a self-contained viewer. Never embed escape sequences, OSC links or raw output. */
export async function render(
	source: Recording | CaptureEvidence,
	options: ViewerOptions = {},
): Promise<string> {
	const recording = 'recording' in source ? source.recording : source;
	const frames = presentationFrames(recording);
	if (!frames.length) throw new InvalidOptionsError('The viewer needs at least one frame');
	if (options.images && options.renderer)
		throw new InvalidOptionsError('Pass either images or a renderer');
	const renderer =
		options.renderer === undefined && 'recording' in source ? source.renderer : options.renderer;
	const { images, pixelRatio = 1 } =
		renderer && !options.images ? await renderer(recording) : { images: options.images };
	if (!Number.isFinite(pixelRatio) || pixelRatio <= 0)
		throw new InvalidOptionsError('Expected a positive pixel ratio');
	if (images && images.length !== frames.length)
		throw new InvalidOptionsError('Expected one PNG per presentation frame');

	const states: Record<number, string> = {};
	let bytes = 0;
	let index = 0;
	function save(screen: ScreenSnapshot): void {
		const { eventCount } = frames[index]!;
		const image = images?.[index];
		const state = JSON.stringify({
			cells: previewCells(screen),
			image: image && Buffer.from(image).toString('base64'),
		});
		bytes += Buffer.byteLength(state);
		if (bytes > 32 * 1024 * 1024)
			throw new InvalidOptionsError('Viewer exceeds 32 MiB. Capture a shorter recording.');
		states[eventCount] = state;
		while (frames[index]?.eventCount === eventCount) index++;
	}

	if (frames[0]!.eventCount === 0) {
		const initial = await replayRecording({ ...recording, events: [] }).next();
		if (initial.done) save(initial.value);
	}
	let count = 0;
	for await (const { screen } of replayRecording(recording)) {
		if (++count === frames[index]?.eventCount) save(screen);
		if (index === frames.length) break;
	}
	if (index !== frames.length) throw new InvalidOptionsError('Frame is outside the recording');
	const template = await readFile(new URL('./viewer.html', import.meta.url), 'utf8');
	const data = JSON.stringify({
		title: options.title ?? 'Terminal recording',
		failure: options.failure,
		pixelRatio,
		clock: recording.frames?.length ? 'Playback' : 'Capture',
		frames,
		states,
	});
	return template.replace('VIEWER_DATA', () => data.replaceAll('<', '\\u003c'));
}

export { render as renderRecordingHtml };
