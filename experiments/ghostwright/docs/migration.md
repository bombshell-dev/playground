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

If the app accepts streams, create a terminal with `await using terminal = await createTerminal()` and start the app with `terminal.run(() => main(terminal.appIO))`. The same screen, keyboard, and mouse calls apply. Use a PTY when testing process exit, signals, or kernel TTY behavior.

[Try the theme picker](../examples/in-process/theme.test.ts) or [register terminal matchers](test-runners.md) with Jest or Vitest.
