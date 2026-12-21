import type { InProcessExecution } from './async.ts';
import type { Frame } from './execution.ts';
import { InvalidOptionsError } from './errors.ts';
import { maxEvents } from './tracing/recording.ts';

export interface AnimationOptions {
	readonly durationMs: number;
	readonly fps: number;
}

export interface AnimationFrame {
	readonly index: number;
	readonly timeMs: number;
	/** Elapsed since the previous draw. Zero on the first draw. */
	readonly deltaMs: number;
	/** Time to the next draw for renderers that advance after painting. Zero on the last draw. */
	readonly nextDeltaMs: number;
}

/** Sample both endpoints. Compute times from indices to avoid accumulating rounding errors. */
export function animationFrames({ durationMs, fps }: AnimationOptions): readonly AnimationFrame[] {
	if (!Number.isFinite(durationMs) || durationMs < 0)
		throw new InvalidOptionsError('durationMs must be nonnegative and finite');
	if (!Number.isFinite(fps) || fps <= 0)
		throw new InvalidOptionsError('fps must be positive and finite');
	const frames: AnimationFrame[] = [];
	let previous = 0;
	for (let index = 0; ; index++) {
		if (index >= maxEvents) throw new InvalidOptionsError(`Animation exceeds ${maxEvents} frames`);
		const timeMs = Math.min(durationMs, (index * 1000) / fps);
		const next = Math.min(durationMs, ((index + 1) * 1000) / fps);
		frames.push(
			Object.freeze({ index, timeMs, deltaMs: timeMs - previous, nextDeltaMs: next - timeMs }),
		);
		if (timeMs === durationMs) return frames;
		previous = timeMs;
	}
}

/** Build a reusable capture action. The application advances its clock, without sleeping. */
export function animate<Result, T = InProcessExecution>(
	options: AnimationOptions,
	draw: (terminal: T, frame: AnimationFrame) => Result | PromiseLike<Result>,
) {
	const frames = animationFrames(options);
	return async ({ frame }: { frame: Frame<T> }): Promise<Result[]> => {
		const values: Result[] = [];
		for (const sample of frames) {
			values.push(await frame(sample.timeMs, (terminal) => draw(terminal, sample)));
		}
		return values;
	};
}
