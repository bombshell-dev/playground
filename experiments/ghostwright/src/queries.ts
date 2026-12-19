import { CoordinateRangeError, GhostwrightError, InvalidOptionsError } from './errors.ts';
import { describeBounds, uniqueRegion } from './diagnostics.ts';
import { defineScreenLocator, type RegionLocator } from './locators.ts';
import type { Observation } from './observations.ts';
import type { RegionInspection } from './inspection.ts';
import type { TextLocatorOptions } from './types.ts';
import type { WaitFor, WaitForOptions } from './wait-for.ts';
import { findText } from './terminal/text.ts';

/** A pure text recipe. UTF-16 string offsets never become terminal coordinates. */
export function textLocator(text: string, options: TextLocatorOptions = {}): RegionLocator {
	if (!text.length) throw new InvalidOptionsError('Text queries require nonempty text');
	const { exact, style, within } = structuredClone({
		exact: options.exact,
		style: options.style,
		within: options.within,
	});
	const source = [
		`${exact ? 'exact text' : 'text'} ${JSON.stringify(text)}`,
		within && `within ${describeBounds(within)}`,
		style && `with style ${JSON.stringify(style)}`,
	]
		.filter(Boolean)
		.join(' ');
	return defineScreenLocator(source, (screen) => {
		if (within) {
			const { column, row, width, height } = within;
			if (
				![column, row, width, height].every(Number.isSafeInteger) ||
				column < 0 ||
				row < 0 ||
				width <= 0 ||
				height <= 0 ||
				column + width > screen.viewport.columns ||
				row + height > screen.viewport.rows
			)
				throw new CoordinateRangeError('Text search rectangle must be inside the viewport');
		}
		return findText(screen, { text, exact, style, within });
	});
}

export interface QueryContext {
	diagnostics(): string;
	current(locator: RegionLocator): Observation | undefined;
	waitFor: WaitFor;
}
export type TextQueryOptions = TextLocatorOptions & WaitForOptions;

type Readers = Pick<ScreenQueries, 'getBy' | 'queryBy' | 'getAllBy' | 'queryAllBy'>;

function readers(context: QueryContext, diagnostics: () => string): Readers {
	const queryAllBy = (locator: RegionLocator): readonly RegionInspection[] => {
		const observation = context.current(locator);
		if (!observation)
			throw new GhostwrightError({
				code: 'GW_QUERY_UNAVAILABLE',
				message: `No current observation for ${locator.source}; wait for a description paired with the current screen${diagnostics()}`,
			});
		const matches = locator.resolve(observation);
		return Object.isFrozen(matches) ? matches : Object.freeze([...matches]);
	};
	const queryBy = (locator: RegionLocator): RegionInspection | null =>
		uniqueRegion({ source: locator.source, diagnostics }, queryAllBy(locator)) ?? null;
	const missing = (locator: RegionLocator): never => {
		throw new GhostwrightError({
			code: 'GW_QUERY_MISSING',
			message: `No region matched ${locator.source}${diagnostics()}`,
		});
	};
	const getBy = (locator: RegionLocator): RegionInspection => queryBy(locator) ?? missing(locator);
	const getAllBy = (locator: RegionLocator): readonly RegionInspection[] => {
		const matches = queryAllBy(locator);
		return matches.length ? matches : missing(locator);
	};
	return { getBy, queryBy, getAllBy, queryAllBy };
}

/** Every query family resolves through the same cardinality and waiting rules. */
export function createQueries(context: QueryContext): ScreenQueries {
	const { getBy, queryBy, getAllBy, queryAllBy } = readers(
		context,
		() => `\n${context.diagnostics()}`,
	);
	// waitFor adds the final screen once. Avoid formatting the grid on every retry.
	const retry = readers(context, () => '');
	const findBy = (locator: RegionLocator, options?: WaitForOptions): Promise<RegionInspection> =>
		context.waitFor(() => retry.getBy(locator), options);
	const findAllBy = (
		locator: RegionLocator,
		options?: WaitForOptions,
	): Promise<readonly RegionInspection[]> =>
		context.waitFor(() => retry.getAllBy(locator), options);
	return Object.freeze({
		getBy,
		queryBy,
		findBy,
		getAllBy,
		queryAllBy,
		findAllBy,
		getByText: (text: string, options?: TextLocatorOptions) => getBy(textLocator(text, options)),
		queryByText: (text: string, options?: TextLocatorOptions) =>
			queryBy(textLocator(text, options)),
		getAllByText: (text: string, options?: TextLocatorOptions) =>
			getAllBy(textLocator(text, options)),
		queryAllByText: (text: string, options?: TextLocatorOptions) =>
			queryAllBy(textLocator(text, options)),
		findByText: async (text: string, options?: TextQueryOptions) =>
			findBy(textLocator(text, options), options),
		findAllByText: async (text: string, options?: TextQueryOptions) =>
			findAllBy(textLocator(text, options), options),
	});
}

/** Each result retains the cells from one observation. Query again to see new output. */
export interface ScreenQueries {
	/** Require a single match now. Throws on zero or multiple matches. */
	getBy(locator: RegionLocator): RegionInspection;
	/** Return one match or null. Throws on multiple matches. */
	queryBy(locator: RegionLocator): RegionInspection | null;
	/** Require at least one match now. */
	getAllBy(locator: RegionLocator): readonly RegionInspection[];
	/** Return all current matches, including an empty list. */
	queryAllBy(locator: RegionLocator): readonly RegionInspection[];
	/** Wait until exactly one region matches. */
	findBy(locator: RegionLocator, options?: WaitForOptions): Promise<RegionInspection>;
	/** Wait until at least one region matches. */
	findAllBy(locator: RegionLocator, options?: WaitForOptions): Promise<readonly RegionInspection[]>;
	/** Require a single match now. Throws on zero or multiple matches. */
	getByText(text: string, options?: TextLocatorOptions): RegionInspection;
	/** Return one match or null. Throws on multiple matches. */
	queryByText(text: string, options?: TextLocatorOptions): RegionInspection | null;
	/** Require at least one match now. */
	getAllByText(text: string, options?: TextLocatorOptions): readonly RegionInspection[];
	/** Return all current matches, including an empty list. */
	queryAllByText(text: string, options?: TextLocatorOptions): readonly RegionInspection[];
	/** Wait until exactly one region matches. */
	findByText(text: string, options?: TextQueryOptions): Promise<RegionInspection>;
	/** Wait until at least one region matches. */
	findAllByText(text: string, options?: TextQueryOptions): Promise<readonly RegionInspection[]>;
}
