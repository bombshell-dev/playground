import { InvalidOptionsError } from './errors.ts';
import type { ScreenCell, ScreenReader, ScreenSnapshot, TerminalColor } from './types.ts';

export interface SnapshotAssertions<R = void> {
	/** Snapshot the viewport, visible text, cell attributes, cursor and pointer shape. */
	toMatchScreenSnapshot(hint?: string): R;
	/** Snapshot visible text and indentation, omitting right padding and blank rows at the end. */
	toMatchTextSnapshot(hint?: string): R;
}

function readScreen(received: unknown): ScreenSnapshot {
	const reader = received as Partial<ScreenReader> | null;
	const frame = (
		typeof reader?.current === 'function' ? reader.current() : received
	) as Partial<ScreenSnapshot> | null;
	if (!frame?.viewport || !frame.cursor || !frame.pointer || !Array.isArray(frame.lines))
		throw new InvalidOptionsError('Expected a Ghostwright screen or screen.current() snapshot');
	return frame as ScreenSnapshot;
}

// ScreenLine.text already masks concealed content and skips wide-cell continuations.
function rows(screen: ScreenSnapshot): string[] {
	const text = screen.lines.map((line) => line.text.replace(/ +$/, ''));
	while (text.at(-1) === '') text.pop();
	return text;
}

export function formatTextSnapshot(received: unknown): string {
	return rows(readScreen(received)).join('\n');
}

function color(value: Exclude<TerminalColor, { kind: 'default' }>): string {
	if (value.kind === 'palette') return `palette:${value.index}`;
	return (
		'#' + [value.red, value.green, value.blue].map((n) => n.toString(16).padStart(2, '0')).join('')
	);
}

function attributes(cell: ScreenCell): string {
	const { style } = cell;
	const parts: string[] = [];
	if (cell.width === 2) parts.push('wide');
	if (cell.selected) parts.push('selected');
	for (const flag of [
		'bold',
		'italic',
		'faint',
		'blink',
		'inverse',
		'invisible',
		'strikethrough',
		'overline',
	] as const)
		if (style[flag]) parts.push(flag);
	if (style.underline) parts.push(`underline=${style.underline}`);
	if (style.foreground.kind !== 'default') parts.push(`fg=${color(style.foreground)}`);
	if (style.background.kind !== 'default') parts.push(`bg=${color(style.background)}`);
	if (style.underlineColor && style.underlineColor.kind !== 'default')
		parts.push(`underlineColor=${color(style.underlineColor)}`);
	if (cell.hyperlink) parts.push(`href=${JSON.stringify(cell.hyperlink)}`);
	return parts.join(' ');
}

/** Keep the picture contiguous. Attribute ranges use inclusive terminal columns, never string offsets. */
function annotations(screen: ScreenSnapshot): string[] {
	const result: string[] = [];
	for (const { row, cells, wrapped } of screen.lines) {
		if (wrapped) result.push(`${row} wrapped`);
		let start = 0;
		let previous = '';
		function flush(end: number): void {
			if (!previous) return;
			const range = start === end ? String(start) : `${start}-${end}`;
			result.push(`${row}:${range} ${previous}`);
		}
		for (const cell of cells) {
			if (cell.continuation) continue;
			const current = attributes(cell);
			if (current === previous) continue;
			flush(cell.column - 1);
			start = cell.column;
			previous = current;
		}
		flush(cells.length - 1);
	}
	return result;
}

export function formatScreenSnapshot(received: unknown): string {
	const frame = readScreen(received);
	const { viewport, cursor, pointer } = frame;
	const caret = cursor.visible
		? `${cursor.blinking ? 'blinking ' : ''}${cursor.shape} at ${cursor.row}:${cursor.column}`
		: 'hidden';
	const header = `${viewport.columns}×${viewport.rows}  cursor=${caret}  pointer=${pointer.shape}`;
	const lines = rows(frame);
	const digits = String(lines.length - 1).length;
	const picture = lines
		.map((text, row) => `${String(row).padStart(digits)} │${text ? ' ' + text : ''}`)
		.join('\n');
	return [header, picture, annotations(frame).join('\n')].filter(Boolean).join('\n\n');
}
