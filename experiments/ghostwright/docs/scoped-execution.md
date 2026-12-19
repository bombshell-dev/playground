# Scoped observations and assertions

## Evidence

Ghostty-decoded cells, styles, and cursor state are the assertion evidence. An optional OSC description supplies identity, geometry, and DOM focus. Check visible focus indicators and displayed values against the rendered cells.

The output pipeline publishes descriptions with the immutable screen that precedes their OSC boundary. Each observation records which update arrived in `kind` and retains the screen and every extension description valid at that point. A screen revision clears old descriptions. An update from one extension replaces only its own entry, including when it reports an error. A PTY read is not a render boundary. Unregistered applications still get screen observations, but overwritten intermediate states cannot be recovered.

A capture baseline can settle a text locator and locators from different extensions without waiting for more output. During replay, a locator can read the same evidence from any recorded observation. For transitions, `locator.satisfies(...)` only advances on an update from its own source. An unrelated metadata update cannot count as another appearance of the same text.

`RegionLocator` is an immutable query. It owns no session or pending work. `resolve(observation)` produces `RegionInspection` values tied to that observation. Inspections retain original bounds separately from viewport clipping. An offscreen top border does not become the first visible row.

## Screen locators

Use `defineScreenLocator` when the position of a label gives it meaning. This locator follows the bottom row across resizes. Its resolver receives a snapshot and returns rectangles in terminal cells.

```ts
import { defineScreenLocator } from 'ghostwright';

const status = defineScreenLocator('status line', ({ viewport }) => [
	{ column: 0, row: viewport.rows - 1, width: viewport.columns, height: 1 },
]);
```

An extension can also associate a description with the current screen. If the description is missing or invalid, even `queryBy` throws. Use `findBy` to wait for a fresh description.

## Capture a redraw

Suppose pressing Enter changes the status line from Ready to Saving to Saved. The app may already have finished by the time the key press resolves. Start the capture before sending input to check both updates in order.

```ts
import { sequence, textContains } from 'ghostwright';

const capture = await terminal.capture(
	{
		until: sequence(
			status.satisfies(textContains('Saving')),
			status.satisfies(textContains('Saved')),
		),
	},
	async (child) => {
		await child.keyboard.press('Enter');
	},
);

for (const observation of capture.observations) {
	for (const region of status.resolve(observation)) console.log(region.text());
}
```

The app must deliver the two updates as distinct observations. A PTY can combine writes into a single read. Each historical region retains the cells from its own observation.

## Matchers

A matcher checks one inspection and returns `pass`, `expected`, and `actual`. Register it with your test runner. Use `waitFor` to repeat an assertion on fresh evidence.

```ts
import { expect } from 'vitest';
import { defineMatchers, textContains, type RegionInspection } from 'ghostwright';
import { createRunnerMatchers, type RunnerAssertions } from 'ghostwright/matchers';

const matchers = defineMatchers({
	toShow(actual: RegionInspection, text: string) {
		return textContains(text)(actual);
	},
});
expect.extend(createRunnerMatchers(matchers));
declare module 'vitest' {
	interface Assertion<T> extends RunnerAssertions<typeof matchers> {}
}

await terminal.waitFor(() => expect(terminal.screen.getBy(status)).toShow('Saved'));
```

The declaration gives TypeScript the custom matcher arguments. In JavaScript, only the registration is needed.

## Capture lifetime

The executor establishes the baseline, subscription, limits, and deadline before it starts the callback. The baseline is separate from recorded observations.

- A matching observation stops recording and remains in the result.
- Later observations in the same transport batch stay out of that capture.
- Recording completion does not end the callback. Capture waits for both.
- The deadline stays active while the callback finishes.
- Abort, callback failure, timeout, and storage overflow stop recording and cancel child-owned work.
- Process EOF is checked after queued terminal output is inspected.
- A failed capture leaves its parent session open.

`sequence(a, b)` requires separate observations. A baseline does not prove a transition. `settled(locator, ms)` tracks region contents and cursor evidence. Its `geometry` option tracks position and size instead. Region settlement does not restart for unrelated animation. It suspends while output has no fresh associated description. `elapsed(ms)` is available for an explicit duration.

Capture defaults to 1,000 observations and a 64 MiB serialized-size estimate. Exceeding either bound fails with `GW_CAPTURE_LIMIT`; it does not silently discard the beginning.

The capture callback receives a child executor. Work through the outer terminal remains parent-owned. Nesting does not rebind existing handles. Closed executors reject new scoped work.

Each executor exposes its scope-owned `signal`. The signal aborts on normal scope completion as well as failure. An optional capture signal adds cancellation; it does not replace scope ownership. The returned promise distinguishes success from failure. Arbitrary JavaScript promises cannot be forcibly cancelled, and cancellation cannot undo bytes already written to the PTY.

Async callbacks begin outside the Effection dispatcher. This permits runner assertion helpers that drain promises synchronously to call back into the executor without blocking its dispatcher.

## Effection API

`withTerminal` from `ghostwright/effection` uses the same session resource, query engine, and capture operation:

```ts
import { run } from 'effection';
import { withTerminal } from 'ghostwright/effection';

await run(function* () {
	yield* withTerminal(options, function* (ui) {
		yield* ui.screen.findByText('Ready');
		yield* ui.capture({ until: status.satisfies(textContains('Saved')) }, function* (child) {
			yield* child.keyboard.press('Enter');
		});
	});
});
```

## Replay

`replayTrace(path, { extensions })` uses the live output splitter and description-pairing pipeline. Trace schema v2 requires a backend identity, the extension list, and the initial viewport. The Ghostty backend identifies its build by the WASM digest. Replay rejects missing decoders and traces whose beginning was evicted. Replay returns both screen revisions and paired observations.
