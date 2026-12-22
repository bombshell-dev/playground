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

test('Enter uses the new track width after a resize', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 20, rows: 1 } });
	const app = terminal.run(slider, { manual: true });
	await app.ready;

	await terminal.resize({ columns: 36, rows: 1 });
	await terminal.keyboard.press('Enter');

	await app.next(250);
	expect(terminal.screen.getByText('Save').bounds.column).toBe(0);
	await app.next(250);
	expect(terminal.screen.getByText('Save').bounds.column).toBe(16);
	await app.next(0);
	expect(terminal.screen.getByText('Save').bounds.column).toBe(32);
});

async function* slider({ input, output }: AppIO): AsyncGenerator<void, void, number | undefined> {
	const tty = await createTerm({ width: output.columns, height: output.rows });
	const parser = await createInput();

	let expanded = false;

	function draw(nextDeltaMs = 1000 / 64): boolean {
		const frame = tty.render(
			[
				open('track', {
					layout: {
						width: fixed(expanded ? output.columns : 4),
						height: fixed(1),
						alignX: 'right',
					},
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

	function resize(): void {
		tty.update([{ type: 'resize', width: output.columns, height: output.rows }]);
		// Resizing clears TTY's previous layout. Repaint it before the next transition.
		draw(0);
	}

	const wasRaw = input.isRaw;
	input.setRawMode(true);
	output.on('resize', resize);
	try {
		draw(0);
		let delta = yield;
		for await (const bytes of input.iterator({ destroyOnReturn: false })) {
			const { events } = parser.scan(bytes);
			if (!events.some((event) => event.type === 'keydown' && event.key === 'Enter')) continue;

			expanded = true;
			while (draw(delta)) delta = yield;
			yield;
			return;
		}
	} finally {
		output.off('resize', resize);
		input.setRawMode(wasRaw);
	}
}
