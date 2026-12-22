import type { Readable, Writable } from 'node:stream';
import {
	alternateBuffer,
	close,
	createInput,
	createTerm,
	cursor,
	detectTerminal,
	fixed,
	mouseTracking,
	open,
	settings,
	text,
	type Op,
	type RenderOptions,
	type RenderResult,
} from '@bomb.sh/tty';
import { readPointers } from './read-pointers.ts';

interface PointerDemo {
	readonly frame: RenderResult;
	run(): AsyncGenerator<void, void, void>;
}

interface Streams {
	input: Readable & { isRaw?: boolean; setRawMode?(raw: boolean): unknown };
	output: Writable & { columns: number; rows: number };
}

export async function createPointerDemo({ input, output }: Streams): Promise<PointerDemo> {
	const tty = await createTerm({
		width: output.columns,
		height: output.rows,
		terminfo: await detectTerminal({ env: { COLORTERM: 'truecolor' } }),
	});
	const parser = await createInput();
	const modes = settings(alternateBuffer(), cursor(false), mouseTracking());
	let hovered = 'None';
	let clicked = 'None';

	function box(id: string, label: string): Op[] {
		const color = clicked === label ? '#5fff87' : hovered === label ? '#00d7ff' : '#8787af';
		return [
			open(id, {
				layout: { width: fixed(12), height: fixed(3), alignX: 'center', alignY: 'center' },
				border: { color, top: 1, right: 1, bottom: 1, left: 1 },
			}),
			text(label, { color }),
			close(),
		];
	}

	function view(): Op[] {
		return [
			open('demo', { layout: { direction: 'ttb', gap: 1 } }),
			open('boxes', { layout: { direction: 'ltr', gap: 1 } }),
			...box('left', 'Left'),
			...box('right', 'Right'),
			close(),
			text(`Hovered: ${hovered}\nClicked: ${clicked}`),
			close(),
		];
	}

	let frame = tty.render(view());

	function draw(pointer: RenderOptions['pointer']): void {
		frame = tty.render(view(), { pointer });
		if (frame.output.length) output.write(Buffer.from(frame.output));
	}

	async function* run(): AsyncGenerator<void, void, void> {
		const wasRaw = input.isRaw ?? false;
		input.setRawMode?.(true);
		try {
			output.write(modes.apply);
			output.write(Buffer.from(frame.output));
			yield;

			for await (const pointer of readPointers(input, parser)) {
				draw(pointer);
				for (const event of frame.events) {
					if (event.id !== 'left' && event.id !== 'right') continue;
					const label = event.id === 'left' ? 'Left' : 'Right';
					if (event.type === 'pointerenter') hovered = label;
					if (event.type === 'pointerleave' && hovered === label) hovered = 'None';
					if (event.type === 'pointerclick') clicked = label;
				}
				if (frame.events.length) draw(pointer);
				yield;
			}
		} finally {
			input.setRawMode?.(wasRaw);
			output.write(modes.revert);
		}
	}

	return {
		run,
		get frame(): RenderResult {
			return frame;
		},
	};
}
