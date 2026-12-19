import { isDeepStrictEqual } from 'node:util';
import type {
	BackendScreen,
	KittyPlacementSnapshot,
	ScreenLine,
	ScreenRevision,
	ScreenSnapshot,
} from '../types.ts';

/** The initial screen is the origin of the session or recording clock. */
export function initialScreen(decoded: BackendScreen): ScreenSnapshot {
	return Object.freeze({ ...decoded, sequence: 0, timestamp: 0, lastVisualChangeAt: 0 });
}

interface Update {
	decoded: BackendScreen;
	cause: ScreenRevision['cause'];
	sequence: number;
	timestamp: number;
	sourceFrameSequence?: number;
}

// A hyperlink target or soft-wrap flag can change without repainting the row.
function repainted(before: ScreenLine | undefined, after: ScreenLine): boolean {
	if (!before || before.cells.length !== after.cells.length) return true;
	return after.cells.some((cell, index) => {
		const old = before.cells[index]!;
		return (
			cell.text !== old.text ||
			cell.width !== old.width ||
			cell.continuation !== old.continuation ||
			cell.selected !== old.selected ||
			!isDeepStrictEqual(cell.style, old.style)
		);
	});
}

function visiblePlacements(screen: BackendScreen): readonly KittyPlacementSnapshot[] {
	return screen.graphics.placements.filter((placement) => placement.viewport.visible);
}

/** Live sessions and trace replay share one definition of a revision and visual quiet. */
export function screenRevision(
	previous: ScreenSnapshot,
	{ decoded, sequence, cause, timestamp, sourceFrameSequence }: Update,
): ScreenRevision | undefined {
	const changedRows: number[] = [];
	const lines = decoded.lines.map((line, row) => {
		const old = previous.lines[row];
		if (old && isDeepStrictEqual(old, line)) return old;
		changedRows.push(row);
		return line;
	});
	const visualChange =
		previous.activeBuffer !== decoded.activeBuffer ||
		!isDeepStrictEqual(previous.viewport, decoded.viewport) ||
		!isDeepStrictEqual(previous.cursor, decoded.cursor) ||
		changedRows.some((row) => repainted(previous.lines[row], lines[row]!)) ||
		!isDeepStrictEqual(visiblePlacements(previous), visiblePlacements(decoded));

	if (
		!visualChange &&
		!changedRows.length &&
		// A mouse shape changes the host pointer without repainting terminal cells.
		previous.pointer.shape === decoded.pointer.shape &&
		previous.title === decoded.title &&
		previous.workingDirectory === decoded.workingDirectory &&
		isDeepStrictEqual(previous.modes, decoded.modes) &&
		isDeepStrictEqual(previous.graphics, decoded.graphics)
	)
		return;

	const snapshot = Object.freeze({
		...decoded,
		lines: Object.freeze(lines),
		sequence,
		timestamp,
		lastVisualChangeAt: visualChange ? timestamp : previous.lastVisualChangeAt,
	});
	return Object.freeze({
		sequence,
		timestamp,
		cause,
		sourceFrameSequence: cause === 'pty-output' ? sourceFrameSequence : undefined,
		changedRows: Object.freeze(changedRows),
		visualChange,
		snapshot,
	});
}
