import type { Operation } from 'effection';
import { animate as animateOperation } from '../src/effection/index.ts';
import {
	animate,
	captureProgram,
	type ActionReceipt,
	type AsyncExecution,
	type Capture,
	type CaptureOptions,
	type EffectionTerminal,
	type KeyboardMiddleware,
	type TerminalProgram,
} from '../src/index.ts';

declare const asyncTerminal: AsyncExecution;
declare const nativeTerminal: EffectionTerminal;
declare const options: CaptureOptions;

const program: TerminalProgram<ActionReceipt> = function* ({ keyboard }) {
	// @ts-expect-error Raw input accepts bytes, not strings.
	yield* keyboard.write('hello');
	return yield* keyboard.press('Enter');
};
const asyncResult: Promise<ActionReceipt> = asyncTerminal.execute(program);
const nativeResult: Operation<ActionReceipt> = nativeTerminal.execute(program);
const recorded: Promise<Capture> = asyncTerminal.execute(captureProgram(options, program));
// @ts-expect-error Capturing returns evidence, not the continuation's return value.
const receipt: Promise<ActionReceipt> = asyncTerminal.execute(captureProgram(options, program));
const middleware: KeyboardMiddleware = {
	*press(args, next) {
		// @ts-expect-error The continuation preserves the key argument type.
		yield* next(42);
		const result: ActionReceipt = yield* next(...args);
		return result;
	},
	// @ts-expect-error Middleware must preserve the action receipt result type.
	*write(args, next) {
		yield* next(...args);
		return 'written';
	},
};
void [asyncResult, nativeResult, recorded, receipt, middleware];

const clip = captureProgram(function* ({ frame }) {
	const result: ActionReceipt = yield* frame(0, program);
	// @ts-expect-error A keyboard receipt is not a string.
	const text: string = result;
	void text;
	return result;
});
const asyncClip: Promise<Capture<ActionReceipt>> = asyncTerminal.execute(clip);
const nativeClip: Operation<Capture<ActionReceipt>> = nativeTerminal.execute(clip);
const saved: Promise<Capture<string>> = asyncTerminal.capture(async ({ frame }) => {
	return frame(125, async ({ keyboard, screen }) => {
		await keyboard.press('Enter');
		return (await screen.findByText('Saved')).text();
	});
});
void [asyncClip, nativeClip, saved];

const conditioned: Promise<Capture<ActionReceipt>> = asyncTerminal.execute(
	captureProgram(options, program),
);
const natural: Promise<Capture<string>> = asyncTerminal.capture(
	options,
	({ screen }) => screen.current().title,
);
const generated: Operation<Capture<ActionReceipt>> = nativeTerminal.capture(
	options,
	function* ({ keyboard }) {
		return yield* keyboard.press('Enter');
	},
);
const clock = { durationMs: 500, fps: 64 };
const generatedFrames: Operation<Capture<number[]>> = nativeTerminal.capture(
	animateOperation(clock, function* ({ screen }, { index }) {
		yield* screen.findByText('Save');
		return index;
	}),
);
const frames: Promise<Capture<number[]>> = asyncTerminal.capture(
	animate(clock, ({ screen }, { timeMs }) => {
		screen.getByText('Save');
		return timeMs;
	}),
);
void [conditioned, natural, generated, generatedFrames, frames];

const inputProgram = captureProgram({ input: 'bytes' }, function* ({ frame }) {
	return yield* frame(0, program);
});
const capturedInput: Promise<Capture<ActionReceipt>> = asyncTerminal.execute(inputProgram);
const rawAnimation: Promise<Capture<number[]>> = asyncTerminal.capture(
	{ input: 'bytes' },
	animate(clock, (_, tick) => tick.timeMs),
);
// @ts-expect-error Input bytes require an explicit policy.
asyncTerminal.capture({ input: true }, () => {});
void [capturedInput, rawAnimation];
