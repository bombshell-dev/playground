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

## Record a callback (local prototype)

A callback-only capture observes the terminal until the callback returns.
The action can run independently. Capture adds the baseline, observations
and recording alongside the action's return value.

```ts
import { type InProcessExecution } from 'ghostwright';

async function save({ keyboard, screen }: InProcessExecution) {
	await keyboard.press('Enter');
	return (await screen.findByText('Saved')).text();
}

const { value, recording } = await terminal.capture(save);
// value === 'Saved'
```

Call `await save(terminal)` to run the same action on its own. A keyboard
receipt means input reached the driver. Waiting for the visible result
inside `save` keeps the capture open until the terminal shows Saved.

Both forms of `capture` return a `Capture<T>` with the action's `value`,
the replayable `recording`, the `io` exchange, a `baseline`, and the captured `observations`.
Without a condition the clip ends when the action returns. With `until`
it ends at the first match. Ghostwright still waits for the action's return
value, even if the recording has already stopped.

### Wait for a visible change

A stable region can settle on its initial contents. To require a change,
first match the expected status, then wait for it to stay steady.

```ts
import { sequence, settled, textContains } from 'ghostwright';

const saved = status.satisfies(textContains('Saved'));
const until = sequence(saved, settled(status, 100));

const clip = await terminal.capture({ until, timeoutMs: 2_000 }, save);
```

The wall-clock timeout covers both the condition and the action. It
defaults to the terminal's `assertionTimeoutMs` (4,000 ms by default).
If either is still pending, Ghostwright cancels the child scope and
throws `GW_CAPTURE_TIMEOUT`. Use `failedRecording(error)` to recover the
clip. The parent terminal remains open.

For reusable generator programs, `captureProgram(saveProgram)` and
`captureProgram({ until }, saveProgram)` can be built before a terminal
exists. Run either with `await terminal.execute(program)` or
`yield* terminal.execute(program)`.

### Inspect terminal input and output

`clip.io` lists the exchange in dispatch order, from the application's
point of view. Unlike the display recording, this list starts at the
capture boundary. A preceding setup message will not appear here.

```ts
const clip = await terminal.capture(async ({ keyboard, screen }) => {
	await keyboard.press('Enter');
	await screen.findByText('Saved');
});

for (const event of clip.io) {
	console.log(event.timestamp, event.direction, event.kind);
}
```

A typical exchange has a `to-app` press followed by `from-app` output.
A terminal-generated response to a query is a `to-app` reply. A drag
produces down, move and up events. Mouse and focus actions can send zero
bytes when the application has reporting turned off. A resize carries
the viewport and goes through the connection's resize operation.

Timestamps are elapsed wall-clock milliseconds within the capture. Use
array order for simultaneous events. The `actionSequence` links a dispatch
to its receipt. Large writes share that sequence and carry a byte `offset`
for each chunk. An attempted write can fail or be interrupted. Check the
receipt for the number of bytes accepted and the screen for the result.

By default, input events contain metadata such as a named key, modifiers,
pointer coordinates and byte count. Printable keys, pasted text and input
payloads are omitted. For protocol tests, opt into exact encoded bytes.

```ts
const clip = await terminal.capture({ input: 'bytes' }, async ({ keyboard }) => {
	await keyboard.press('Enter');
	await keyboard.paste(token, { trace: 'redact' });
});

const exchanged = JSON.stringify(clip.io);
```

An input event with `base64` contains the bytes sent to the transport.
This includes mode-dependent encodings such as bracketed paste. Explicit
redaction on `type` or `paste` wins even when bytes are enabled. Each
active scope observes the shared terminal according to its own policy.
A parent with bytes enabled can therefore see input from a nested capture.
Inputs are capped at 10,000 events and 4 MiB of retained payload per scope.

Output includes the display bytes in base64 in either mode. Registered
private OSC descriptions are excluded. The default PTY echoes typed text
until the app enables raw mode. Even redacted input can appear in a
recording as visible output. Treat the exchange as sensitive. The separate
PTY diagnostic trace can also contain unredacted input by default.
Use `trace: 'off'` at launch to disable that trace.

`failedCapture(error)` returns the innermost failed scope's `io` and
`recording` in memory when available. Export `clip.io` explicitly to keep
the exchange. Display replay never sends recorded input to an application.
The HTML viewer and `recording.json` do not embed this input log.

### Run a deterministic animation

Use `animate` when the application lets the test advance its clock.
Here `drawAt` returns the VT bytes for an absolute time in milliseconds.

