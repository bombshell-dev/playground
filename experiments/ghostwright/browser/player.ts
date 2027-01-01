import { CanvasRenderer, Ghostty, type GhosttyTerminal } from 'ghostty-web';
import type { Recording, ResolvedViewport } from 'ghostwright';

export interface Replay {
	title?: string;
	recording: Recording;
	/** One transparent Kitty layer per draw, when present. */
	overlays: (string | null)[];
}

let backend: Promise<Ghostty> | undefined;

function bytes(base64: string): Uint8Array {
	return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** Replay into a WASM terminal. Rebuild only when a seek goes backwards. */
export async function openDisplay(
	canvas: HTMLCanvasElement,
	replay: Replay,
): Promise<{
	frames: NonNullable<Recording['frames']>;
	show(index: number, options?: { graphics?: boolean; scale?: number }): Required<ResolvedViewport>;
	dispose(): void;
}> {
	const ghostty = await (backend ??= Ghostty.load());
	const { recording, overlays } = replay;
	const { events, viewport } = recording;
	const frames = recording.frames?.length
		? recording.frames
		: events.map(({ timestamp }, index) => ({
				timestamp,
				eventCount: index + 1,
			}));
	if (!frames.length) throw new DOMException('No recorded frames', 'InvalidStateError');
	const images = await Promise.all(
		overlays.map(async (png) => {
			if (!png) return;
			const image = new Image();
			image.src = 'data:image/png;base64,' + png;
			await image.decode();
			return image;
		}),
	);
	const buffer = document.createElement('canvas');
	const context = canvas.getContext('2d')!;
	let terminal: GhosttyTerminal | undefined;
	let renderer: CanvasRenderer | undefined;
	let density = 0;
	let offset = 0;
	let size: Required<ResolvedViewport>;

	function resize(next: ResolvedViewport): void {
		const { columns, rows, widthPixels, heightPixels } = next;
		const width = next.cellWidth ?? Math.floor(widthPixels / columns);
		const height = next.cellHeight ?? Math.floor(heightPixels / rows);
		if (
			width !== size?.cellWidth ||
			height !== size.cellHeight ||
			columns !== size.columns ||
			rows !== size.rows
		)
			density = 0;
		size = { ...next, cellWidth: width, cellHeight: height };
		if (terminal) terminal.resize(columns, rows);
		else {
			terminal = ghostty.createTerminal(columns, rows, { scrollbackLimit: 0 });
			// A passive replay has no insertion point of its own. A recorded
			// DECTCEM show sequence still reveals the application's caret.
			terminal.write('\x1b[?25l');
		}
		terminal.setCellPixelSize(width, height);
	}

	// Keep terminal coordinates in recorded pixels. Only the renderer and
	// compositing canvas follow browser density and viewer magnification.
	function paint(scale: number): void {
		if (!renderer || density !== scale) {
			density = scale;
			const { columns, rows, cellWidth: width, cellHeight: height } = size;
			renderer?.dispose();
			renderer = new CanvasRenderer(buffer, {
				fontFamily: 'ui-monospace, monospace',
				fontSize: Math.min(width * 1.64, height * 0.82),
				devicePixelRatio: scale,
				theme: { background: '#121216', foreground: '#eeeeee' },
			});
			canvas.width = Math.round(width * columns * scale);
			canvas.height = Math.round(height * rows * scale);
		}
		terminal!.update();
		renderer.render(terminal!, true);
		// Browser font metrics can differ from the recorded cell dimensions.
		context.imageSmoothingEnabled = true;
		context.imageSmoothingQuality = 'high';
		context.drawImage(buffer, 0, 0, canvas.width, canvas.height);
	}

	return {
		frames,
		show(index, { graphics = true, scale = 1 } = {}) {
			const { eventCount } = frames[index];
			if (!terminal || eventCount < offset) {
				terminal?.free();
				terminal = undefined;
				offset = 0;
				resize(viewport);
			}
			while (offset < eventCount) {
				const event = events[offset++];
				if (event.kind === 'resize') resize(event.viewport);
				if (event.kind === 'output') terminal!.write(bytes(event.base64));
			}
			// A 4× zoom on a Retina screen can otherwise allocate two 12K
			// canvases for a large bitmap test. CSS handles the remaining zoom.
			const longest = Math.max(size.widthPixels, size.heightPixels);
			paint(Math.min(scale, Math.max(1, Math.floor(4096 / longest))));
			const layer = images[index];
			if (graphics && layer) {
				// Keep the recorded Kitty bitmap's pixel boundaries exact.
				context.imageSmoothingEnabled = false;
				context.drawImage(layer, 0, 0, canvas.width, canvas.height);
			}
			return size;
		},
		dispose() {
			terminal?.free();
			renderer?.dispose();
		},
	};
}
