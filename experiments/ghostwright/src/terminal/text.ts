import type { Rect, ScreenCell, ScreenSnapshot, TextLocatorOptions } from '../types.ts';
import { cellsMatchStyle } from '../styles.ts';

/** Match visible text in physical terminal cells. */
export function findText(
	screen: ScreenSnapshot,
	{ text, within: bounds, exact, style }: TextLocatorOptions & { text: string },
): readonly Rect[] {
	const matches: Rect[] = [];
	for (const line of screen.lines) {
		if (bounds && (line.row < bounds.row || line.row >= bounds.row + bounds.height)) continue;
		const start = bounds?.column ?? 0;
		const end = bounds ? bounds.column + bounds.width : screen.viewport.columns;
		const segments: { start: number; end: number; cell: ScreenCell }[] = [];
		let row = '';
		for (const cell of line.cells.slice(start, end)) {
			if (cell.continuation || cell.column + cell.width > end) continue;
			const part = cell.style.invisible ? ' ' : cell.text || ' ';
			const offset = row.length;
			row += part;
			segments.push({ start: offset, end: row.length, cell });
		}
		const add = (from: number, to: number): void => {
			const cells = segments
				.filter((segment) => from < segment.end && to > segment.start)
				.map((segment) => segment.cell);
			if (style && !cellsMatchStyle(cells, style)) return;
			const first = cells[0];
			const last = cells.at(-1) ?? first;
			const column = first?.column ?? start;
			const right = last ? last.column + Math.max(1, last.width) : column + 1;
			matches.push({ column, row: line.row, width: Math.max(1, right - column), height: 1 });
		};
		if (exact) {
			const trimmed = row.replace(/ +$/g, '');
			if (trimmed === text) add(0, trimmed.length);
		} else {
			let at = 0;
			while (text.length && (at = row.indexOf(text, at)) >= 0) {
				add(at, at + text.length);
				at += text.length;
			}
		}
	}
	return Object.freeze(matches);
}
