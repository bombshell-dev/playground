import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { parseRecording } from 'ghostwright';
import { renderRecordingHtml } from 'ghostwright/viewer';
import { renderFrames, screenshot } from './index.ts';

const [input, output, flag, ...extra] = process.argv.slice(2);
assert(
	input &&
		output &&
		/\.(png|gif|html)$/.test(output) &&
		!extra.length &&
		(flag === undefined || flag === '--pointer' || flag === '--no-pointer'),
	'Usage: render <recording.json> <output.png|output.gif|output.html> [--pointer|--no-pointer]',
);
const pointer = flag ? flag === '--pointer' : output.endsWith('.gif');
const recording = parseRecording(await readFile(input, 'utf8'));
if (output.endsWith('.png')) {
	await writeFile(output, await screenshot(recording, { pointer }), { mode: 0o600 });
} else if (output.endsWith('.html')) {
	const frames = await renderFrames(recording, { pointer });
	const html = await renderRecordingHtml(recording, { images: frames.map(({ png }) => png) });
	await writeFile(output, html, { mode: 0o600 });
} else {
	const frames = await renderFrames(recording, { pointer });
	assert(frames.length, 'A GIF needs at least one event');
	const size = frames[0]!.png.subarray(16, 24);
	assert(
		frames.every(({ png }) => png.subarray(16, 24).equals(size)),
		'GIF export requires a fixed viewport',
	);
	// At review speed, holding the old shape over the new target for half a
	// second is misleading. Present a prompt response with the move or release.
	const images = frames.map(({ png }, i) => {
		if (recording.frames?.length) return png;
		const action = recording.events[i]!;
		const next = recording.events[i + 1];
		if (
			pointer &&
			(action.kind === 'move' || action.kind === 'up') &&
			next?.kind === 'output' &&
			next.timestamp - action.timestamp <= 1000 / 30
		)
			return frames[i + 1]!.png;
		return png;
	});
	const task = promisify(execFile)(
		'ffmpeg',
		[
			'-loglevel',
			'error',
			'-f',
			'image2pipe',
			'-framerate',
			'2',
			'-c:v',
			'png',
			'-i',
			'pipe:0',
			'-filter_complex',
			'split[a][b];[a]palettegen[p];[b][p]paletteuse',
			'-loop',
			'0',
			'-f',
			'gif',
			'pipe:1',
		],
		{ encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 30_000 },
	);
	task.child.stdin!.on('error', () => {}).end(Buffer.concat(images));
	const { stdout } = await task;
	await writeFile(output, stdout, { mode: 0o600 });
}
