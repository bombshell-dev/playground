import type { Readable } from 'node:stream';
import type { Input, InputEvent, RenderOptions } from '@bomb.sh/tty';

/** Read pointer events in order, including a press and release in the same chunk. */
export async function* readPointers(
	input: Readable & { isRaw?: boolean; setRawMode?(raw: boolean): unknown },
	parser: Input,
): AsyncGenerator<NonNullable<RenderOptions['pointer']>> {
	let down = false;
	let timeout: ReturnType<typeof setTimeout> | undefined;

	function scan(bytes?: Uint8Array): InputEvent[] {
		clearTimeout(timeout);
		const { events, pending } = parser.scan(bytes);
		// Expire an ambiguous Escape before it consumes the next mouse report.
		// The timeout can only produce keys this pointer loop ignores.
		if (pending) timeout = setTimeout(scan, pending.delay);
		return events;
	}

	const wasRaw = input.isRaw ?? false;
	if (!wasRaw) input.setRawMode?.(true);
	try {
		for await (const bytes of input.iterator({ destroyOnReturn: false })) {
			for (const event of scan(bytes)) {
				if (event.type === 'keydown' && event.key === 'q') return;
				if (!('x' in event)) continue;

				// A move alone doesn't tell us whether the mouse button is held.
				if (event.type === 'mousedown') down = true;
				if (event.type === 'mouseup') down = false;
				yield { x: event.x, y: event.y, down };
			}
		}
	} finally {
		clearTimeout(timeout);
		if (!wasRaw) input.setRawMode?.(false);
	}
}
