// Copied outside the workspace by pack-preview.sh to exercise both installed archives.
import { createRecorder, createTerminal, streams } from 'ghostwright';
import { ghostty, screenshot } from '@ghostwright/ghostty';
// oxlint-disable-next-line import/no-unassigned-import -- Register the packaged screenshot matcher.
import '@ghostwright/ghostty/vitest';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';

const noMetal = process.platform === 'darwin' && process.env.GHOSTWRIGHT_EXPECT_NO_METAL === '1';

test.runIf(noMetal)('the packaged renderer reports a missing Metal device', async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({ transport: streams(), extensions: [recorder] });
	terminal.appIO.output.write('hello');
	await expect(screenshot(recorder.snapshot())).rejects.toMatchObject({
		code: 'GW_RENDER_FAILED',
		message: expect.stringContaining('Ghostty replay failed: NoMetalDevice'),
	});
});

test.skipIf(noMetal)('a Kitty image is visible before the first resize', async () => {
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
	// The Metal path converts an 8-bit Display P3 surface back to sRGB.
	const tolerance = process.platform === 'darwin' ? 8 : 0;
	let count = 0;
	for (let i = 0; i < data.length; i += 4) {
		if (
			data[i] >= 255 - tolerance &&
			data[i + 1] <= tolerance &&
			data[i + 2] <= tolerance &&
			data[i + 3] === 255
		)
			count++;
	}
	expect(count).toBe(4);
	const replay = await ghostty({ pixelRatio: 1 })(recording);
	expect(replay.images).toEqual([png]);
	await expect(terminal.screen).toMatchScreenshot('card');
});
