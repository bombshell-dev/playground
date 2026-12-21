import { expect, test } from 'bun:test';
import { run } from 'effection';
import { animate, createTerminal, failedRecording } from '../src/index.ts';
import { animate as animateOperation, withTerminal } from '../src/effection/index.ts';
import { TerminalAssertionError } from '../src/errors.ts';

test('a reusable animation records every draw, including unchanged screens', async () => {
	const slide = animate({ durationMs: 500, fps: 64 }, ({ screen }, { timeMs }) => {
		return [screen.getByText('Save').bounds.column, timeMs];
	});

	await using t = await createTerminal();
	t.appIO.output.write('Save');
	const clip = await t.capture(slide);
	expect(clip.value).toHaveLength(33);
	expect(clip.value[0]).toEqual([0, 0]);
	expect(clip.value[16]).toEqual([0, 250]);
	expect(clip.value[32]).toEqual([0, 500]);
	expect(clip.recording.frames?.[8]).toEqual({ timestamp: 125, eventCount: 1 });
	expect(clip.recording.frames).toHaveLength(33);

	t.appIO.output.write('\r  Save');
	const again = await t.capture(slide);
	expect(again.value[0]).toEqual([2, 0]);
	expect(again.recording.frames?.[32]).toEqual({ timestamp: 500, eventCount: 2 });
});

test('an animation ends exactly on time even between ticks', async () => {
	await using t = await createTerminal();
	const slide = animate({ durationMs: 210, fps: 10 }, async (_, tick) => {
		t.appIO.output.write(String(tick.index));
		await Promise.resolve();
		return tick;
	});
	const clip = await t.capture(slide);
	expect(clip.value).toEqual([
		{ index: 0, timeMs: 0, deltaMs: 0, nextDeltaMs: 100 },
		{ index: 1, timeMs: 100, deltaMs: 100, nextDeltaMs: 100 },
		{ index: 2, timeMs: 200, deltaMs: 100, nextDeltaMs: 10 },
		{ index: 3, timeMs: 210, deltaMs: 10, nextDeltaMs: 0 },
	]);
	expect(t.screen.getByText('0123').text()).toBe('0123');
	expect(clip.recording.frames?.map((f) => f.timestamp)).toEqual([0, 100, 200, 210]);
});

test('zero duration draws once and invalid clocks fail before drawing', async () => {
	await using t = await createTerminal();
	const still = await t.capture(animate({ durationMs: 0, fps: 60 }, (_, tick) => tick.timeMs));
	expect(still.value).toEqual([0]);
	expect(() => animate({ durationMs: -1, fps: 60 }, () => {})).toThrow('durationMs');
	expect(() => animate({ durationMs: Infinity, fps: 60 }, () => {})).toThrow('durationMs');
	expect(() => animate({ durationMs: 500, fps: 0 }, () => {})).toThrow('fps');
	expect(() => animate({ durationMs: 500, fps: NaN }, () => {})).toThrow('fps');
	expect(() => animate({ durationMs: 1000, fps: 10000 }, () => {})).toThrow('frames');
});

test('the failing animation draw is the last frame in the evidence', async () => {
	await using t = await createTerminal();
	const failure = new TerminalAssertionError('bad seam');
	const slide = animate({ durationMs: 500, fps: 64 }, (_, { timeMs }) => {
		t.appIO.output.write('.');
		if (timeMs === 125) throw failure;
	});
	await expect(t.capture(slide)).rejects.toBe(failure);
	expect(failedRecording(failure)?.frames?.at(-1)).toEqual({ timestamp: 125, eventCount: 9 });
	expect(t.screen.current().lines[0]!.text.trim()).toBe('.........');
});

test('Effection draws yield scoped operations on the same clock', async () => {
	const animation = animateOperation({ durationMs: 210, fps: 10 }, function* ({ screen }, tick) {
		const ready = yield* screen.findByText('Ready');
		return [ready.text(), tick.timeMs];
	});
	await run(function* () {
		yield* withTerminal(
			{
				command: process.execPath,
				args: ['-e', "process.stdout.write('Ready');process.stdin.resume()"],
				trace: 'off',
			},
			function* (t) {
				const clip = yield* t.capture(animation);
				expect(clip.value).toEqual([
					['Ready', 0],
					['Ready', 100],
					['Ready', 200],
					['Ready', 210],
				]);
				expect(clip.recording.frames?.map((f) => f.timestamp)).toEqual([0, 100, 200, 210]);
			},
		);
	});
});
