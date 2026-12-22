import { expect, test } from 'bun:test';
import { animate, createEmulator, type EmulatorExecution } from 'ghostwright';

test('the volume knob reaches the midpoint halfway through the slide', async () => {
	await using terminal = await createEmulator({
		name: 'volume-slider',
		viewport: { columns: 40, rows: 5 },
		artifacts: { retention: 'on', history: 'latest' },
	});
	const durationMs = 500;
	const slide = animate(
		{ durationMs, fps: 64 },
		({ screen, write }: EmulatorExecution, { timeMs }) => {
			write(volume(timeMs / durationMs));
			return screen.getByText('●').bounds.column;
		},
	);

	const clip = await terminal.capture(slide);
	expect(clip.value[0]).toBe(3);
	expect(clip.value[16]).toBe(19);
	expect(clip.value[32]).toBe(35);

	expect(clip.artifactPath).toEndWith('latest');
});

function volume(fraction: number): string {
	const level = Math.round(32 * fraction);
	const percent = Math.round(100 * fraction);
	const filled = '━'.repeat(level);
	const empty = '━'.repeat(32 - level);
	return [
		'\x1b[?25l\x1b[H',
		`   \x1b[1mVolume\x1b[0m${String(percent).padStart(26)}%`,
		'',
		`   \x1b[38;2;68;223;197m${filled}●\x1b[38;2;76;83;108m${empty}\x1b[0m`,
	].join('\r\n');
}
