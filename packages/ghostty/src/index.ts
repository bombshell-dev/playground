import { execFile, type ExecFileException } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { GhostwrightError, type Recording } from 'ghostwright';
import { presentationFrames } from 'ghostwright/viewer';
import { png } from './png.ts';

const run = promisify(execFile);

class RenderError extends GhostwrightError {
	constructor(message: string, cause?: unknown) {
		super({ code: 'GW_RENDER_FAILED', message, cause });
	}
}

export interface RenderOptions {
	/** Composite the terminal's pointer shape at the last recorded mouse position. */
	pointer?: boolean;
}

async function render(
	recording: Recording,
	{ all, pointer }: RenderOptions & { all: boolean },
): Promise<Buffer[]> {
	const binary =
		process.env.GHOSTWRIGHT_RENDERER ??
		fileURLToPath(new URL('../.cache/ghostty-render', import.meta.url));
	const input = JSON.stringify(recording);
	if (Buffer.byteLength(input) > 8 * 1024 * 1024)
		throw new RenderError('Native replay exceeds 8 MiB');
	const args = all ? ['--frames'] : [];
	if (pointer) args.push('--pointer');
	const task = run(binary, args, {
		encoding: 'buffer',
		timeout: 30_000,
		maxBuffer: 128 * 1024 * 1024,
		env: { ...process.env, GALLIUM_DRIVER: 'llvmpipe', LP_NUM_THREADS: '1' },
	});
	// An early exit (including a missing binary) is reported by execFile.
	task.child.stdin!.on('error', () => {}).end(input);
	const { stdout } = await task.catch((cause: ExecFileException) => {
		if (cause.code === 'ENOENT' || cause.code === 'EACCES')
			throw new RenderError(
				`Cannot execute Ghostty renderer at ${binary} (${cause.code}). Run \`pnpm --filter @ghostwright/ghostty build:native\` or set GHOSTWRIGHT_RENDERER to an executable renderer.`,
				cause,
			);
		const status =
			cause.killed && cause.signal === 'SIGTERM' && cause.code == null
				? 'exceeded the 30 second timeout'
				: `failed (${cause.signal ?? cause.code})`;
		const detail = cause.stderr?.toString().trim();
		throw new RenderError(
			`Ghostty renderer at ${binary} ${status}.${detail ? ` ${detail}` : ''}`,
			cause,
		);
	});
	const frames: Buffer[] = [];
	let offset = 0;
	while (offset < stdout.length) {
		if (offset + 8 > stdout.length) throw new RenderError('Missing Ghostty frame header');
		const width = stdout.readUInt32LE(offset);
		const height = stdout.readUInt32LE(offset + 4);
		offset += 8;
		const end = offset + width * height * 4;
		if (!width || !height || end > stdout.length) throw new RenderError('Incomplete Ghostty frame');
		frames.push(png(stdout.subarray(offset, end), { width, height }));
		offset = end;
	}
	if (frames.length !== (all ? recording.events.length : 1))
		throw new RenderError('Unexpected Ghostty frame count');
	return frames;
}

/** Render the last state in a trusted Ghostwright recording as a PNG. */
export async function screenshot(
	recording: Recording,
	options: RenderOptions = {},
): Promise<Buffer> {
	return (await render(recording, { ...options, all: false }))[0]!;
}

/** Capture marked draws on their simulation clock, or each event on the capture clock. */
export async function renderFrames(
	recording: Recording,
	options: RenderOptions = {},
): Promise<readonly { timestamp: number; png: Buffer }[]> {
	const timeline = presentationFrames(recording);
	// The native reader emits a PNG after each event. A leading empty write
	// lets it capture a marked blank screen before the first real event.
	const blank = timeline[0]?.eventCount === 0;
	const input = blank
		? {
				...recording,
				events: [{ kind: 'output' as const, base64: '', timestamp: 0 }, ...recording.events],
			}
		: recording;
	const frames = await render(input, { ...options, all: true });
	return timeline.map(({ timestamp, eventCount }) => ({
		timestamp,
		png: frames[blank ? eventCount : eventCount - 1]!,
	}));
}
