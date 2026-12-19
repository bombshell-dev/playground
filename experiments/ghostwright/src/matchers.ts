import { findText } from './terminal/text.ts';
import { cellsMatchStyle } from './styles.ts';
import type { Edge, RegionInspection } from './inspection.ts';
import type { StyleQuery } from './types.ts';

export interface MatchResult {
	readonly pass: boolean;
	readonly expected: string;
	readonly actual: unknown;
	readonly details?: readonly MatchResult[];
}
export type Matcher = (actual: RegionInspection) => MatchResult;
export const textContains =
	(text: string): Matcher =>
	(actual) => ({
		pass: actual.text().includes(text),
		expected: `text containing ${JSON.stringify(text)}`,
		actual: actual.text(),
	});
export const cursorInside =
	(options: { visible?: boolean } = { visible: true }): Matcher =>
	(actual) => {
		const cursor = actual.cursor();
		return {
			pass: cursor.inside && (options.visible === undefined || cursor.visible === options.visible),
			expected: `cursor inside region${options.visible === undefined ? '' : `, visible=${options.visible}`}`,
			actual: cursor,
		};
	};
export const edgeHasStyle =
	(edge: Edge, style: StyleQuery): Matcher =>
	(actual) => {
		const region = actual.edge(edge),
			cells = region.cells();
		const complete =
			cells.length === region.bounds.width * region.bounds.height && cells.length > 0;
		return {
			pass: complete && cellsMatchStyle(cells, style),
			expected: `${edge} edge style ${JSON.stringify(style)}`,
			actual: cells.map((cell) => cell.style),
		};
	};
export const textHasStyle =
	(text: string, style: StyleQuery): Matcher =>
	(actual) => {
		const within = actual.visibleBounds;
		const pass = !!within && !!text && findText(actual.screen, { text, style, within }).length > 0;
		return {
			pass,
			expected: `${JSON.stringify(text)} with style ${JSON.stringify(style)}`,
			actual: actual.text(),
		};
	};
export const all =
	(...matchers: readonly Matcher[]): Matcher =>
	(actual) => {
		const details = matchers.map((matcher) => matcher(actual));
		return {
			pass: details.every((result) => result.pass),
			expected: details.map((result) => result.expected).join(' and '),
			actual: actual.text(),
			details,
		};
	};

// Each matcher definition retains its own argument tuple for runner integration.
export type MatcherDefinitions = Record<
	string,
	(actual: RegionInspection, ...args: never[]) => MatchResult
>;
/** Freeze local matcher definitions and preserve the arguments of each assertion. */
export function defineMatchers<const M extends MatcherDefinitions>(matchers: M): Readonly<M> {
	return Object.freeze({ ...matchers });
}
export const builtInMatchers = defineMatchers({
	toBeVisible: (actual: RegionInspection): MatchResult => ({
		pass: !!actual.visibleBounds && actual.cells().some((cell) => !cell.style.invisible),
		expected: 'a region with visible cells in the viewport',
		actual: actual.visibleBounds ?? null,
	}),
	toHaveStyle: (actual: RegionInspection, style: StyleQuery): MatchResult => {
		const cells = actual.cells();
		return {
			pass: cellsMatchStyle(cells, style),
			expected: `cell style ${JSON.stringify(style)}`,
			actual: cells.filter((cell) => !cell.continuation).map((cell) => cell.style),
		};
	},
	toContainText: (actual: RegionInspection, text: string) => textContains(text)(actual),
	toContainCursor: (actual: RegionInspection, options?: { visible?: boolean }) =>
		cursorInside(options)(actual),
	toHaveEdgeStyle: (actual: RegionInspection, edge: Edge, style: StyleQuery) =>
		edgeHasStyle(edge, style)(actual),
	toHaveTextStyle: (actual: RegionInspection, text: string, style: StyleQuery) =>
		textHasStyle(text, style)(actual),
	toMatchRegion: (actual: RegionInspection, matcher: Matcher) => matcher(actual),
});
