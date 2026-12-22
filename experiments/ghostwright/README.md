# Ghostwright

**Test a terminal UI by using it.** Press a key, scroll a list, resize the window, and check what appeared on screen. Ghostwright runs your app against Ghostty’s terminal engine, so your tests can read the same text, colors, and cursor positions a user sees.

[Quickstart](#run-your-first-test) · [Examples](examples/) · [Queries](docs/choosing-assertions.md) · [Input](docs/interaction-recipes.md) · [Debugging](docs/debugging-failures.md)

![A terminal theme picker. The highlight moves from Midnight to Lagoon to Orchid, then the prompt confirms “Applied Orchid”.](docs/theme.gif)

[Read the test](examples/in-process/theme.test.ts) · [View the theme picker](examples/in-process/theme.ts)

## Run your first test

With Node 24, install the latest [GitHub preview](https://github.com/bombshell-dev/playground/releases/tag/ghostwright-preview)
and run the bundled example from your project directory.

```sh
npm install -D https://github.com/bombshell-dev/playground/releases/download/ghostwright-preview/ghostwright.tgz
node node_modules/ghostwright/examples/first-test.mjs
```

The [example](examples/first-test.mjs) connects a readline prompt to Ghostwright,
types a name, presses Enter and checks the greeting. Copy it into your project
to try a different assertion. Import from `ghostwright` in your tests.

The unscoped npm name belongs to another project. Use the GitHub URL with
`npm install -D` or `pnpm add -D`. For a shared project, copy the **commit-pinned
install command** from the [preview release notes](https://github.com/bombshell-dev/playground/releases/tag/ghostwright-preview).
The moving preview URL can change and invalidate an existing lockfile.

The archive includes Ghostty's WASM engine for in-process tests.
The workflow tests this same archive on Linux x64, Windows x64, and both
Apple Silicon and Intel Macs. It bundles PTY hosts for Linux x64 and both
Mac architectures. On Windows use `createTerminal({ transport: streams() })`
or `createEmulator()`. Ghostwright doesn't have a ConPTY host yet.
For Linux arm64, [build locally](CONTRIBUTING.md#build-from-source).

## Run the examples

To work from source, install the [build prerequisites](CONTRIBUTING.md#build-from-source).

From the Playground root, run these commands once to build the terminal engine and the local PTY host.

```sh
pnpm install --frozen-lockfile
cd experiments/ghostwright
bun run setup
pnpm build
```

Try the picker with both transports and launch a separate CLI with one command.

```sh
bun test examples/in-process/theme.test.ts examples/async/simple-cli.test.ts
```

Run `bun test examples/capture` to try the [capture examples](examples/README.md#capture-an-interaction).
They include a frame-by-frame animation replay, a failed interaction and a
Kitty image drop over a PTY. For a stable replay path across reruns,
see [artifact retention and history](docs/scoped-execution.md#keep-a-replay-open-while-iterating).

[Using an earlier version of this experiment?](docs/migration.md)

## Test a TUI in process

On Linux and macOS, `createTerminal()` opens a private PTY by default.
The kernel handles raw mode, line editing and echo. The app runs in your
test process and receives ordinary Node streams through `terminal.appIO`.

The [theme picker](examples/in-process/theme.ts) used to forget to enable
raw mode. With isolated streams, ArrowDown moved the selection immediately.
With the PTY, the kernel echoed `^[[B` and buffered the key until Enter.
This test catches that bug by checking the bold row **before** pressing Enter.

```ts
import { expect, test } from 'vitest';
import 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { chooseTheme } from './theme.ts';

test('apply a theme', async () => {
	await using terminal = await createTerminal();
	const { appIO, screen, keyboard } = terminal;
	terminal.run(() => chooseTheme(appIO));

	const selected = { style: { bold: true } };
	await screen.findByText('Midnight', selected);
	await keyboard.press('ArrowDown');
	await screen.findByText('Lagoon', selected);
	await keyboard.press('Enter');
	expect(await screen.findByText('Applied Lagoon')).toBeVisible();
});
```

A PTY starts with echo and line buffering enabled. Apps that handle
individual keys should call `input.setRawMode(true)` and restore the previous
mode on exit. Output arrives asynchronously. Wait for the expected change
with `screen.findByText()` before inspecting a frame.

If the host is unavailable, opening the terminal fails. For Windows,
restricted environments or tests that need synchronous writes, import
`streams` from `ghostwright` and use `createTerminal({ transport: streams() })`.
The [picker test](examples/in-process/theme.test.ts) runs with both
`pty()` and `streams()`. [Compare their cost](PERFORMANCE.md#in-process-theme-picker).

`terminal.run` starts the app in the background. On disposal, Ghostwright
aborts `appIO.signal`, ends input and gives the app one second to finish.
The bundled Rust host owns both PTY descriptors. Use `launchTerminal()`
when the app needs a native file descriptor, a controlling terminal, OS
signals or process isolation. See the [connection details](docs/architecture.md).

### Step through an application

By default, `terminal.run(app)` starts the app and continues through every
draw. Each async generator yield flushes output to the screen and resumes
with `undefined`. The app controls its own timing.

Pass `{ manual: true }` to pause the same generator after each draw.
`app.ready` gives you the first yield. `app.next(value)` sends a value back
and waits for the next yield. Both wait for the application's output to
reach the screen, so you can inspect the frame immediately.

```ts
const app = terminal.run<string, string>(
	async function* ({ output }) {
		output.write('Ready');
		const label = yield 'initial';
		output.write('\r' + label);
		yield 'complete';
	},
	{ manual: true },
);

await app.ready;
await app.next('Saved');
expect(terminal.screen.getByText('Saved')).toBeVisible();
```

See [how to wait for input and capture frames](docs/interaction-recipes.md#step-through-a-draw)
or the [TTY transition test](../../packages/tty/test/transition.test.ts).

### Test a renderer directly

When you already have the bytes a renderer produced, feed them to Ghostty.
Each write updates the screen before it returns.

```ts
import { createEmulator } from 'ghostwright';

await using emulator = await createEmulator({ viewport: { columns: 20, rows: 3 } });
emulator.write('\x1b[1mSave');
emulator.screen.getByText('Save', { style: { bold: true } });

const clip = await emulator.capture(async ({ frame }) => {
	await frame(0, () => {});
	await frame(125, ({ write }) => write('\rSaved'));
});
```

`createEmulator()` accepts strings and byte arrays. It supports resize,
locators, history, graphics and capture. It starts no app or PTY, so it has
no keyboard or mouse and discards replies to terminal queries. See the
[volume slider](examples/capture/animation.test.ts) for a complete test.

## Compare a screen across runs

With [Vitest or Jest](docs/test-runners.md#snapshot-a-terminal-screen), wait
for the frame you care about and snapshot it once.

```ts
await screen.findByText('Applied Orchid');
expect(screen).toMatchScreenSnapshot('confirmation');
```

Review the terminal picture and cell ranges in your runner's `.snap` file.
Changes to a color or a link destination show up even when the words stay
the same. Use `toMatchTextSnapshot()` when only the text and layout matter.

## Test a command in a real terminal

Use a pseudoterminal (PTY) for a compiled binary, interactive shell, or any CLI that needs a real TTY. This complete test runs with Node’s built-in test runner and a POSIX shell.

```js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withTerminal } from 'ghostwright';

test('greet the visitor', async () => {
	const options = {
		command: '/bin/sh',
		args: ['-c', `printf 'Name? '; read -r name; echo "Hello, $name!"`],
	};

	await withTerminal(options, async ({ screen, keyboard, process }) => {
		await screen.findByText('Name?');
		await keyboard.type('Ada');
		await keyboard.press('Enter');

		const greeting = await screen.findByText('Hello, Ada!');
		assert.equal(greeting.text(), 'Hello, Ada!');
		assert.equal((await process.waitForExit()).exitCode, 0);
	});
});
```

Replace the command and arguments with your executable. Ghostwright launches it directly. Use `await using terminal = await launchTerminal(options)` when you want to own the session yourself. Both forms clean up the child process group and the emulator.

## Read the screen

Queries search visible terminal cells, one physical row at a time. A wide character can occupy two columns. A label overwritten by a redraw disappears from the current screen.

| What you need       | One match                             | All matches                            |
| ------------------- | ------------------------------------- | -------------------------------------- |
| Require a match now | `screen.getByText('Open')`            | `screen.getAllByText('Open')`          |
| Allow no matches    | `screen.queryByText('Open')` → `null` | `screen.queryAllByText('Open')` → `[]` |
| Wait for a match    | `await screen.findByText('Open')`     | `await screen.findAllByText('Open')`   |

Single-result queries require a unique match. Use `within`, `style`, or `exact` to narrow the search. Each result keeps a frozen view of the screen from that moment. Query again inside `waitFor` to check a changing value.

```ts
const { keyboard, screen, waitFor } = terminal;
await keyboard.press('Ctrl+s');
await screen.findByText('Saved');
await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
```

A **locator** is a reusable search. Pass it to `screen.getBy`, `queryBy`, `findBy`, their plural forms, or the mouse. Ghostwright resolves the target against the current screen when you act.

```ts
import { textLocator } from 'ghostwright';

const { mouse, screen } = terminal;
const results = textLocator('Search results');
await screen.findBy(results);
await mouse.wheel(results, { deltaRows: 3 });
await mouse.click(textLocator('Open'));
```

Input respects the app’s current terminal modes. The app must enable mouse reporting to receive clicks, drags, and wheel events. The [mouse recipes](docs/interaction-recipes.md#click-visible-text) show how to target text or terminal cells.

Ghostty starts with the mouse pointer shape `text`. An app can change it
with OSC 22 without changing any text on the screen. The text insertion
cursor lives at `screen.current().cursor`.

```ts
await terminal.mouse.hover(textLocator('Open'));
await terminal.waitFor(() => expect(terminal.screen.current().pointer.shape).toBe('pointer'));
```

The shape tells you what the terminal currently uses. If the app explicitly
requests `text` while that shape is already active, the screen stays the
same. Check `screen.rawOutput()` to verify the command itself.

## Replay a terminal without starting the app

A recorder works with both `createTerminal` and `launchTerminal`. Take a
snapshot before cleanup to preserve the last application frame, or after
cleanup to include the terminal restoration bytes.

```ts
import { createRecorder, createTerminal, replayRecording, textLocator } from 'ghostwright';

const recorder = createRecorder();
{
	await using terminal = await createTerminal({ extensions: [recorder] });
	terminal.appIO.output.write('see docs now');
	await terminal.screen.findByText('docs');
	await terminal.mouse.hover(textLocator('docs'), { control: true });
}

const recording = recorder.snapshot();
for await (const { event, screen, pointer } of replayRecording(recording)) {
	console.log(event.timestamp, screen.lines[0].text, pointer?.column);
}
```

You can also call `recordingFor(screen)` while the terminal is open.
It reads the same recorder, including mouse movements since the last redraw.
Save with `JSON.stringify(recording)` and load with `parseRecording(json)`.
To extract a recording from a PTY trace, call `(await replayTrace(path)).toRecording()`.
Each capture includes its backend identity, initial viewport, output, resizes
and mouse gestures. For an exact emulator match, use
`replayRecording(recording, { requireMatchingBackend: true })`. By default
you can replay the same recording on different backends.

The recorder excludes keyboard input and private extension descriptions.
**The PTY echoes input by default.** Echoed text is part of recorded output. Only replay trusted recordings.
See [recording semantics](docs/architecture.md#display-recordings).

### Step through a recording

Use `ghostwright/viewer` to save a standalone HTML file. It opens offline
and includes playback speed, a frame slider and a cell color inspector.

```ts
import { writeFile } from 'node:fs/promises';
import { createRecorder, createEmulator } from 'ghostwright';
import { renderRecordingHtml } from 'ghostwright/viewer';

const recorder = createRecorder();
await using terminal = await createEmulator({ extensions: [recorder] });
terminal.write('Waiting');
recorder.markFrame(0);
recorder.markFrame(125); // The second draw emitted no bytes.
terminal.write('\rReady  ');
recorder.markFrame(250);

const html = await renderRecordingHtml(recorder.snapshot(), { title: 'Loading' });
await writeFile('replay.html', html, { mode: 0o600 });
```

For a simulation, call `markFrame(elapsedMilliseconds)` after each draw.
A mark includes all writes so far. With no marks, the viewer follows the
original display events and their capture timestamps. Equal timestamps
are individually accessible by stepping. Pass `failure` with the assertion
message to open on the final draw. Treat the HTML as sensitive test output.

The portable preview uses browser fonts and approximate terminal colors
for palette entries. It omits graphics, cursor and pointer overlays.
For actual glyph pixels, the Playground native Ghostty renderer can export
the same viewer with PNGs.

## Read earlier output

Screen queries cover the visible viewport. Use `await terminal.history.read()`
to page through scrollback or `await terminal.history.findText('Ready')`
to search earlier rows. Use `terminal.screen.revisions({ since })` to inspect
changes to the visible grid since an action.

## When a test fails

Catch `GhostwrightError` from `ghostwright` to inspect the error code.
For a specific error class, import it from `ghostwright/errors`.

A timeout includes the last failed check, cursor position, and numbered rows. For example, a missing confirmation might leave this prompt on screen.

```text
waitFor timed out after 4000 ms: No region matched text "Saved"
Screen 40×6 · cursor row 1, column 16
0 │ Unsaved changes
1 │ Overwrite? [yn]
```

For a PTY, `withTerminal` and the [Vitest fixture](docs/test-runners.md) also save a replayable trace on failure. A bare `await using` scope handles cleanup but cannot see an assertion thrown by the test body. Use `trace: 'on'` to keep every run or `trace: 'off'` for sensitive sessions.

**Treat commands and artifacts as sensitive.** Commands run with your permissions. Traces can include application output, paths, and input. [Learn about redaction and replay](docs/debugging-failures.md).

## Explore further

- [Integrate Deno, Vitest, Jest, or Effection](docs/test-runners.md) and use your runner’s own assertions.
- [Check styles, cursor position, and transient output](docs/choosing-assertions.md) across redraws.
- [Capture a sequence](docs/scoped-execution.md) to check intermediate states during a redraw.
- [Write a custom locator or matcher](docs/scoped-execution.md#matchers) and [extend keyboard or emulator behavior](docs/extensions.md).
- [Give a coding agent a black-box testing workflow](AGENTS.md).
- [Read the architecture](docs/architecture.md) or [build from source](CONTRIBUTING.md).

## Runtime and platform notes

Ghostwright is ESM. Runtime minimums are Node 22, Bun 1.2, or Deno 2.2. Use a toolchain that supports `await using`, or call `close()` in a `finally` block. Deno needs read access to package assets and, for PTYs, permission to run the host and inherit environment variables.

In-process tests use bundled WebAssembly. PTY tests also need the native host for your platform. The PTY targets are Linux and macOS on x64 and arm64. Local development packages usually contain only the host they were built on.

Assertions describe the terminal grid. Fonts and GPU rendering are outside the test. A PTY can combine several writes in one read, so only states that reach the emulator separately can be captured as distinct revisions.
