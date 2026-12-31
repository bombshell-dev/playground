# Ghostwright

Ghostwright connects your app to a real pseudoterminal (PTY) inside your test.
The app reads and writes Node streams. The test presses keys, clicks and
checks the text and colors on Ghostty’s screen.

## Does the selection move before Enter?

Our [theme picker](examples/in-process/theme.ts) passed its tests with
isolated streams. On a PTY, pressing ArrowDown printed `^[[B` and the
selection stayed put until Enter. We'd forgotten to enable raw mode.

All three themes stay on screen. Only the selected one is bold.

```ts
import { createTerminal } from 'ghostwright';
import { chooseTheme } from './theme.ts';

await using terminal = await createTerminal();
const { keyboard, screen } = terminal;
terminal.run(chooseTheme);

const selected = { style: { bold: true } };
await screen.findByText('Midnight', selected);
await keyboard.press('ArrowDown');
await screen.findByText('Lagoon', selected);
```

`chooseTheme({ input, output })` now calls `input.setRawMode(true)` so the
kernel delivers each key immediately. [The same test runs on both transports.](examples/in-process/theme.test.ts)

![The selection moves from Midnight to Lagoon to Orchid, then Enter applies Orchid.](docs/theme.gif)

## What happens between mouse down and mouse up?

One click sends two reports. The [TTY demo](../../packages/tty/src/pointer.ts)
yields after its first draw and after each report, even when both arrive in
one read. In manual mode the test can inspect each draw.

```ts
await using terminal = await createTerminal();
const { appIO, mouse, screen } = terminal;
const demo = await createPointerDemo(appIO);
const app = terminal.run(demo.run, { manual: true });
await app.ready;

const bounds = element(demo.frame, 'left');
await mouse.click(bounds);

await app.next();
expect(screen.getByText('Hovered: Left')).toBeVisible();
expect(screen.getByText('Clicked: None')).toBeVisible();

await app.next();
expect(screen.getByText('Clicked: Left')).toBeVisible();
```

The [element helper](../../packages/tty/test/element.ts) returns a rectangle in
terminal cells. The click targets its visible center. Pass `{ column, row }`
to target a specific cell.

`app.ready` waits for the first `yield`. Each `app.next()` runs to the next
`yield`. Both wait for Ghostty to update the screen. Omit `manual` and
the same generator resumes automatically.

[Read the click test](../../packages/tty/test/pointer.test.ts) ·
[Step through an animation](../../packages/tty/test/transition.test.ts) ·
[Write a generator](docs/interaction-recipes.md#step-through-a-draw)

## Run your first test

With Node 24, install the GitHub preview and run the bundled
[readline test](examples/first-test.mjs).

```sh
npm install -D https://github.com/bombshell-dev/playground/releases/download/ghostwright-preview/ghostwright.tgz
node node_modules/ghostwright/examples/first-test.mjs
```

The npm name `ghostwright` belongs to another project. For a lockfile,
use the commit-pinned URL in the [release notes](https://github.com/bombshell-dev/playground/releases/tag/ghostwright-preview).
The preview can lag this checkout. To try the examples above,
[build from source](CONTRIBUTING.md#build-from-source).

For [native Ghostty screenshots](https://github.com/bombshell-dev/playground/tree/HEAD/packages/ghostty),
install the optional renderer from the same release on macOS or Linux x64.
Recording and replay in the cell viewer work without it.

## Choose what to run

| API                                        | Use it for                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| `createTerminal()`                         | An app in your test process. The kernel handles echo, line editing and raw mode. |
| `launchTerminal({ command, args })`        | A separate process that needs a controlling terminal or OS signals.              |
| `createEmulator()`                         | A renderer. Call `write(bytes)` and inspect the screen synchronously.            |
| `createTerminal({ transport: streams() })` | An app with isolated streams and no PTY.                                         |

[Launch a command](docs/interaction-recipes.md#launch-an-interactive-command) ·
[Test a renderer](examples/capture/animation.test.ts) ·
[Compare transports](PERFORMANCE.md#in-process-theme-picker) ·
[Migration guide](docs/migration.md)

## Read the screen

Queries search visible cells one row at a time. A redraw can erase a match.
Each result keeps the cells it found, so query again after a change.

| Query                             | If the text is missing              |
| --------------------------------- | ----------------------------------- |
| `screen.getByText('Save')`        | Throws immediately                  |
| `screen.queryByText('Save')`      | Returns `null`                      |
| `await screen.findByText('Save')` | Waits until it appears or times out |

All three require a unique match. Narrow the search with `style`, `within`
or `exact`. Use a [locator](docs/interaction-recipes.md#click-visible-text)
to find a target again when you click it.

When you know the coordinates, inspect the current draw directly.
Columns and rows start at zero.

```ts
expect(screen.cell(3, 2)).toHaveStyle({ background: '#ff0000' });
const header = screen.region({ column: 0, row: 0, width: 40, height: 1 });
expect(header.text()).toContain('Save');
```

[Check cells and styles](docs/choosing-assertions.md) ·
[Snapshot a screen](docs/test-runners.md#snapshot-a-terminal-screen) ·
[Write a matcher](docs/scoped-execution.md#matchers)

## Replay a failure

A timeout shows the last failed check, the cursor and the screen.

```text
waitFor timed out after 4000 ms: No region matched text "Saved"
Screen 40×6 · cursor row 1, column 16
0 │ Unsaved changes
1 │ Overwrite? [yn]
```

For a command, `withTerminal` and the [Vitest fixture](docs/test-runners.md)
save a [trace on failure](docs/debugging-failures.md). Bare `await using`
handles cleanup but cannot see a failed assertion in the test body.

To record Enter in the picker above, wait for the confirmation inside
`capture` so the clip includes the redraw.

```ts
import { writeFile } from 'node:fs/promises';
import { render } from 'ghostwright/viewer';

const clip = await terminal.capture(async ({ keyboard, screen }) => {
	await keyboard.press('Enter');
	await screen.findByText('Applied Lagoon');
});

await writeFile('replay.html', await render(clip), { mode: 0o600 });
```

Open `replay.html` offline to step through the recording. The viewer uses
browser fonts. Screen assertions inspect Ghostty's cell grid.
With Vitest, you can also [open a capture in the test report](docs/test-runners.md#replay-a-capture-in-vitest).

**Keep artifacts private.** Traces can include input. Recording data can
include echoed secrets and output erased before capture began.
[Check what gets saved](docs/scoped-execution.md#what-gets-saved) ·
[Capture examples](examples/README.md#capture-an-interaction)

## Requirements

Ghostwright is ESM and supports Node 22+, Bun 1.2+ and Deno 2.2+.
If your runtime lacks `await using`, call `close()` in `finally`.
Deno needs read access to package assets and permission to run the PTY
host and inherit environment variables.

The preview bundles PTY hosts for Linux and macOS on x64 and ARM64.
On Windows, use `streams()` or `createEmulator()`.

[Examples](examples/) · [Test runners](docs/test-runners.md) ·
[Input recipes](docs/interaction-recipes.md) · [Extensions](docs/extensions.md) ·
[Architecture](docs/architecture.md) · [Agent guide](AGENTS.md)
