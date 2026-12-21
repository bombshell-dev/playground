import { expect, test } from 'bun:test';
import { animate, createTerminal } from 'ghostwright';
import { renderRecordingHtml } from 'ghostwright/viewer';

test('the volume knob reaches the midpoint halfway through the slide', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 40, rows: 5 } });
	const durationMs = 500;
	const slide = animate({ durationMs, fps: 64 }, ({ screen }, { timeMs }) => {
		terminal.appIO.output.write(volume(timeMs / durationMs));
		return screen.getByText('●').bounds.column;
	});

	const clip = await terminal.capture(slide);
	expect(clip.value[0]).toBe(3);
	expect(clip.value[16]).toBe(19);
	expect(clip.value[32]).toBe(35);

	const html = await renderRecordingHtml(clip.recording, { title: 'Volume · 64 Hz' });
	await Bun.write('.ghostwright/examples/volume.html', html);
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
