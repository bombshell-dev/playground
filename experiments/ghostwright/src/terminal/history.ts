import type { TerminalBackend } from '../backend.ts';
import { CoordinateRangeError, HistoryChangedError } from '../errors.ts';
import type {
	AsyncHistoryReader,
	HistoryLine,
	HistoryMatch,
	HistoryQuery,
	HistoryRange,
	HistorySearchOptions,
} from '../types.ts';

/** Keep paginated scrollback reads on the same output generation. */
export function createHistoryReader(
	backend: TerminalBackend,
	source: { drain(): Promise<void>; generation(): number },
): AsyncHistoryReader {
	async function read(query: HistoryQuery = {}): Promise<HistoryRange> {
		const direction = query.direction ?? 'oldest-first',
			count = query.count ?? 200,
			start = query.start ?? 0;
		if (!Number.isSafeInteger(start) || start < 0)
			throw new CoordinateRangeError('history start must be nonnegative');
		if (!Number.isSafeInteger(count) || count <= 0 || count > 1000)
			throw new CoordinateRangeError('history count must be positive and no greater than 1000');
		await source.drain();
		const generation = String(source.generation());
		if (query.expectedGeneration !== undefined && query.expectedGeneration !== generation)
			throw new HistoryChangedError(
				`Terminal history changed (expected generation ${query.expectedGeneration}, current ${generation})`,
			);
		const predecessor = start > 0 ? backend.history(start - 1, 1)[0] : undefined;
		const rows = backend.history(start, count);
		let lines = rows.map((entry, offset) => {
			const line = entry.line;
			return Object.freeze({
				index: start + offset,
				text: line.text,
				wrapped: line.wrapped,
				wrapContinuation: offset > 0 ? rows[offset - 1].line.wrapped : !!predecessor?.line.wrapped,
				kittyVirtualPlaceholder: entry.kittyVirtualPlaceholder,
				cells: line.cells,
			} satisfies HistoryLine);
		});
		if (direction === 'newest-first') lines = lines.toReversed();
		return Object.freeze({
			generation,
			totalRows: backend.scrollbackRows(),
			start,
			direction,
			lines: Object.freeze(lines),
		});
	}
	async function findText(
		text: string,
		options: HistorySearchOptions = {},
	): Promise<readonly HistoryMatch[]> {
		if (!text.length) throw new CoordinateRangeError('history search text must be nonempty');
		const maxRows = options.maxRows ?? 1000,
			limit = options.limit ?? 20;
		if (!Number.isSafeInteger(maxRows) || maxRows <= 0 || maxRows > 10_000)
			throw new CoordinateRangeError('history maxRows must be positive and no greater than 10000');
		if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 1000)
			throw new CoordinateRangeError(
				'history result limit must be positive and no greater than 1000',
			);
		const start = options.start ?? 0;
		if (!Number.isSafeInteger(start) || start < 0)
			throw new CoordinateRangeError('history start must be nonnegative');
		let lines: HistoryLine[] = [];
		let generation = options.expectedGeneration;
		for (let offset = start; offset < start + maxRows; offset += 1000) {
			const page = await read({
				direction: 'oldest-first',
				start: offset,
				count: Math.min(1000, start + maxRows - offset),
				expectedGeneration: generation,
			});
			generation ??= page.generation;
			lines.push(...page.lines);
			if (page.lines.length < 1000) break;
		}
		if (options.direction === 'newest-first') lines = lines.toReversed();
		const results: HistoryMatch[] = [];
		for (const line of lines) {
			let textOffset = 0;
			const segments = line.cells
				.filter((cell) => !cell.continuation)
				.map((cell) => {
					const segmentStart = textOffset;
					textOffset += (cell.style.invisible ? ' ' : cell.text || ' ').length;
					return { cell, start: segmentStart, end: textOffset };
				});
			let matchAt = 0;
			while (results.length < limit && (matchAt = line.text.indexOf(text, matchAt)) >= 0) {
				const first = segments.find((segment) => matchAt < segment.end) ?? segments.at(-1);
				const last = segments.findLast((segment) => matchAt + text.length > segment.start) ?? first;
				const column = first?.cell.column ?? 0,
					endColumn = last ? last.cell.column + Math.max(1, last.cell.width) : column + 1;
				results.push(
					Object.freeze({
						lineIndex: line.index,
						text,
						range: {
							column,
							row: line.index,
							width: Math.max(1, endColumn - column),
							height: 1,
						},
						line,
					}),
				);
				matchAt += Math.max(1, text.length);
			}
			if (results.length === limit) break;
		}
		return Object.freeze(results);
	}
	return { read, findText };
}
