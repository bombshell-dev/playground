import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { GhostwrightError, type Recording, type RecordingRenderer } from 'ghostwright';
import { UnsupportedPlatformError } from 'ghostwright/errors';
import { presentationFrames } from 'ghostwright/viewer';
import { png } from './png.ts';

class RenderError extends GhostwrightError {
	constructor(message: string, cause?: unknown) {
		super({ code: 'GW_RENDER_FAILED', message, cause });
	}
}

export interface RenderOptions {
	/** Composite the terminal's pointer shape at the last recorded mouse position. */
	pointer?: boolean;
	/** Rasterize text, padding and the pointer at this density. */
	pixelRatio?: 1 | 2;
}

// A 2× replay can exceed the old 128 MiB raw buffer in just a few draws.
// Encode each frame as it arrives. Pipe reads can split both headers and pixels.
async function readFrames(output: AsyncIterable<Buffer>): Promise<Buffer[]> {
	const frames: Buffer[] = [];
	const header = Buffer.alloc(8);
	let target = header;
	let offset = 0;
	let bytes = 0;
	for await (const chunk of output) {
		let start = 0;
		while (start < chunk.length) {
			const n = chunk.copy(target, offset, start);
			offset += n;
			start += n;
			if (offset !== target.length) continue;
			offset = 0;
			const width = header.readUInt32LE(0);
			const height = header.readUInt32LE(4);
			if (target === header) {
				if (!width || !height || width * height > 16 * 1024 * 1024)
					throw new RenderError('Invalid Ghostty frame dimensions');
				target = Buffer.allocUnsafe(width * height * 4);
			} else {
				const image = png(target, { width, height });
				bytes += image.length;
				if (bytes > 128 * 1024 * 1024) throw new RenderError('Rendered PNGs exceed 128 MiB');
				frames.push(image);
				target = header;
			}
		}
	}
	if (target !== header || offset) throw new RenderError('Incomplete Ghostty frame');
	return frames;
}

function executable(): string {
	if (process.env.GHOSTWRIGHT_RENDERER) return process.env.GHOSTWRIGHT_RENDERER;
	const target = `${process.platform}-${process.arch}`;
	if (!['linux-x64', 'darwin-arm64', 'darwin-x64'].includes(target)) {
		throw new UnsupportedPlatformError(`No packaged Ghostty renderer for ${target}`);
	}
	return fileURLToPath(new URL(`../dist/ghostty-render-${target}`, import.meta.url));
}

async function render(
	recording: Recording,
	{ all, pointer, pixelRatio = 1 }: RenderOptions & { all: boolean },
): Promise<Buffer[]> {
	const binary = executable();
	const input = JSON.stringify(recording);
	if (Buffer.byteLength(input) > 8 * 1024 * 1024)
		throw new RenderError('Native replay exceeds 8 MiB');
	if (pixelRatio !== 1 && pixelRatio !== 2) throw new RenderError('Expected pixelRatio 1 or 2');
	const args = all ? ['--frames'] : [];
	if (pointer) args.push('--pointer');
	if (pixelRatio === 2) args.push('--scale=2');
	const task = spawn(binary, args, {
		timeout: 30_000,
		env: { ...process.env, GALLIUM_DRIVER: 'llvmpipe', LP_NUM_THREADS: '1' },
	});
	let detail = '';
	task.stderr.setEncoding('utf8').on('data', (chunk: string) => {
		detail = (detail + chunk).slice(-4096);
	});
	// An early exit (including a missing binary) is reported by the child.
	task.stdin.on('error', () => {}).end(input);
	try {
		const [[code, signal], frames] = await Promise.all([
			once(task, 'close'),
			readFrames(task.stdout),
		]);
		if (code !== 0) {
			const status =
				task.killed && signal === 'SIGTERM'
					? 'exceeded the 30 second timeout'
					: `failed (${signal ?? code})`;
			throw new RenderError(`Ghostty renderer at ${binary} ${status}. ${detail.trim()}`);
		}
		return frames;
	} catch (cause) {
		task.kill();
		if (cause instanceof RenderError) throw cause;
		const code = (cause as NodeJS.ErrnoException).code;
		throw new RenderError(
			`Cannot execute Ghostty renderer at ${binary} (${code}). Run \`pnpm --filter @ghostwright/ghostty build:native\` or set GHOSTWRIGHT_RENDERER to an executable renderer.`,
			cause,
		);
	}
}

/** Render the last state in a trusted Ghostwright recording as a PNG. */
export async function screenshot(
	recording: Recording,
	options: RenderOptions = {},
): Promise<Buffer> {
	const frames = await render(recording, { ...options, all: false });
	if (frames.length !== 1) throw new RenderError('Expected one Ghostty screenshot');
	return frames[0]!;
}

/** Capture marked draws on their simulation clock, or each event on the capture clock. */
export async function renderFrames(
	recording: Recording,
	options: RenderOptions = {},
): Promise<readonly { timestamp: number; png: Buffer }[]> {
	const timeline = presentationFrames(recording);
	const frames = await render(recording, { ...options, all: true });
	// Unchanged draws share pixels but still have independent presentation times.
	let index = -1;
	const draws = timeline.map(({ timestamp, eventCount }, i) => {
		if (timeline[i - 1]?.eventCount !== eventCount) index++;
		return { timestamp, png: frames[index]! };
	});
	if (index + 1 !== frames.length)
		throw new RenderError('Unexpected Ghostty frame count. Rebuild the native renderer.');
	return draws;
}

/** A lazy viewer renderer. Screenshot baselines keep their original 1× density. */
export const ghostty = ({ pointer, pixelRatio = 2 }: RenderOptions = {}): RecordingRenderer => {
	return async (recording) => {
		const frames = await renderFrames(recording, { pointer, pixelRatio });
		return { images: frames.map((frame) => frame.png), pixelRatio };
	};
};
