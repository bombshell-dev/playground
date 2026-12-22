import type { Operation } from 'effection';
import { createRunnerMatchers, type RunnerAssertions } from '../src/runner-matchers.ts';
import {
	createTerminal,
	pty,
	streams,
	defineMatchers,
	defineLocator,
	defineScreenLocator,
	textContains,
	type AsyncExecution,
	type InProcessTerminal,
	type Terminal,
	type RegionInspection,
	type EffectionTerminal,
} from '../src/index.ts';

declare const ui: AsyncExecution;
declare const native: EffectionTerminal;
const cursor = defineScreenLocator('cursor cell', (screen) => [
	{ ...screen.cursor, width: 1, height: 1 },
]);
void createTerminal({ transport: streams() });
void createTerminal({ transport: pty() });
const grid = { columns: 80, rows: 24 };
void createTerminal({ viewport: { ...grid, cellWidth: 9, cellHeight: 19 } });
void ui.resize({ widthPixels: 720, heightPixels: 456 });
void ui.resize({ widthPixels: 720, heightPixels: 456, cellWidth: 9, cellHeight: 19 });
const mixed = { ...grid, widthPixels: 720, heightPixels: 456 };
// @ts-expect-error A viewport chooses a grid or a pixel area.
void createTerminal({ viewport: mixed });
// @ts-expect-error A grid cannot also specify a pixel width.
void ui.resize({ ...grid, widthPixels: 720 });
// @ts-expect-error Pixel areas need both dimensions.
void ui.resize({ widthPixels: 720 });
// @ts-expect-error A transport must be constructed before passing it to a terminal.
void createTerminal({ transport: pty });
declare const local: InProcessTerminal;
declare const launched: Terminal;
ui.screen.getBy(cursor).cursor();
const closed: Promise<void>[] = [local.close(), launched.close()];
// @ts-expect-error Components have no process.
void local.process;
// @ts-expect-error App streams are grouped under appIO.
void local.stdin;
// @ts-expect-error The application loop belongs to the local connection.
void launched.run;
// @ts-expect-error Only the runner supplies expectations.
ui.expect(cursor);
// @ts-expect-error Text queries live on screen.
ui.getByText('ready');
// @ts-expect-error Adapters own selector syntax.
ui.screen.getBySelector('#name');
ui.mouse.hover(cursor);
// @ts-expect-error Pointer motion has one public operation for coordinates and locators.
ui.mouse.move(cursor);
ui.mouse.wheel(cursor, { deltaRows: -1 });
native.mouse.wheel({ column: 1, row: 2 }, { deltaColumns: 1 });
// @ts-expect-error Wheel uses the same target-first convention as other mouse actions.
ui.mouse.wheel({ column: 1, row: 2, deltaRows: 1 });
// @ts-expect-error Inspections do not own actions.
ui.screen.getBy(cursor).click();
// @ts-expect-error Only owned terminal handles can be closed.
ui.close();
void closed;
// @ts-expect-error A screen resolver returns regions synchronously, not pending work.
defineScreenLocator('async resolver', async () => []);
const field = defineLocator<{
	bounds: { column: number; row: number; width: number; height: number };
}>('test', 'field', (description) => [description.bounds]);
const definitions = defineMatchers({
	toShow(actual: RegionInspection, text: string) {
		return textContains(text)(actual);
	},
});
const matchers = createRunnerMatchers(definitions);
declare const assertion: RunnerAssertions<typeof definitions>;
const firstCell = field.derive('first cell', (parent) => [{ ...parent.bounds, width: 1 }]);
matchers.toShow.call({}, ui.screen.getBy(firstCell), 'h');
// @ts-expect-error Child resolution is synchronous, just like root resolution.
field.derive('async child', async () => []);
// @ts-expect-error A child resolver returns terminal rectangles, not snapshots.
field.derive('wrong result', (parent) => [parent.screen]);
assertion.toShow('hello');
matchers.toShow.call({}, native.screen.getBy(field), 'hello');
// @ts-expect-error Runner assertion arguments retain the custom matcher types.
assertion.toShow(12);
// @ts-expect-error The runner adapter preserves the custom argument type.
matchers.toShow.call({}, ui.screen.getBy(field), 12);
// @ts-expect-error Query construction cannot execute an action.
field.click();
// @ts-expect-error A matcher must provide diagnostics, not only a boolean.
defineMatchers({ toBeMagic: (_actual: RegionInspection) => true });
ui.capture({ until: field.satisfies(textContains('done')) }, async (capture) => {
	const signal: AbortSignal = capture.signal;
	await capture.keyboard.type('hello');
	void signal;
});

async function* frames(): AsyncGenerator<string, void, number> {
	const time = yield 'initial';
	yield String(time);
}
// @ts-expect-error Automatic execution cannot supply a required delta.
local.run(frames);
// @ts-expect-error Ordinary callbacks have no checkpoints to step through.
local.run(async () => {}, { manual: true });
const animation = local.run(frames, { manual: true });
const initial: Promise<string> = animation.ready;
const next: Operation<string> = animation.next(250);
// @ts-expect-error The generator receives a numeric delta.
animation.next('250');
// @ts-expect-error The generator requires a delta.
animation.next();
void [initial, next];
const regular: void = local.run(async () => {});
void regular;
