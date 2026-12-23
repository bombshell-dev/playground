# Testing @bomb.sh/tty with Ghostwright

TTY turns rendering directives into terminal bytes and parses the bytes
sent back by the terminal. These examples run in process with no Clack UI
dependency. See [setup](#setup) to run them or [replay a CI run](#replay-a-ci-run).

![The test hovers Left, moves to Right and clicks it. The right border changes from cyan to green.](pointer.gif)

## Choose what to inspect

| Question                                                   | Tool                                                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| What text, colors and links did the terminal display?      | Ghostwright queries and `toMatchScreenSnapshot`                                |
| Can I replay a hover after the app exits?                  | `createRecorder()` and `replayRecording()`                                     |
| Did Ghostty draw the underline or the mouse icon?          | `toMatchScreenshot` with a live screen or a saved recording                    |
| What did the user see in Kitty, including its URL preview? | The [Kitty tests](test/kitty.test.ts)                                          |
| Can reviewers watch a failing flow on GitHub?              | The [Playground recorder](../recordings/record.ts) exports a GIF and asciicast |

## Start with one frame

[Draw a box](test/renderer.test.ts) and feed the frame to a Ghostwright
emulator with `emulator.write(frame.output)`.
Check the picture and all four edge colors at the expected coordinates.
Using a fixed rectangle here catches a box that moved or changed size.

## Step through a transition

The [transition tests](test/transition.test.ts) send Enter through a PTY.
TTY decodes the key and moves “Save” across a 20-column track. With
`terminal.run(slider)`, the slider advances its own clock until TTY finishes
animating. In manual mode the test supplies time in 64 steps per second
and checks columns 0, 8 and 16 at the start, midpoint and end.

```ts
const app = terminal.run(slider, { manual: true });
await app.ready;

const slide = animate({ durationMs: 500, fps: 64 }, async ({ screen }, { nextDeltaMs }) => {
	await app.next(nextDeltaMs);
	return screen.getByText('Save').bounds.column;
});
```

TTY advances the clock after painting. The last step passes zero to paint
the endpoint. Ghostwright drains output before each step resolves, so the
test can read the screen even when two draws look identical. The resize
test widens the track to 36 columns, then uses just three draws to check
columns 0, 16 and 32. The slider redraws its starting layout after resize
so TTY has a position to animate from.

## Review a whole frame

The [pointer test](test/pointer.test.ts) hovers the right box, waits for
the status line to change, then saves that frame with Vitest.

```ts
await mouse.hover(element(demo.frame, 'right'));
expect(await screen.findByText('Hovered: Right')).toBeVisible();
expect(screen).toMatchScreenSnapshot('hover right');
```

In the [baseline](test/__snapshots__/pointer.test.ts.snap), the two boxes
stay side by side. The line `0:13-24 fg=#00d7ff` records the cyan top edge
of the right box. Changing the color changes that line even when every
border character stays the same. To review an intentional update, run
`pnpm --filter @ghostwright/tty exec vitest run test/pointer.test.ts -u` and
inspect the snapshot diff.

## Change a link without changing a letter

The [hyperlink test](test/hyperlink.test.ts) draws `see docs now` three
times. The first two frames point `docs` at different URLs. The third
turns it back into plain text. All three look identical in a GIF.

TTY sends the destination in an OSC 8 escape sequence. Ghostwright reads
the link from each terminal cell, so the test can check exactly where it
starts and ends. Query the label again after each redraw.

```ts
for (const cell of screen.getByText('docs').cells()) {
	expect(cell.hyperlink).toBe('https://example.com/docs');
}
```

Only this example package uses the preview from
[TTY #186](https://github.com/bombshell-dev/tty/pull/186). After [setup](#setup),
run `pnpm --filter @ghostwright/tty exec vitest run test/hyperlink.test.ts`
to try the redraw, adjacent links, resize, clipping and overlay tests.

## Render the same recording after the app exits

The [Ghostty example](test/ghostty.test.ts) records the link, hovers it
with and without Ctrl or Command, changes the destination, then clears the
link. It closes the terminal before reading the JSON back. WASM replay
checks the destinations. Ghostty draws the underline in the PNGs.

The [screenshot assertion](../ghostty/README.md#compare-a-hovered-link-with-vitest)
checks this effect against a [Linux x64 baseline](test/__screenshots__/ghostty.test.ts/hovered-link.linux-x64.png).

```ts
await mouse.hover(link, modifier);
await expect(screen).toMatchScreenshot('hovered-link', { rgbTolerance: 1 });
```

After [building the optional renderer](../ghostty/README.md), run
`pnpm --filter @ghostwright/tty test:ghostty`. The example saves the
recording and PNGs under `packages/tty/.ghostwright/ghostty/`.

## See the link in Kitty

The [native tests](test/kitty.test.ts) use an optional [Kitty renderer](test/kitty/index.ts).
The app still writes to `appIO.output`. Once the label is on screen, the
test uses the same locator for the terminal cells and the desktop pointer.

```ts
const recorder = createRecorder();
await using terminal = await createTerminal({
	transport: streams(),
	viewport: { columns: 40, rows: 5 },
	extensions: [recorder],
});

const { appIO, mouse, screen } = terminal;
const tty = await createTerm({ width: 40, height: 5 });
const href = 'https://example.com/docs';
appIO.output.write(tty.render([text('docs', { href })]).output);

const link = textLocator('docs');
for (const cell of screen.getBy(link).cells()) expect(cell.hyperlink).toBe(href);
await mouse.hover(link);
const png = await screenshot(recorder.snapshot());
```

After [setup](#setup), run `pnpm --filter @ghostwright/tty test:kitty` on Linux
with Kitty (tested on 0.51.1), Xvfb, `xvfb-run`, `xauth`, `xdotool`, GNU
`timeout`, Mesa software rendering and FFmpeg with X11 capture on PATH.
Open `docs.png`, `guide.png`, `plain.png` and `wrapped.png` in
`packages/tty/.ghostwright/kitty/`. The normal suite skips these tests.

Each screenshot replays up to 4 MiB of output and the intervening resizes
in a fresh virtual display. The renderer measures Kitty's cells, places
the pointer over the last resolved hover target and captures the window.
Kitty draws the underline, hand and URL preview. Ghostwright checks the
exact URL on each cell. The pixel checks verify that the preview appears,
changes and disappears. Kitty’s replies never reach the app.

Use trusted fixtures only. A native terminal interprets the escape sequences
it receives. The renderer stores the replay in a private temporary directory
during capture and removes it afterwards. The PNGs remain on disk.

## Follow input in the other direction

The [input tests](test/input.test.ts) pause after each event TTY decodes.
A single PTY read can contain several reports, and a report can span reads.
The test sends one click and steps through the press and release separately.

```ts
await using terminal = await createTerminal();
const app = terminal.run(rawInput, { manual: true });
await app.ready;

await terminal.mouse.click({ column: 2, row: 1 });
expect(await app.next()).toEqual({ type: 'mousedown', button: 'left', x: 2, y: 1 });
expect(await app.next()).toEqual({ type: 'mouseup', button: 'left', x: 2, y: 1 });
```

The paste test leaves the PTY in line mode. Paste `ax`, press Backspace
and type `b`. The terminal echoes `ab`. Press Enter and TTY receives the
edited line. The cursor query test shows how a terminal reply reaches
the same parser as a keystroke.

## Hover a single link

The [first cursor test](test/cursors.test.ts) defines the entire view in
three directives. Ghostwright sends mouse input to the [render loop](src/render-loop.ts)
and captures the bytes TTY writes back.

```ts
await using terminal = await createTerminal();
const { appIO, mouse, screen, waitFor } = terminal;
const tty = await createTerm({ width: appIO.output.columns, height: appIO.output.rows });
tty.update([{ type: 'capability', key: 'pointer-shape', value: true }]);

const instructions = [open('link', { cursor: 'pointer' }), text('Click me'), close()];
terminal.run(() => renderLoop({ tty, appIO, instructions }));
await screen.findByText('Click me');
expect(screen.current().pointer.shape).not.toBe('pointer');

await mouse.hover(textLocator('Click me'));
await waitFor(() => expect(screen.current().pointer.shape).toBe('pointer'));
```

The loop takes ordinary Node streams. It enables mouse tracking, draws the
instructions and redraws them for each pointer update. On `q` or EOF it
restores the default pointer and turns off mouse tracking.

The text stays the same on hover. TTY requests a new mouse pointer with
an OSC 22 command. Ghostty decodes it, so you can assert the resulting shape
even when no cell changes. Check raw bytes when the question is whether TTY
sent a duplicate command or suppressed one entirely.

![The pointer changes from a hand to an I-beam to an arrow, then clicks Link.](cursors.gif)

The [native replay test](test/ghostty.test.ts) saves this interaction as
`cursors.json`. The [Ghostty renderer](../ghostty/README.md) draws a portable
pointer at the recorded cell. The operating system supplies the actual
pointer when you run the app on a desktop.

## Drive a small TUI

The [pointer demo](src/pointer.ts) displays the last box clicked and the
box under the mouse. TTY's `pointerenter`, `pointerleave` and `pointerclick`
events update the two labels.

The [pointer tests](test/pointer.test.ts) use Ghostwright to move the mouse
and read the labels on the screen. They also check that the top border
turns cyan on hover and green on click.

```ts
await using terminal = await createTerminal();
const { appIO, mouse, screen } = terminal;
const demo = await createPointerDemo(appIO);
terminal.run(demo.run);
await screen.findByText('Hovered: None');

await mouse.hover(element(demo.frame, 'right'));
expect(await screen.findByText('Hovered: Right')).toBeVisible();
```

Run the same demo with `{ manual: true }` to pause after each pointer
report. A single `mouse.click()` queues both reports. The first
`await app.next()` shows the cyan border while the button is down.
The second shows the green border after release.

The [element helper](test/element.ts) turns a box's measured bounds into a
rectangle in cells. Mouse actions aim at its visible center. Look it up
again after layout changes. To check the boundary
itself, hover columns 11, 12 and 13 directly. The pointer should cross the
right edge of **Left**, the gap, then the left edge of **Right**.

![The highlight disappears in the one-cell gap between Left and Right](boundary.gif)

What happens when a boundary falls halfway through a cell? The
[two-panel test](test/renderer.test.ts) splits 41 columns evenly. TTY uses
the center of each cell, so the left panel gets 20 columns and the right
panel gets 21.

## Try different terminal profiles

The [cursor demo](src/cursors.ts) gets pointer shape support from the
terminal profile. The [remaining cursor tests](test/cursors.test.ts) follow
the pointer across a link, a field and plain text. They also check that
clicking the link still changes its label to **Opened** when the terminal
lacks pointer shape support.

## Setup

Follow the [Ghostwright build prerequisites](../../experiments/ghostwright/CONTRIBUTING.md#build-from-source).
From the Playground root, run

```sh
pnpm install --frozen-lockfile
(cd experiments/ghostwright && bun run setup && pnpm build)
pnpm test:tty
```

The last command typechecks the demo and tests, then runs Vitest.

## Replay a CI run

When a recorded test fails on a same-repository PR, Ghostwright posts the
test name and its GIF in one PR comment. When the tests pass again, the
same comment shows the passing commit and keeps the last failure GIF
under the commit that failed. A first green run stays quiet. Forks keep
their recordings in Actions.

The [workflow](../../.github/workflows/ghostwright.yml) stores failed demo GIFs
under `refs/ghostwright/recordings`. Normal clones and fetches skip this custom
Git ref. Each comment links to the recording by commit SHA, so the images
remain public after the Actions artifact expires. Use fictional data in
recorded tests.

Open the **Ghostwright** run in GitHub Actions and choose **Download GIFs
and asciicasts** in the summary. The `ghostwright-recordings` artifact
is available for 14 days. Open `tty/pointer.gif` to see a click or
`tty/boundary.gif` to watch the highlight disappear in the one-cell gap.
Each GIF has a matching `.cast` you can play with asciinema.

The [recorder](../recordings/record.ts) saves distinct, nonblank frames
from the alternate screen as the test runs. If an assertion fails after
the first draw, the replay shows the frames captured up to that point.
Playback gives each redraw time on screen without adding sleeps to the test.
The recordings show terminal cells. The [cursor tests](test/cursors.test.ts)
check the invisible pointer commands separately.

To record locally, install [agg](https://github.com/asciinema/agg) and run
`pnpm record:tty` from the Playground root. Look in
`packages/tty/.ghostwright/recordings/` for the GIFs and casts.
