import { createHash } from 'node:crypto';
import type { Recording, ScreenSnapshot } from 'ghostwright';
import { PNG } from 'pngjs';

type Frame = Pick<ScreenSnapshot, 'lines' | 'pointer'>;

export interface PointerCapture {
	frame: Frame | (() => Promise<Frame>);
	withoutPointer: () => Promise<Buffer>;
}

function pixels(image: Buffer): string {
	const { width, height, data } = PNG.sync.read(image);
	return createHash('sha256').update(`${width}x${height}:`).update(data).digest('hex');
}

// Resizing clips the point, but a button stays held until the matching release.
// Wheel feedback, unlike the button, lasts for just the wheel event.
function pointerState(recording: Recording): Pick<Layers, 'position' | 'button' | 'wheel'> {
	let button = 'up';
	let point: { column: number; row: number } | undefined;
	for (const event of recording.events) {
		if (event.kind === 'output') continue;
		if (event.kind === 'resize') {
			if (point && (point.column >= event.viewport.columns || point.row >= event.viewport.rows))
				point = undefined;
		} else {
			point = event;
			if (event.kind === 'down' || event.kind === 'up') button = event.kind;
		}
	}
	const last = recording.events.at(-1);
	const wheel = [];
	if (last?.kind === 'wheel') {
		if (last.deltaRows) wheel.push(last.deltaRows > 0 ? 'down' : 'up');
		if (last.deltaColumns) wheel.push(last.deltaColumns > 0 ? 'right' : 'left');
	}
	return {
		position: point ? `column ${point.column}, row ${point.row}` : 'hidden',
		button,
		wheel: wheel.join('-') || 'none',
	};
}

interface Layers {
	image: string;
	terminal: string;
	cells: string;
	shape: string;
	position: string;
	button: string;
	wheel: string;
}

interface Capture {
	actual: Buffer;
	recording: Recording;
	pointer: PointerCapture;
}

/** Fingerprint the approved rendering without storing cell text or recording data. */
export async function layers({ actual, recording, pointer }: Capture): Promise<Layers> {
	const frame = typeof pointer.frame === 'function' ? await pointer.frame() : pointer.frame;
	const cells = createHash('sha256');
	for (const line of frame.lines) cells.update(JSON.stringify(line));
	return {
		image: pixels(actual),
		terminal: pixels(await pointer.withoutPointer()),
		cells: cells.digest('hex'),
		shape: frame.pointer.shape,
		...pointerState(recording),
	};
}

/** Compare the same scene without the overlay to isolate changes to the pointer. */
export async function explainLayers(
	{ metadata, expected }: { metadata: Buffer; expected: Buffer },
	capture: Capture,
): Promise<string> {
	const before = JSON.parse(metadata.toString()) as Layers;
	// A manually replaced PNG must never inherit the old image's diagnosis.
	if (
		before?.image !== pixels(expected) ||
		![
			before.terminal,
			before.cells,
			before.shape,
			before.position,
			before.button,
			before.wheel,
		].every((value) => typeof value === 'string')
	)
		return 'Pointer details unavailable for this baseline.';
	const after = await layers(capture);
	const change = (a: string, b: string): string => (a === b ? a : `${a} → ${b}`);
	return [
		before.terminal === after.terminal
			? 'Only the pointer overlay changed. Terminal pixels are unchanged.'
			: 'Terminal pixels changed with the pointer hidden.',
		`Terminal cells: ${before.cells === after.cells ? 'unchanged' : 'changed'}`,
		`Pointer shape: ${change(before.shape, after.shape)}`,
		`Pointer position: ${change(before.position, after.position)}`,
		`Mouse button: ${change(before.button, after.button)}`,
		`Mouse wheel: ${change(before.wheel, after.wheel)}`,
	].join('\n');
}
