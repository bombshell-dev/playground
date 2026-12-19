// Runs inside Kitty's PTY. Its replies, mouse reports and focus events stay here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import type { Point } from 'ghostwright';
import type { ReplayFrame } from './index.ts';

const directory = process.argv[2]!;
const windowId = process.env.WINDOWID!;

function xdo(...args: string[]): string {
	return execFileSync('xdotool', args, { encoding: 'utf8' });
}

async function query(prompt: string, pattern: RegExp): Promise<RegExpMatchArray> {
	stdout.write(prompt);
	const signal = AbortSignal.timeout(2000);
	let reply = '';
	for (;;) {
		const [chunk] = await once(stdin, 'data', { signal });
		reply += chunk;
		const match = reply.match(pattern);
		if (match) return match;
	}
}

async function paint(frames: ReplayFrame[], pointer?: Point): Promise<void> {
	stdin.setRawMode(true);
	// Ask Kitty for cell size in pixels. X11 dimensions also include the window padding.
	const [, height, width] = await query('\x1b[16t', /\[6;(\d+);(\d+)t/);
	const cellWidth = Number(width);
	const cellHeight = Number(height);
	const geometry = xdo('getwindowgeometry', '--shell', windowId);
	const extraWidth = Number(geometry.match(/WIDTH=(\d+)/)![1]) - stdout.columns * cellWidth;
	const extraHeight = Number(geometry.match(/HEIGHT=(\d+)/)![1]) - stdout.rows * cellHeight;
	xdo('windowfocus', windowId, 'mousemove', '1', '1');
	for (const { columns, rows, data } of frames) {
		if (stdout.columns !== columns || stdout.rows !== rows) {
			const resized = once(stdout, 'resize', { signal: AbortSignal.timeout(2000) });
			xdo(
				'windowsize',
				'--sync',
				windowId,
				String(columns * cellWidth + extraWidth),
				String(rows * cellHeight + extraHeight),
			);
			await resized;
		}
		assert(stdout.columns === columns && stdout.rows === rows, 'Kitty viewport mismatch');
		stdout.write(Buffer.from(data, 'base64'));
		// Wait for the terminal to process these bytes before resizing or moving the mouse.
		await query('\x1b[5n', /\[0n/);
	}
	if (pointer && pointer.column < stdout.columns && pointer.row < stdout.rows) {
		const x = Math.floor(extraWidth / 2 + (pointer.column + 0.5) * cellWidth);
		const y = Math.floor(extraHeight / 2 + (pointer.row + 0.5) * cellHeight);
		xdo('mousemove', '--sync', '--window', windowId, String(x), String(y));
	}
	const pixels = `${stdout.columns * cellWidth + extraWidth}x${stdout.rows * cellHeight + extraHeight}`;
	execFileSync('ffmpeg', [
		'-nostdin',
		'-loglevel',
		'error',
		'-f',
		'x11grab',
		'-video_size',
		pixels,
		'-i',
		process.env.DISPLAY!,
		'-frames:v',
		'1',
		`${directory}/screen.png`,
	]);
}

try {
	const { frames, pointer } = JSON.parse(readFileSync(`${directory}/request.json`, 'utf8'));
	await paint(frames, pointer);
} catch (error) {
	writeFileSync(`${directory}/error.txt`, String(error));
} finally {
	stdin.pause();
}
