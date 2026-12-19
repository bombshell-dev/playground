import type { Readable, Writable } from 'node:stream';
import { createInput, mouseTracking, type Op, type RenderOptions, type Term } from '@bomb.sh/tty';
import { readPointers } from './read-pointers.ts';

interface RenderLoopOptions {
	tty: Term;
	appIO: { input: Readable; output: Writable };
	instructions: Op[];
}

export async function renderLoop({ tty, appIO, instructions }: RenderLoopOptions): Promise<void> {
	const { input, output } = appIO;
	const parser = await createInput();
	const tracking = mouseTracking();

	function draw(pointer?: RenderOptions['pointer']): void {
		const frame = tty.render(instructions, { pointer });
		// TTY reuses the output buffer on the next render.
		if (frame.output.length) output.write(Buffer.from(frame.output));
	}

	output.write(tracking.apply);
	try {
		draw();
		for await (const pointer of readPointers(input, parser)) draw(pointer);
	} finally {
		// A frame without a pointer restores the default shape.
		draw();
		output.write(tracking.revert);
	}
}
