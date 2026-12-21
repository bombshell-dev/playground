import {
	recordingFor,
	replayRecording,
	type Recording,
	type ScreenReader,
	type ScreenSnapshot,
} from 'ghostwright';
import { InvalidOptionsError } from 'ghostwright/errors';
import { expect } from 'vitest';
import { screenshot, type RenderOptions } from './index.ts';
import { claimScreenshot, matchScreenshot } from './screenshots.ts';

interface ScreenshotOptions extends RenderOptions {
	/** Maximum difference per RGB channel, in 8-bit levels. Defaults to exact matching. */
	rgbTolerance?: number;
}

async function finalScreen(recording: Recording): Promise<ScreenSnapshot> {
	const frames = replayRecording(recording);
	let result = await frames.next();
	while (!result.done) result = await frames.next();
	return result.value;
}

expect.extend({
	async toMatchScreenshot(
		received: ScreenReader | Recording,
		name: string,
		options?: ScreenshotOptions,
	) {
		if (this.isNot) throw new InvalidOptionsError('Screenshot assertions cannot be negated');
		if (!this.testPath) throw new InvalidOptionsError('Screenshot assertions require a test file');
		if (!received || typeof received !== 'object')
			throw new InvalidOptionsError('Pass a live screen or a Ghostwright recording');
		let recording: Recording;
		let frame: ScreenSnapshot | undefined;
		if ('current' in received && typeof received.current === 'function') {
			recording = recordingFor(received);
			frame = received.current();
		} else if ('version' in received && received.version === 1 && Array.isArray(received.events)) {
			recording = received;
		} else {
			throw new InvalidOptionsError('Pass a live screen or a Ghostwright recording');
		}
		claimScreenshot(name, { state: this.snapshotState, task: this.task });
		const actual = await screenshot(recording, options);
		const failure = await matchScreenshot({
			testPath: this.testPath,
			name,
			update: this.snapshotState.snapshotUpdateState,
			recording,
			actual,
			rgbTolerance: options?.rgbTolerance,
			pointer: options?.pointer
				? {
						frame: frame ?? (() => finalScreen(recording)),
						withoutPointer: () => screenshot(recording, { pixelRatio: options.pixelRatio }),
					}
				: undefined,
		});
		return { pass: !failure, message: () => failure ?? 'Screenshots match' };
	},
});

declare module 'vitest' {
	interface Assertion<T> {
		/** Compare a live screen or saved recording to a platform-specific Ghostty PNG. */
		toMatchScreenshot(name: string, options?: ScreenshotOptions): Promise<void>;
	}
}
