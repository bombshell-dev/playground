import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Point, Recording } from 'ghostwright';

const run = promisify(execFile);

/** Render a trusted Ghostwright recording in a private Kitty window. */
export async function screenshot(recording: Recording): Promise<Buffer> {
	let pointer: Point | undefined;
	let view = recording.viewport;
	const frames: ReplayFrame[] = [];
	let output: Buffer[] = [];
	function flush(): void {
		frames.push({
			columns: view.columns,
			rows: view.rows,
			data: Buffer.concat(output).toString('base64'),
		});
		output = [];
	}
	for (const event of recording.events) {
		if (event.kind === 'output') output.push(Buffer.from(event.base64, 'base64'));
		if ('column' in event) pointer = { column: event.column, row: event.row };
		if (event.kind === 'resize') {
			flush();
			view = event.viewport;
			if (pointer && (pointer.column >= view.columns || pointer.row >= view.rows))
				pointer = undefined;
		}
	}
	flush();
	return capture(frames, pointer);
}

export interface ReplayFrame {
	columns: number;
	rows: number;
	data: string;
}

async function capture(frames: ReplayFrame[], pointer?: Point): Promise<Buffer> {
	const dir = await mkdtemp(`${tmpdir()}/ghostwright-kitty-`);
	const { columns, rows } = frames[0]!;
	const helper = fileURLToPath(new URL('./capture.ts', import.meta.url));
	const options = [
		'linux_display_server=x11',
		'remember_window_size=no',
		`initial_window_width=${columns}c`,
		`initial_window_height=${rows}c`,
		'font_size=18',
		'window_padding_width=12',
		'show_hyperlink_targets=always',
		'hyperlink_target_position=bottom',
		'background=#101820',
		'foreground=#f3f4f6',
	];
	try {
		await writeFile(`${dir}/request.json`, JSON.stringify({ frames, pointer }));
		await run(
			'xvfb-run',
			[
				'-a',
				'-s',
				'-screen 0 2560x1600x24 -dpi 96',
				'timeout',
				'-k',
				'2',
				'10',
				'kitty',
				'--config',
				'NONE',
				...options.flatMap((option) => ['-o', option]),
				process.execPath,
				'--no-warnings',
				'--experimental-strip-types',
				helper,
				dir,
			],
			{ env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1' } },
		);
		const failure = await readFile(`${dir}/error.txt`, 'utf8').catch(() => undefined);
		assert(!failure, failure);
		return await readFile(`${dir}/screen.png`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
