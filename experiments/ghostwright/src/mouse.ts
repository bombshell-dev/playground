import { CoordinateRangeError } from './errors.ts';
import { asLocator, type RegionLocator } from './locators.ts';
import type { ActionReceipt, HoverOptions, MouseOptions, Point, Rect } from './types.ts';
import type { RegionInspection } from './inspection.ts';

export type MouseTarget = (Point & { width?: never; height?: never }) | Rect | RegionLocator;
export interface DragOffset {
	readonly by: { readonly columns: number; readonly rows: number };
}
export type WheelDelta =
	| { deltaRows: number; deltaColumns?: number }
	| { deltaRows?: number; deltaColumns: number };
export type PointMouse = {
	move(point: Point, options?: HoverOptions): Promise<ActionReceipt>;
	down(point: Point, options?: MouseOptions): Promise<ActionReceipt>;
	up(point: Point, options?: MouseOptions): Promise<ActionReceipt>;
	click(point: Point, options?: MouseOptions): Promise<ActionReceipt>;
	doubleClick(point: Point, options?: MouseOptions): Promise<ActionReceipt>;
	drag(start: Point, end: Point, options?: MouseOptions): Promise<ActionReceipt>;
	wheel(target: Point, delta: WheelDelta): Promise<ActionReceipt>;
};
/**
 * Points target one cell. Rectangles and locators target the center of their
 * visible cells, rounding toward the top left. The app controls mouse reporting.
 */
export interface LocatedMouse {
	hover(target: MouseTarget, options?: HoverOptions): Promise<ActionReceipt>;
	down(target: MouseTarget, options?: MouseOptions): Promise<ActionReceipt>;
	up(target: MouseTarget, options?: MouseOptions): Promise<ActionReceipt>;
	click(target: MouseTarget, options?: MouseOptions): Promise<ActionReceipt>;
	doubleClick(target: MouseTarget, options?: MouseOptions): Promise<ActionReceipt>;
	/** Resolve both targets before button-down. The destination can also be a signed offset. */
	drag(
		start: MouseTarget,
		destination: MouseTarget | DragOffset,
		options?: MouseOptions,
	): Promise<ActionReceipt>;
	/** Positive rows scroll down. Positive columns scroll right. */
	wheel(target: MouseTarget, delta: WheelDelta): Promise<ActionReceipt>;
}

/** Resolve a recipe once per action. Input encoding remains owned by the terminal. */
export function locatedMouse(
	mouse: PointMouse,
	resolveTarget: (locator: RegionLocator) => Promise<RegionInspection>,
): LocatedMouse {
	const point = async (target: MouseTarget): Promise<Point> => {
		if (!('resolve' in target)) {
			if (target.width === undefined && target.height === undefined) return target;
			if (target.width === 0 || target.height === 0)
				throw new CoordinateRangeError('A mouse target must contain at least one cell');
		}
		const region = await resolveTarget(asLocator(target));
		const bounds = region.visibleBounds!;
		return {
			column: bounds.column + Math.floor((bounds.width - 1) / 2),
			row: bounds.row + Math.floor((bounds.height - 1) / 2),
		};
	};
	return Object.freeze<LocatedMouse>({
		hover: async (target, options) => mouse.move(await point(target), options),
		down: async (target, options) => mouse.down(await point(target), options),
		up: async (target, options) => mouse.up(await point(target), options),
		click: async (target, options) => mouse.click(await point(target), options),
		doubleClick: async (target, options) => mouse.doubleClick(await point(target), options),
		drag: async (target, destination, options) => {
			const start = await point(target);
			const end =
				'by' in destination
					? { column: start.column + destination.by.columns, row: start.row + destination.by.rows }
					: await point(destination);
			// Both endpoints are fixed before sending button-down.
			return mouse.drag(start, end, options);
		},
		wheel: async (target, delta) => mouse.wheel(await point(target), delta),
	});
}
