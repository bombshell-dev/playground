import { describeBounds, uniqueRegion } from './diagnostics.ts';
import { InvalidOptionsError } from './errors.ts';
import { RegionInspection, validateBounds } from './inspection.ts';
import { extensionAt, type Observation } from './observations.ts';
import type { Rect, ScreenSnapshot } from './types.ts';
import type { Matcher } from './matchers.ts';
import type { Condition } from './conditions.ts';

/** Immutable query data and a pure resolver. No session, tasks, or cached geometry. */
export interface RegionLocator {
	readonly source: string;
	readonly extensionId?: string;
	accepts(observation: Observation): boolean;
	resolve(observation: Observation): readonly RegionInspection[];
	nth(index: number): RegionLocator;
	/** Resolve children from each parent in the same observation. Return absolute
	 * terminal bounds; this does not impose containment or clip to the parent. */
	derive(source: string, resolve: (parent: RegionInspection) => readonly Rect[]): RegionLocator;
	satisfies(matcher: Matcher): Condition;
}
// oxlint-disable-next-line bombshell-dev/max-params -- immutable identity and pure resolution function
function query(
	source: string,
	extensionId: string | undefined,
	resolve: (observation: Observation) => readonly Rect[],
): RegionLocator {
	const locator: RegionLocator = {
		source,
		extensionId,
		accepts: (o) => extensionId === undefined || extensionAt(o, extensionId) !== undefined,
		resolve(observation) {
			return Object.freeze(
				resolve(observation).map((bounds) => new RegionInspection(observation.screen, bounds)),
			);
		},
		nth(index) {
			if (!Number.isSafeInteger(index) || index < 0)
				throw new InvalidOptionsError('Locator index must be nonnegative');
			return query(`${source}.nth(${index})`, extensionId, (o) => {
				const bounds = resolve(o)[index];
				return bounds ? [bounds] : [];
			});
		},
		derive(childSource, resolveChild) {
			return query(`${source} >> ${childSource}`, extensionId, (observation) =>
				locator.resolve(observation).flatMap((parent) => resolveChild(parent)),
			);
		},
		satisfies(matcher) {
			return Object.freeze({
				create: () => ({
					observe: (o: Observation) => {
						// Carried evidence can be inspected, but cannot advance a transition.
						if ((o.kind === 'screen' ? undefined : o.extensionId) !== extensionId) return false;
						const region = uniqueRegion(locator, locator.resolve(o));
						return !!region && matcher(region).pass;
					},
				}),
			});
		},
	};
	return Object.freeze(locator);
}
/** Map one extension’s description to absolute regions in the paired terminal grid. */
// oxlint-disable-next-line bombshell-dev/max-params -- immutable identity and pure resolution function
export function defineLocator<T>(
	extensionId: string,
	source: string,
	resolve: (description: T) => readonly Rect[],
): RegionLocator {
	return query(source, extensionId, (o) => {
		const evidence = extensionAt(o, extensionId);
		if (evidence?.kind === 'extension-error') throw evidence.error;
		return evidence ? resolve(evidence.description as T) : [];
	});
}
/** Resolve regions from terminal evidence alone, without an OSC description. */
export function defineScreenLocator(
	source: string,
	resolve: (screen: ScreenSnapshot) => readonly Rect[],
): RegionLocator {
	return query(source, undefined, (observation) => resolve(observation.screen));
}

/** Share the observation and timeout logic for fixed bounds and dynamic queries. */
export function asLocator(target: Rect | RegionLocator): RegionLocator {
	if ('resolve' in target) return target;
	validateBounds(target);
	const { column, row, width, height } = target;
	const bounds = Object.freeze({ column, row, width, height });
	return defineScreenLocator(describeBounds(bounds), () => [bounds]);
}
