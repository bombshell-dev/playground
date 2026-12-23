import { expect as jestExpect } from '@jest/globals';
import type { Matchers } from 'expect';
import { expect as vitestExpect } from 'vitest';
// oxlint-disable-next-line import/no-unassigned-import -- Check the public matcher augmentation.
import 'ghostwright/jest';
import { test as fixtureTest } from 'ghostwright/vitest';
import { formatScreenSnapshot, formatTextSnapshot } from 'ghostwright/matchers';
import {
	type launchTerminal,
	settled,
	textLocator,
	textContains,
	type RegionInspection,
} from '../src/index.ts';
import { withTerminal } from '../src/effection/index.ts';
import type { Operation } from 'effection';

declare const terminal: Awaited<ReturnType<typeof launchTerminal>>;
const bounds = { column: 0, row: 0, width: 10, height: 1 };
const recipe = textLocator('ready');
void terminal.mouse.click({ column: 1, row: 0, width: 3, height: 2 });
void terminal.mouse.drag(bounds, recipe);
void settled(bounds);
// @ts-expect-error A rectangle requires both dimensions.
terminal.mouse.click({ column: 1, row: 0, width: 3 });
// @ts-expect-error Fixed coordinates are inspected with screen.region().
terminal.screen.getBy(bounds);
const match: RegionInspection = terminal.screen.getBy(recipe);
const region: RegionInspection = terminal.screen.region(bounds);
vitestExpect(terminal.screen.cell(0, 0)).toHaveStyle({ bold: true });
// @ts-expect-error An inspection is a snapshot, not a mouse target.
terminal.mouse.click(region);
const optional: RegionInspection | null = terminal.screen.queryBy(recipe);
const regions: readonly RegionInspection[] = terminal.screen.queryAllBy(recipe);
const pending: Promise<RegionInspection> = terminal.screen.findBy(recipe);
const value: Promise<number> = terminal.waitFor(async () => 42);
void [match, optional, regions, pending, value];
const jestMatchers: Matchers<void, RegionInspection> = jestExpect(region);
jestMatchers.toMatchRegion(textContains('ready'));
jestExpect(region).toContainText('ready');
jestExpect(terminal.screen).toMatchScreenSnapshot('ready');
jestExpect(terminal.screen.current()).toMatchTextSnapshot();
vitestExpect(terminal.screen).toMatchTextSnapshot('ready');
vitestExpect(terminal.screen.current()).toMatchScreenSnapshot();
// @ts-expect-error Snapshot hints must be strings.
jestExpect(terminal.screen).toMatchScreenSnapshot(123);
// @ts-expect-error Snapshot hints must be strings.
vitestExpect(terminal.screen).toMatchTextSnapshot(123);
vitestExpect(42).toSatisfy((number) => number > 0);
vitestExpect(region).toMatchRegion(textContains('ready'));
vitestExpect(region).toContainText('ready');
// @ts-expect-error Matcher arguments retain their types through runner integration.
jestExpect(region).toContainText(42);
// @ts-expect-error Matcher arguments retain their types through runner integration.
vitestExpect(region).toHaveEdgeStyle('center', {});
// @ts-expect-error Query results are evidence, not live recipes.
terminal.screen.findBy(region);
// @ts-expect-error Query arrays cannot be mutated.
regions.push(region);
// @ts-expect-error Query results do not own a disposable lifetime.
region[Symbol.asyncDispose]();
void terminal.mouse.hover(recipe, { super: true });
// @ts-expect-error Only display hover can carry Super/Command.
terminal.mouse.click(recipe, { super: true });
void terminal.mouse.drag(recipe, { by: { columns: 8, rows: 0 } });

void terminal.mouse.drag(recipe, recipe);
fixtureTest('in-process streams and formatter types', async ({ createTerminal }) => {
	const local = await createTerminal();
	local.appIO.output.write('Ready');
	const frames: string[] = [
		formatScreenSnapshot(local.screen),
		formatTextSnapshot(local.screen.current()),
	];
	void frames;
	// @ts-expect-error An in-process terminal has no child process.
	local.process.status();
});

const native: Operation<string> = withTerminal({ command: '/bin/sh' }, function* (ui) {
	yield* ui.mouse.drag(recipe, bounds);
	const cell: RegionInspection = ui.screen.cell(0, 0);
	const area: RegionInspection = ui.screen.region(cell.bounds);
	void area;
	const found: RegionInspection = yield* ui.screen.findBy(recipe);
	const count: number = yield* ui.waitFor(async () => 42);
	void count;
	return found.text();
});
void native;

// @ts-expect-error Hover accepts modifiers, buttons are for presses and drags.
terminal.mouse.hover(recipe, { button: 'right' });
// @ts-expect-error Scrollback is read through terminal.history.read().
terminal.screen.scrollback();