```ts
import { animate, createEmulator, type EmulatorExecution } from 'ghostwright';

await using emulator = await createEmulator();
const slide = animate(
	{ durationMs: 500, fps: 64 },
	({ screen, write }: EmulatorExecution, { timeMs }) => {
		write(drawAt(timeMs));
		return screen.getByText('Save').bounds.column;
	},
);

const clip = await emulator.capture(slide);
expect(clip.value).toHaveLength(33);
expect(clip.value.at(-1)).toBe(2);
```

Each draw receives the scoped terminal and a sample with a zero-based
`index` and `timeMs`. For incremental clocks, use `deltaMs` to advance
before painting or `nextDeltaMs` to advance after painting. The first
elapsed interval and the last forward interval are zero. The first and
last timestamps are always included, with a shorter final interval when
needed. A zero-duration animation draws once.

Ghostwright awaits each draw and records its result in order, including
draws without output. It does not sleep or advance a real PTY's clock.
Use `animate` from `ghostwright/effection` with generator actions and
`yield* terminal.capture(slide)` for the same schedule.

A private PTY adds a trip through the kernel. Capture drains application
writes before the baseline, each frame mark and normal callback completion.
For a key-driven redraw, wait for the expected screen change inside the
frame. The app may still be processing a keystroke when the write completes.

### Choose individual frames

By default, playback uses the time between display events. Use `frame`
to group writes into draws or represent a draw with no output.

```ts
import { createTerminal } from 'ghostwright';
import { render } from 'ghostwright/viewer';

await using terminal = await createTerminal();
const { output } = terminal.appIO;
output.write('Total: ');

const clip = await terminal.capture(async ({ frame }) => {
	await frame(0, () => output.write('12'));
	await frame(125, () => {});
	await frame(250, () => output.write('\b3'));
});

const html = await render(clip);
```

These draws show `Total: 12`, hold that state, then show `Total: 13`.
Frame times are elapsed milliseconds on the clip's timeline. They don't
sleep or advance an application clock. Each frame ends when its callback
completes. Await each frame before starting another and include the last
output in a frame. Nested captures share the terminal and own separate
timelines.

A frame passes the scoped terminal to the action and returns its result.
For example, `terminal.capture(save)` shows Saving and Saved if the terminal
received them as separate display events. To show only Ready and Saved
during playback, group the entire save into the second frame.

```ts
const clip = await terminal.capture(async ({ frame }) => {
	await frame(0, ({ screen }) => screen.findByText('Ready'));
	return frame(125, save);
});
// clip.value === 'Saved'
```

With `ghostwright/effection`, compose generator actions the same way.

```ts
import type { EffectionTerminal } from 'ghostwright';

function* save({ keyboard, screen }: EffectionTerminal) {
	yield* keyboard.press('Enter');
	return (yield* screen.findByText('Saved')).text();
}

function* captureSave(terminal: EffectionTerminal) {
	return yield* terminal.capture(function* ({ frame }) {
		yield* frame(0, ({ screen }) => screen.findByText('Ready'));
		return yield* frame(125, save);
	});
}
```

### Render a clip

`render(clip)` from `ghostwright/viewer` returns a self-contained HTML
viewer. By default it shows the recorded cells. To include pixels, pass a
`RecordingRenderer` to `createTerminal` or `launchTerminal`, or choose
one when exporting. In the Playground workspace, build the optional
`@ghostwright/ghostty` package's native executable first.

```ts
import { createTerminal } from 'ghostwright';
import { render } from 'ghostwright/viewer';
import { ghostty } from '@ghostwright/ghostty';

await using terminal = await createTerminal({ renderer: ghostty() });
terminal.appIO.output.write('Ready');
const clip = await terminal.capture(({ mouse }) => mouse.hover({ column: 2, row: 0 }));

const html = await render(clip);
const withPointer = await render(clip, { renderer: ghostty({ pointer: true }) });
const cells = await render(clip, { renderer: null });
```

The renderer runs only at export, even after the terminal closes. It gets
the display recording, including prior output needed to restore the screen.
The input log and callback result stay with the clip. A failed capture
keeps its renderer through `failedCapture(error)`. Saved recording JSON
is portable. Use `render(recording, { renderer })` to select a renderer
when loading it again.

In a native replay, open the PNG menu to see the frame dimensions or
save the original PNG. Fit keeps the frame in view. At 100% each source
pixel occupies one CSS pixel. At 200% each occupies two per side.
Drag or scroll to pan. Changing zoom leaves the recording unchanged.

### Show keyboard actions

