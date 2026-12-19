import type { Readable, Writable } from 'node:stream';
import {
	close,
	createInput,
	createTerm,
	detectTerminal,
	fixed,
	mouseTracking,
	open,
	text,
	type Op,
	type RenderOptions,
	type RenderResult,
} from '@bomb.sh/tty';
import { readPointers } from './read-pointers.ts';

interface CursorDemoOptions {
	input: Readable;
	output: Writable & { columns: number; rows: number };
	env: NodeJS.ProcessEnv;
}

const layout = { width: fixed(10), height: fixed(3), alignX: 'center', alignY: 'center' } as const;

function view(opened: boolean): Op[] {
	return [
		open('link', { layout, cursor: 'pointer' }),
		text(opened ? 'Opened' : 'Link'),
		close(),
		open('field', { layout, cursor: 'text' }),
		text('Field'),
		close(),
		open('plain', { layout }),
		text('Plain'),
		close(),
	];
}

interface CursorDemo {
	readonly frame: RenderResult;
	run(): Promise<void>;
}

export async function createCursorDemo({
	input,
	output,
	env,
}: CursorDemoOptions): Promise<CursorDemo> {
	const terminfo = await detectTerminal({ env });
	const parser = await createInput({ terminfo });
	const tty = await createTerm({ width: output.columns, height: output.rows, terminfo });
	const tracking = mouseTracking();
	let opened = false;
	let frame = tty.render(view(opened));

	function draw(pointer?: RenderOptions['pointer']): void {
		frame = tty.render(view(opened), { pointer });
		output.write(Buffer.from(frame.output));
	}

	async function run(): Promise<void> {
		output.write(Buffer.concat([tracking.apply, frame.output]));
		try {
			for await (const pointer of readPointers(input, parser)) {
				draw(pointer);
				if (frame.events.some((e) => e.type === 'pointerclick' && e.id === 'link')) {
					opened = true;
					draw(pointer);
				}
			}
		} finally {
			draw();
			output.write(tracking.revert);
		}
	}

	return {
		run,
		get frame(): RenderResult {
			return frame;
		},
	};
}
