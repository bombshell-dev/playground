# Move an existing test to the screen API

Ghostwright now uses the same queries and input methods for an app running on injected streams and a command running in a pseudoterminal (PTY). This changes the entry points and removes the old locator assertions.

## Update imports first

| Earlier experiment                                  | Current API                                                       |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| `withTerminalAsync` or `ghostwright/async`          | Import `withTerminal` from `ghostwright`                          |
| Generator-based `withTerminal`                      | Import `withTerminal` from `ghostwright/effection`                |
| `expectTerminal`                                    | Use your runner's `expect` or Node's `assert`                     |
| `terminal.getByText('Ready')` as a reusable locator | `textLocator('Ready')`                                            |
| `await expectTerminal(locator).toBePresent()`       | `await screen.findBy(locator)`                                    |
| `await expectTerminal(locator).toBeAbsent()`        | `await waitFor(() => expect(screen.queryBy(locator)).toBeNull())` |
| `await locator.click()`                             | `await mouse.click(locator)`                                      |
| `await mouse.move(point)`                           | `await mouse.hover(point)`                                        |
| `await mouse.wheel({ ...point, deltaRows: 3 })`     | `await mouse.wheel(point, { deltaRows: 3 })`                      |
| `screen.scrollback()`                               | `(await terminal.history.read()).lines`                           |
| Specific error classes from `ghostwright`           | Import them from `ghostwright/errors`                             |
| `composeOperation` and `createKeyboardOperations`   | Import them from `ghostwright/effection`                          |
| `trace.recording`                                   | `trace.toRecording()`                                             |

The root `withTerminal` now takes an async callback. Move generator imports before converting any assertions. The [shell examples](../examples/README.md#drive-a-real-command) show both forms side by side.

## Use rectangles directly

The `regionLocator()` export was removed. Use `screen.region(bounds)` to inspect a draw, `mouse.click(bounds)` to target the visible center, and `settled(bounds, 100)` to watch those coordinates across draws. For a text condition within a fixed area, use `textLocator('Saved', { within: bounds })` with an in-bounds rectangle.

**Breaking change** — passing a rectangle variable to a mouse action used to target the top-left cell. To keep that behavior, pass only the coordinates.

```ts
const { column, row } = bounds;
await mouse.click({ column, row });
```

## Decide when to query

Here is a command test using the earlier API.

```ts
import { expectTerminal, withTerminalAsync } from 'ghostwright';

await withTerminalAsync(options, async (terminal) => {
	await expectTerminal(terminal.getByText('Ready')).toBePresent();
	await terminal.keyboard.press('Enter');
	await expectTerminal(terminal.getByText('Saved')).toBeStable();
});
```

With the screen API, wait for readiness, send input once, and require the confirmation to remain visible through 100 ms of visual quiet.

```ts
import { withTerminal } from 'ghostwright';

await withTerminal(options, async ({ screen, keyboard }) => {
	await screen.findByText('Ready');
	await keyboard.press('Enter');
	await screen.findByText('Saved', { settleMs: 100 });
});
```

A query result keeps the cells it saw. To follow a changing control, reuse a locator and query again inside `waitFor`. Use [revision history](choosing-assertions.md#check-fleeting-output) if the output might disappear before the next query.

## Connect an app directly

**Breaking change** — `createTerminal()` now opens a private PTY. The app
still runs in the test process with `terminal.run(() => main(terminal.appIO))`.
The kernel echoes input and buffers it until Enter unless the app enables
raw mode. Wait for a visible change with `await screen.findByText('Ready')`
after writing output or sending input.

- For the previous behavior, import `streams` from `ghostwright` and pass
  `{ transport: streams() }`. This also works on Windows and without host
  execution permission.
- For synchronous renderer tests, use `createEmulator()` and call
  `emulator.write(bytes)`.
- For process exit or signals, use `launchTerminal()`.

[Try the theme picker](../examples/in-process/theme.test.ts) or [register terminal matchers](test-runners.md) with Jest or Vitest.

## Choose a grid or a pixel area

If a viewport specifies both a grid and total pixels, choose which one
to keep fixed. For 80 columns and 24 rows in 720×456 pixels, either form
gives the same result.

```ts
const grid = { columns: 80, rows: 24, cellWidth: 9, cellHeight: 19 };
const area = { widthPixels: 720, heightPixels: 456, cellWidth: 9, cellHeight: 19 };
```

Larger cells grow the window for `grid` and fit fewer columns and rows
in `area`. Existing grid-only calls still work. Snapshots and recordings
contain both dimensions. Use `ResolvedViewport` for that data.
