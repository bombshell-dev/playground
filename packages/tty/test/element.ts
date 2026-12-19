import type { RenderResult } from '@bomb.sh/tty';
import { regionLocator, type RegionLocator } from 'ghostwright';
import { assert } from 'vitest';

export function element(frame: RenderResult, id: string): RegionLocator {
	const info = frame.info.get(id);
	assert.isDefined(info, `Missing TTY element "${id}"`);
	const { x, y, width, height } = info.bounds;
	const column = firstCell(x);
	const row = firstCell(y);
	return regionLocator({
		column,
		row,
		width: firstCell(x + width) - column,
		height: firstCell(y + height) - row,
	});
}

// TTY covers a cell when its center lies inside the box (renderer spec §7.11).
function firstCell(edge: number): number {
	return Math.ceil(edge - 0.5);
}
