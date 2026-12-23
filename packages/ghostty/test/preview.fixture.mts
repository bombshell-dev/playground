// Copied outside the workspace by pack-preview.sh to exercise both installed archives.
import { createRecorder, createTerminal, streams } from 'ghostwright';
import { ghostty, screenshot } from '@ghostwright/ghostty';
// oxlint-disable-next-line import/no-unassigned-import -- Register the packaged screenshot matcher.
import '@ghostwright/ghostty/vitest';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';

test('a Kitty image is visible before the first resize', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [recorder],
		viewport: { columns: 4, rows: 2 },
	});
	const red = Buffer.from([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]);
	terminal.appIO.output.write(
		`\x1b[?25l\x1b_Ga=T,f=24,s=2,v=2,X=4,Y=3;${red.toString('base64')}\x1b\\`,
	);
	const recording = recorder.snapshot();
	const png = await screenshot(recording);
	const { data } = PNG.sync.read(png);
	let count = 0;
	for (let i = 0; i < data.length; i += 4) {
		if (data.readUInt32BE(i) === 0xff0000ff) count++;
	}
	expect(count).toBe(4);
	const replay = await ghostty({ pixelRatio: 1 })(recording);
	expect(replay.images).toEqual([png]);
	await expect(terminal.screen).toMatchScreenshot('card');
});
