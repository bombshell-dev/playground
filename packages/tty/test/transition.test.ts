import { close, createInput, createTerm, fixed, open, text } from '@bomb.sh/tty';
import { animate, createTerminal, type AppIO } from 'ghostwright';
import { test } from 'ghostwright/vitest';
import { expect } from 'vitest';

test('Enter slides Save to the end of the track', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 20, rows: 1 } });
	terminal.run(slider);
	await terminal.screen.findByText('Save');

	await terminal.keyboard.press('Enter');
	await terminal.waitFor(() => expect(terminal.screen.getByText('Save').bounds.column).toBe(16));
});

test('Enter slides Save halfway across the track in 250 ms', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 20, rows: 1 } });
	const app = terminal.run(slider, { manual: true });
	await app.ready;

	const slide = animate({ durationMs: 500, fps: 64 }, async ({ screen }, { nextDeltaMs }) => {
		await app.next(nextDeltaMs);
		return screen.getByText('Save').bounds.column;
	});

	const clip = await terminal.capture(async (scope) => {
		await scope.keyboard.press('Enter');
		return slide(scope);
	});

	expect(clip.value[0]).toBe(0);
	expect(clip.value[16]).toBe(8);
	expect(clip.value[32]).toBe(16);
});

async function* slider({ input, output }: AppIO): AsyncGenerator<void, void, number | undefined> {
	const tty = await createTerm({ width: output.columns, height: output.rows });
	const parser = await createInput();

	function draw(width: number, nextDeltaMs = 1000 / 64): boolean {
		const frame = tty.render(
			[
				open('track', {
					layout: { width: fixed(width), height: fixed(1), alignX: 'right' },
					transition: { duration: 0.5, easing: 'linear', properties: ['width'] },
				}),
				text('Save'),
				close(),
			],
			{ deltaTime: nextDeltaMs / 1000 },
		);
		output.write(frame.output.slice());
		return frame.animating;
	}

	const wasRaw = input.isRaw;
	input.setRawMode(true);
	try {
		draw(4, 0);
		let delta = yield;
		for await (const bytes of input.iterator({ destroyOnReturn: false })) {
			const { events } = parser.scan(bytes);
			if (!events.some((event) => event.type === 'keydown' && event.key === 'Enter')) continue;

			while (draw(output.columns, delta)) delta = yield;
			yield;
			return;
		}
	} finally {
		input.setRawMode(wasRaw);
	}
}
