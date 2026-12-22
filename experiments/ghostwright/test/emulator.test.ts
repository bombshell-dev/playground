import { expect, test } from 'bun:test';
import { createEmulator, replayRecording, type EmulatorExecution } from '../src/index.ts';

test('a renderer can inspect the styled cell immediately after writing bytes', async () => {
	await using emulator = await createEmulator({ viewport: { columns: 8, rows: 2 } });
	emulator.write('\x1b[1m');
	emulator.write(new TextEncoder().encode('Save'));
	expect(emulator.screen.getByText('Save', { style: { bold: true } }).text()).toBe('Save');
	expect('appIO' in emulator).toBe(false);
	expect('keyboard' in emulator).toBe(false);
});

test('resize and redraw replay without an application to answer VT queries', async () => {
	await using emulator = await createEmulator();
	const clip = await emulator.capture(async ({ frame, resize }) => {
		await frame(0, ({ write }) => write('Ready\x1b[6n'));
		await frame(16, async ({ write }) => {
			await resize({ columns: 12, rows: 2 });
			write('\rSaved');
		});
	});
	const events = await Array.fromAsync(replayRecording(clip.recording));
	expect(events.at(-1)?.screen.lines).toEqual(emulator.screen.current().lines);
	expect(emulator.screen.getByText('Saved').text()).toBe('Saved');
	expect(emulator.screen.current().viewport.columns).toBe(12);
});

test('a scoped writer expires when its capture finishes', async () => {
	await using emulator = await createEmulator();
	const clip = await emulator.capture(({ write }: EmulatorExecution) => write);
	expect(() => clip.value('Late')).toThrow();
	emulator.write('Still open');
	await emulator.close();
	expect(() => emulator.write('Closed')).toThrow();
});
