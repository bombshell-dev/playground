import { expect, test } from 'bun:test';
import {
	createTerminal,
	defineScreenLocator,
	type Observation,
	type ScreenSnapshot,
	type RegionInspection,
	type Rect,
} from '../src/index.ts';

function observation(screen: ScreenSnapshot): Observation {
	return {
		kind: 'screen',
		extensions: {},
		screen,
		sequence: screen.sequence,
		timestamp: screen.timestamp,
	};
}

test('a screen locator re-resolves geometry while historical matches keep their own cells', async () => {
	const marks = defineScreenLocator('visible x cells', (screen) =>
		screen.lines.flatMap((line) =>
			line.cells
				.filter((cell) => cell.text === 'x' && !cell.style.invisible)
				.map((cell) => ({ column: cell.column, row: line.row, width: 1, height: 1 })),
		),
	);
	await using terminal = await createTerminal({ viewport: { columns: 20, rows: 4 } });
	terminal.appIO.output.write(Buffer.from('xAxB'));
	const before = observation(terminal.screen.current());
	terminal.appIO.output.write(Buffer.from('\x1b[2J\x1b[3;8HxC'));
	const after = observation(terminal.screen.current());

	expect(marks.resolve(before).map((region) => region.bounds.column)).toEqual([0, 2]);
	expect(marks.nth(1).resolve(before)[0]!.text()).toBe('x');
	expect(marks.resolve(after)[0]!.bounds).toEqual({ column: 7, row: 2, width: 1, height: 1 });
	expect(marks.resolve(before)[0]!.bounds.column).toBe(0);
	expect(marks.nth(1).resolve(after)).toEqual([]);

	// The resolver defines the relationship. Here the child is the next
	// cell, not a cell geometrically contained by its parent.
	const nextCell = (parent: RegionInspection): Rect[] => [
		{ ...parent.bounds, column: parent.bounds.column + 1 },
	];
	const letters = marks.derive('next cell', nextCell);
	expect(letters.resolve(before).map((region) => region.text())).toEqual(['A', 'B']);
	expect(letters.nth(1).resolve(before)[0]!.text()).toBe('B');
	expect(marks.nth(1).derive('next cell', nextCell).resolve(before)[0]!.text()).toBe('B');
	expect(letters.resolve(after).map((region) => region.text())).toEqual(['C']);
});

test('screen-derived geometry crosses the same validation boundary as described geometry', async () => {
	const invalid = defineScreenLocator('invalid region', () => [
		{ column: 0, row: 0, width: -1, height: 1 },
	]);
	await using terminal = await createTerminal({ viewport: { columns: 20, rows: 4 } });
	expect(() => invalid.resolve(observation(terminal.screen.current()))).toThrow(
		'Region requires integer coordinates and nonnegative dimensions',
	);
});
