# Native screenshots from a Ghostwright recording

Replay a trusted recording without running the app. Install both archives
from the same [Ghostwright release](https://github.com/bombshell-dev/playground/releases/tag/ghostwright-preview)
with Node 24. One renderer package works on all three targets.

- Apple Silicon and Intel Macs use Metal. A display-capable Metal device is required.
- Linux x64 uses glibc and Mesa EGL. On Ubuntu 24.04, install
  `libegl1 libegl-mesa0 libgl1-mesa-dri` with apt.

```sh
release=https://github.com/bombshell-dev/playground/releases/download/ghostwright-preview
npm install -D "$release/ghostwright.tgz" "$release/ghostwright-ghostty.tgz"
```

For repeatable installs, replace `ghostwright-preview` with the pinned tag
from the release notes. The package includes the executable and the
`@ghostwright/ghostty/vitest` matcher. No Zig toolchain is required.

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { parseRecording } from 'ghostwright';
import { screenshot, renderFrames } from '@ghostwright/ghostty';

const recording = parseRecording(await readFile('link.json', 'utf8'));
await writeFile('final.png', await screenshot(recording));

for (const { timestamp, png } of await renderFrames(recording)) {
	console.log(timestamp, png.length);
}
```

[See the complete TTY test](../tty/test/ghostty.test.ts). A recording can
also come from a PTY trace with `(await replayTrace(directory)).toRecording()`.
Treat files as sensitive. Applications may echo input or include credentials
in link targets. Render only trusted fixtures.

## Render a captured interaction

Choose a terminal default or pass a renderer to `render` for one clip.

```ts
import { writeFile } from 'node:fs/promises';
import { createTerminal, textLocator } from 'ghostwright';
import { render } from 'ghostwright/viewer';
import { ghostty } from '@ghostwright/ghostty';

await using terminal = await createTerminal({
	viewport: { columns: 20, rows: 3 },
	renderer: ghostty({ pointer: true }),
});
terminal.appIO.output.write('Save');
const clip = await terminal.capture(({ mouse }) => mouse.hover(textLocator('Save')));

await writeFile('hover.html', await render(clip));
await writeFile('small.html', await render(clip, { renderer: ghostty({ pixelRatio: 1 }) }));
```

`ghostty()` starts the renderer only when exporting the clip. It defaults
to 2× for high-density screens. Ghostty rasterizes the font and pointer
at that resolution and the viewer declares the PNG density to the browser.
Font metrics round to whole pixels, so logical sizes may differ slightly
between densities. Use `render(clip, { renderer: null })` for cells alone.

`screenshot()` and `renderFrames()` default to 1× to preserve existing
baselines. Both accept `{ pixelRatio: 2 }`.

Ghostty uses its own font metrics and window padding. A recording's grid
size carries over, but its simulated cell dimensions can differ from the
rendered cells. Use `screen.current().graphics` to assert placement sizes
and offsets. PNGs combine text and graphics into one image.

For the same bundled fonts as Linux CI, set
`FONTCONFIG_FILE="$PWD/node_modules/@ghostwright/ghostty/test-fontconfig.xml"`
in the test environment. The Linux executable is based in part on the work
of the [FreeType Team](https://freetype.org). The archive includes dependency
notices in `licenses/`.

## Build and try it

Run the [TTY setup](../tty/README.md#setup) first. The renderer uses Zig
0.17.0 and a clean Git export of Ghostwright's pinned `vt-1.1.0` source.
Set `GHOSTTY_SOURCE` to reuse an existing checkout with that commit.
Build dependencies need network access or a populated Zig cache.

- **Linux** uses Ghostty's surfaceless EGL device and reads the CPU frame
  exported by its OpenGL renderer. On Ubuntu 24.04 or Debian 13 install
  `libegl-dev`, `libegl-mesa0` and `libgl1-mesa-dri` with apt. Zig builds
  the font and shader dependencies from Ghostty's package graph.
- **macOS** uses Metal, an unattached NSView, CoreText and IOSurface readback.
  Install the macOS SDK. If the offline Metal toolchain is absent, the build
  patches the shader loader in the temporary export to compile the original
  shaders at runtime. The Mac builds use ad hoc code signatures.

From the Playground root, run the following commands. GIF output uses FFmpeg.

```sh
pnpm --filter @ghostwright/ghostty build:native
# Linux visual baselines use Ghostty’s bundled fonts.
export FONTCONFIG_FILE="$PWD/packages/ghostty/native/test-fontconfig.xml"
pnpm --no-bail --filter @ghostwright/ghostty --filter @ghostwright/tty test:ghostty
dir="$PWD/packages/tty/.ghostwright/ghostty"
pnpm --filter @ghostwright/ghostty render "$dir/link.json" "$dir/link.html" --pointer
pnpm --filter @ghostwright/ghostty render "$dir/link.json" "$dir/link.gif"
pnpm --filter @ghostwright/ghostty render "$dir/link.json" "$dir/final.png"
pnpm --filter @ghostwright/ghostty render "$dir/cursors.json" "$dir/cursors.gif"
```

The renderer builds use the same Ghostty revision as the Wasm backend. Set `GHOSTWRIGHT_RENDERER` to an absolute path before building to
install and test the executable there. CI runs both native suites with Mesa
software rendering. For screenshot mismatches, download the
`ghostwright-native-screenshots` artifact from the workflow run to inspect
the actual, expected and difference PNGs when available.

## Compare a hovered link with Vitest

Ghostty can underline a link on hover even when the app writes no new
bytes. Attach `createRecorder()` when creating the terminal so the assertion
can replay the mouse movement as well as the app's output.

```ts
import { expect, test } from 'vitest';
import { createRecorder, createTerminal, textLocator } from 'ghostwright';
import '@ghostwright/ghostty/vitest';

test('holding the link modifier underlines docs', async () => {
	await using terminal = await createTerminal({
		viewport: { columns: 12, rows: 2 },
		extensions: [createRecorder()],
	});
	const { appIO, mouse, screen } = terminal;
	appIO.output.write('see \x1b]8;;https://example.com/docs\x07docs\x1b]8;;\x07 now');

	await screen.findByText('docs');
	const modifier = process.platform === 'darwin' ? { super: true } : { control: true };
	await mouse.hover(textLocator('docs'), modifier);
	await expect(screen).toMatchScreenshot('hovered-link');
});
```

Command-hover on macOS works here because the example leaves mouse
reporting off. Terminal mouse reports cannot encode Command. With tracking
enabled, Ghostwright rejects `super` with `GW_UNSUPPORTED_MODIFIER`.

The matcher captures the recording at the call site. Wait for any expected
app redraw first. To include the mouse icon, pass `{ pointer: true }` as
the second argument. The same matcher accepts a recording after the session
closes, including one loaded from JSON or recovered from a diagnostic trace.

```ts
const recording = parseRecording(await readFile('session.json', 'utf8'));
await expect(recording).toMatchScreenshot('saved-link', { pointer: true });

const replay = await replayTrace(traceDirectory);
await expect(replay.toRecording()).toMatchScreenshot('trace-link');
```

The [TTY test](../tty/test/ghostty.test.ts) uses this assertion with real
TTY output. Open its [Linux x64 baseline](../tty/test/__screenshots__/ghostty.test.ts/hovered-link.linux-x64.png)
to see the underline. Use a unique name within the test file, using letters,
numbers, hyphens or underscores. Names differing only in case collide.
A duplicate fails before it can replace another assertion's files, including
during `-u`. Each OS and CPU architecture gets a separate
PNG in `__screenshots__/<test file>/`. Keep fonts and renderer versions
consistent. Matching is exact by default. The TTY hyperlink test uses
`{ rgbTolerance: 1 }` because Mesa can round antialiased text differently
across runners. This allows one level of difference per RGB channel on a
0–255 scale. Alpha and image dimensions must still match exactly.

Vitest's snapshot update mode controls the files. A normal local run creates
missing baselines. CI fails on a missing baseline. To accept an intentional
change, review the image, then run the following from the Playground root.

```sh
pnpm --filter @ghostwright/tty test:ghostty -t 'replay a hyperlink' -u
```

When pixels differ, the failure points to `.ghostwright/screenshots/`
beside the test. Open `expected.png`, `actual.png` and `diff.png` to inspect
the change. Pink marks pixels that differ. For a resize, the message shows
both dimensions and the two PNGs retain their original sizes. The saved
`recording.json` can reproduce the failure without launching the app.
Treat these files as sensitive. A passing retry clears that failure's files.

## Show the mouse pointer

![Hovering a link, a text field and plain text, then clicking the link](../tty/cursors.gif)

GIFs include a pointer by default. Use `--no-pointer` to hide it. PNGs,
`screenshot()` and `renderFrames()` leave it out by default. Use `--pointer`
on the command line or pass the option in code.

```ts
const frame = await screenshot(recording, { pointer: true });
```

The desktop normally draws the mouse pointer outside the terminal surface.
During replay, Ghostty interprets the app's OSC 22 requests. Ghostwright
draws a portable icon for that shape on the exported pixels, with its
hotspot at the center of the recorded cell. A cyan ring marks a press or
drag and arrows show wheel direction. The pointer first appears on a mouse
action and disappears if a resize puts it outside the viewport.

Ghostty starts with the `text` shape. Check `screen.current().pointer.shape`
for its current value. A desktop can override it, for example when hovering
a URL with a modifier held. Check the raw output if you need to distinguish
an explicit request for `text` from the initial state.

### Test the pointer artwork

The [renderer tests](test/pointer.test.ts) use a blank terminal so a font
change won't affect the pointer baselines. Run them with
`pnpm --filter @ghostwright/ghostty test:ghostty` after building the renderer.

```ts
await mouse.hover(link);
await expect(screen).toMatchScreenshot('link-hand', { pointer: true });
```

Keep the JSON file beside each pointer-enabled PNG. It records the current
shape, zero-based position, button state, wheel direction and hashes of
the cells and rendered pixels.
Approving a baseline renders the same recording once more with the pointer
hidden. Passing comparisons need only one render.

On a mismatch, Ghostwright compares the underlying terminal pixels again.
If those match, the visual difference is confined to the overlay. Check the
shape, position, button and wheel lines for a changed interaction. If they
all match, inspect the icon artwork and how the renderer places it.
A missing or stale JSON file leaves the PNG comparison in effect. Run the
test with `-u` after review to regenerate the details.

## What is captured

One process reads the recording on stdin and replays its events into one
native Ghostty terminal. It returns the final screenshot or one image per distinct marked state.
Replay applies earlier writes, resizes and pointer events before drawing
the first selected state. Repeated draws reuse the PNG at each timestamp.
Without marks, every event produces an image.
The display stays alive across output, resizes and hover changes. The text
cursor is captured in its hidden blink phase when blinking is enabled.
Ghostty draws the terminal surface. Desktop URL banners are separate UI.
Use the [Kitty test](../tty/test/kitty.test.ts) to exercise those previews.

For a frame-by-frame review, export HTML. Open the file offline to play
at the recorded speed, step through equal timestamps or switch between native
PNGs and the cell inspector. Use `--pointer` to include the mouse icon.
When the app calls `recorder.markFrame(ms)`, `renderFrames` and HTML use
those draw times, including repeated frames with no output. Otherwise each
event supplies a frame and timestamp.

GIF export remains a slow review mode. GIFs require a fixed frame size
and give each event half a second. With the pointer enabled, a move or
release and the next output share the resulting picture if they arrive
within 1/30 of a second. This keeps the previous shape from lingering over
the next target during slow playback.

The native helper accepts up to 8 MiB of JSON. The parent encodes one
raw frame at a time and retains up to 128 MiB of PNGs per call. The HTML
viewer limits embedded states to 32 MiB. For larger captures, select fewer
draws or use 1×.

The helper uses Ghostty's internal Zig APIs, so recheck both backends
when updating the pin.
