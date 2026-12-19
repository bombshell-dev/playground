import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { onTestFailed } from 'vitest';
import type {
	CellStyle,
	ScreenSnapshot,
	TerminalColor,
	TerminalExtensionDefinition,
} from 'ghostwright';

/** Render a small, fixed-size demo from the same terminal cells the test inspects. */
export function demoRecording(name: string): TerminalExtensionDefinition {
	return {
		id: 'playground.recording',
		setup({ current, onFrame }) {
			if (process.env.GHOSTWRIGHT_RECORD !== 'gif') return;
			const directory = '.ghostwright/recordings';
			const prefix = directory + '/' + name;
			// Vitest reports the outcome after the terminal has saved its replay.
			onTestFailed(async ({ task }) => {
				await mkdir(directory, { recursive: true });
				await writeFile(prefix + '.failed', task.name);
			});
			const { columns: width, rows: height } = current().viewport;
			const cast = [JSON.stringify({ version: 2, width, height })];
			let previous = '';
			const detach = onFrame((screen) => {
				if (screen.activeBuffer !== 'alternate' || !screen.lines.some((line) => line.text.trim()))
					return;
				const frame = snapshotAnsi(screen);
				if (frame === previous) return;
				previous = frame;
				// Give each redraw time on screen without slowing input or assertions.
				cast.push(JSON.stringify([(cast.length - 1) * 0.55, 'o', frame]));
			});
			return async () => {
				detach();
				// A retry must never inherit a previous attempt's result or preview.
				for (const suffix of ['.failed', '.cast', '.gif']) {
					await rm(prefix + suffix, { force: true });
				}
				assert(cast.length > 1, 'No visible demo frames were captured');
				await mkdir(directory, { recursive: true });
				await writeFile(prefix + '.cast', cast.join('\n') + '\n');
				await promisify(execFile)(
					'agg',
					[
						'--quiet',
						'--theme',
						'asciinema',
						'--font-size',
						'18',
						'--last-frame-duration',
						'1.5',
						prefix + '.cast',
						prefix + '.gif',
					],
					{ timeout: 45_000 },
				);
			};
		},
	};
}

/** Serialize cells without replaying application OSC, hyperlinks or graphics. */
function snapshotAnsi(screen: ScreenSnapshot): string {
	let result = '\x1b[?25l\x1b[0m\x1b[2J\x1b[?7l';
	for (const line of screen.lines) {
		let lastStyle = '';
		for (const cell of line.cells) {
			if (cell.continuation) continue;
			const style = sgr(cell.style);
			if (style !== lastStyle) {
				result += style;
				lastStyle = style;
			}
			// Explicit positions preserve wide/combining cell placement across renderers.
			result += `\x1b[${line.row + 1};${cell.column + 1}H${cell.text || ' '}`;
		}
	}
	const cursor = screen.cursor;
	const shape = cursor.shape === 'bar' ? 6 : cursor.shape === 'underline' ? 4 : 2;
	return `${result}\x1b[0m\x1b[${cursor.row + 1};${cursor.column + 1}H\x1b[${shape} q${cursor.visible ? '\x1b[?25h' : ''}`;
}

function sgr(style: CellStyle): string {
	const codes = [0];
	if (style.bold) codes.push(1);
	if (style.faint) codes.push(2);
	if (style.italic) codes.push(3);
	if (style.inverse) codes.push(7);
	if (style.invisible) codes.push(8);
	if (style.strikethrough) codes.push(9);
	if (style.overline) codes.push(53);
	const values = codes.map(String);
	if (style.underline) values.push(`4:${style.underline}`);
	values.push(color(style.foreground, 38), color(style.background, 48));
	if (style.underlineColor && style.underlineColor.kind !== 'default')
		values.push(color(style.underlineColor, 58));
	return `\x1b[${values.join(';')}m`;
}
function color(value: TerminalColor, channel: number): string {
	if (value.kind === 'default') return String(channel + 1);
	if (value.kind === 'palette') return `${channel};5;${value.index}`;
	return `${channel};2;${value.red};${value.green};${value.blue}`;
}