Use `await render(clip, { inputs: true })` to add clickable keycaps to a
[replay](../examples/capture/keys.test.ts). Click a key to pause on its
draw. Long sequences scroll with playback. Swipe the strip or use its
chevrons to browse other keys without seeking. The Keys button hides
the overlay. A saved display recording alone
has no keyboard metadata.

Each input in `clip.io` has a zero-based `frameIndex`. Inputs land on the
draw in progress or the next draw. Without explicit marks, they land on
the next display event. If there is no later draw, the viewer uses the
last available frame. Several actions can share a draw.

The HTML includes named keys and modifiers. Printable keys, typed text
and pastes appear as Key, Typing and Paste, even with `input: 'bytes'`.
The PTY or application can still echo input to the screen.

### Keep a replay open while iterating

Choose a stable `name` for each test and enable automatic exports. This
works with both `createTerminal` and `launchTerminal`, with or without a
native renderer.

```ts
await using terminal = await createTerminal({
	name: 'volume-slider',
	artifacts: { retention: 'on', history: 'latest' },
});

const clip = await terminal.capture(slide);
```

Open `.ghostwright/volume-slider/latest/replay.html` and refresh it after
each run. If a capture fails, open `last-failure/replay.html` alongside
it. That copy survives passing retries until another failure replaces it.
Each folder contains a portable `recording.json` and a `manifest.json`.
Treat generated files as read-only. Where possible, the folders share
the same bytes through hard links.

Omit `artifacts` to keep display captures in memory. With `artifacts`
enabled, `retention` decides which captures to export.

| Retention                       | On success                                 | On failure                          |
| ------------------------------- | ------------------------------------------ | ----------------------------------- |
| `'on'`                          | Replace `latest`                           | Replace `latest` and `last-failure` |
| `'retain-on-failure'` (default) | Clear `latest` and preserve `last-failure` | Replace both                        |
| `'off'`                         | Leave files alone                          | Leave files alone                   |

`artifacts.history` controls how many exported runs to retain per name.

- `'latest'` (default) or `1` keeps the two stable paths above.
- A positive integer such as `5` keeps the five most recent exports under
  `history/`, including the current export. The last failure stays pinned
  even when it falls outside this window.
- `'all'` keeps every export. Storage can grow without limit.

Set `artifacts.directory` to change the root from `.ghostwright`. The
name defaults to `session`. Use distinct names for independent tests.
Concurrent writers to the same name share history in publication order.

Each outermost capture is one iteration. Export runs after the action
deadline stops, before `capture` returns. Saved successes include
`clip.artifactPath`. A failed capture attaches `artifactPath` to the
original error when possible. Put assertions inside the callback to
capture their failure. Assertions made after it returns cannot change
the saved result. If rendering a failure fails, the original recording
and a text diagnostic are still saved when possible.

Automatic exports omit `clip.io` and the callback result. Application
output, earlier display history and error messages can still contain
secrets. With `artifacts` configured, PTY tracing requires an explicit
`trace` option. Traces may contain raw input. They rotate independently
under `<name>/traces/` using the same history limit and their own trace
policy. Existing trace-only sessions retain their original layout.

### What gets saved

- **Session.** The terminal indexes its existing output buffers with timing,
  pointer and resize information. A clip encodes those bytes on demand.
  Once the beginning has been evicted the terminal raises
  `GW_HISTORY_EVICTED`. Default raw history is 4 MiB and the index covers
  at most 10,000 entries. An explicit `createRecorder()` takes precedence
  and retains its own limits.
- **Recording JSON.** Replay needs earlier output to restore the cursor,
  styles and unchanged cells. The marks select which draws to show.
  Anyone with this JSON can read earlier display output, even erased text.
  Keyboard input is excluded, but output echoed by the PTY or app remains.
- **Offline HTML.** At export, Ghostwright replays the events through its
  terminal emulator and embeds the selected cell grids. The browser draws
  text with local fonts and approximates block shapes with CSS. With native
  PNGs, the viewer also lets you step through Ghostty's rendered pixels.
  There is no running app, live terminal or raw event stream in this file.
  Check visible cells, images and assertion messages before sharing it.
- **Failures.** `failedRecording(error)` retrieves the innermost clip for
  an object thrown during capture, including a failed draw or timeout.
  The original exception propagates. A persisted failure trace includes
  `recording.json`. In-process tests can export the clip in their own
  runner. Evidence can be unavailable if history or recording limits were
  exceeded.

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

The executor establishes the baseline and subscribes before it starts the callback. The baseline is separate from recorded observations. When you pass an `until` condition, these rules apply.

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
