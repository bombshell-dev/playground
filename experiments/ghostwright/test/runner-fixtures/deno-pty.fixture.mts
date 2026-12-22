import { expect } from 'jsr:@std/expect@1.0.17';
import { createTerminal } from 'ghostwright';

Deno.test('a private PTY delivers raw input and records a held frame', async () => {
	await using terminal = await createTerminal({
		viewport: { columns: 16, rows: 2 },
	});
	const { input, output } = terminal.appIO;
	input.setRawMode(true);
	input.once('data', (bytes: Uint8Array) => output.write(new TextDecoder().decode(bytes)));
	await terminal.keyboard.press('a');
	await terminal.screen.findByText('a');

	const clip = await terminal.capture(async ({ frame }) => {
		await frame(0, () => output.write('b'));
		await frame(16, () => {});
	});
	const [first, held] = clip.recording.frames!;
	expect(first.eventCount).toBe(held.eventCount);
	expect(terminal.screen.getByText('ab').text()).toBe('ab');
});

Deno.test('the installed application handle supports await and yield*', async () => {
	await using terminal = await createTerminal();
	const app = terminal.run<string, string>(
		async function* ({ output }) {
			output.write('Ready');
			const next = yield 'initial';
			output.write('\r' + next);
			yield 'complete';
		},
		{ manual: true },
	);

	expect(await app.ready).toBe('initial');
	await terminal.execute(function* () {
		expect(yield* app.next('Saved')).toBe('complete');
	});
	expect(terminal.screen.getByText('Saved').text()).toBe('Saved');
});
