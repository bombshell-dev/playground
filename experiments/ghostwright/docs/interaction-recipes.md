# Interaction recipes

These recipes use the async API. With Effection, import `withTerminal` from `ghostwright/effection` and replace `await` with `yield*`; operation names and semantics remain the same.

## Start with streams

Pass `terminal.appIO` to an application that accepts Node streams. The [theme picker](../examples/in-process/theme.test.ts) exercises this path without a subprocess. Pass the app a fresh pair of streams for every test.

```ts
import { createTerminal } from 'ghostwright';
import { chooseTheme } from './theme.ts';

await using terminal = await createTerminal();
terminal.run(() => chooseTheme(terminal.appIO));
await terminal.screen.findByText('Midnight', { style: { bold: true } });
await terminal.keyboard.press('Enter');
await terminal.screen.findByText('Applied Midnight');
```

## Launch an interactive command

```ts
await withTerminal(
	{
		command: 'my-cli',
		args: ['--interactive'],
		cwd: process.cwd(),
		env: { APP_MODE: 'test' },
		viewport: { columns: 80, rows: 24 },
	},
	async (terminal) => {
		await terminal.screen.findByText('Ready');
	},
);
```

The callback owns the session. Normal return, throw, assertion failure, and cancellation all close the terminal and application process group before the outer operation completes.

## Type into a canonical shell prompt

```ts
await terminal.screen.findByText('Name: ');
await terminal.keyboard.type('Ada');
await terminal.keyboard.press('Enter');
await terminal.screen.findByText('Hello, Ada!', { settleMs: 100 });
```

`keyboard.type()` sends user key input without an implicit delay. `Enter` is a separate key action.

## Keyboard shortcuts

```ts
await terminal.keyboard.press({ key: 'c', control: true });
await terminal.keyboard.press({ key: 'Tab', shift: true });
await terminal.keyboard.press({ key: 'x', alt: true });
```

The equivalent string form is also accepted:

```ts
await terminal.keyboard.press('Ctrl+c');
await terminal.keyboard.press('Shift+Tab');
await terminal.keyboard.press('Alt+x');
```

Recognized modifier prefixes are `Shift+`, `Ctrl+`/`Control+`, `Alt+`/`Option+`, and `Cmd+`/`Command+`/`Super+`/`Meta+`, in any case. The key itself keeps its case, since case is significant for characters.

Unknown key names throw `InvalidKeyError` immediately rather than encoding nothing and surfacing later as an assertion timeout. Valid keys are the functional names (`Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `Home`, `End`, `PageUp`, `PageDown`, the four arrows), `F1`-`F25`, or any single character. Editors suggest named keys. The API also accepts characters and chords, so validation still runs when you press a key.

Keyboard encoding uses current Ghostty terminal modes, including application cursor keys, backarrow mode, and Kitty keyboard flags.

User Control-C is terminal input. In canonical mode with `ISIG`, line discipline normally delivers `SIGINT`; in raw mode the application receives byte `0x03`. Administrative signaling is separate:

```ts
await terminal.process.signal('SIGINT', 'child');
await terminal.process.signal('SIGTERM', 'process-group');
```

## Paste

```ts
await terminal.keyboard.paste('first line\nsecond line');
```

Paste uses Ghostty paste encoding and active bracketed-paste mode. It is not implemented as delayed key-by-key typing.

Redact sensitive input from traces:

```ts
await terminal.keyboard.type(secret, { trace: 'redact' });
await terminal.keyboard.paste(secret, { trace: 'redact' });
```

Application output can still expose the value.

## Raw bytes

```ts
await terminal.keyboard.write(new Uint8Array([0x1b, 0x5b, 0x41]));
```

Use raw input only when exact bytes are part of the test. Prefer `press`, `type`, or `paste` for mode-aware interaction.

## Click visible text

```ts
import { textLocator } from 'ghostwright';

const action = await terminal.mouse.click(textLocator('Save', { exact: true }));

await terminal.revisions.collect({
	since: action,
	until: (snapshot) => snapshot.lines.some((line) => line.text.includes('Saving')),
});
await terminal.screen.findByText('Saved', { settleMs: 100 });
```

The locator resolves to cell geometry and performs ordinary terminal mouse behavior. If mouse reporting is disabled, no bytes are delivered to the child and the receipt reports `bytesWritten: 0`.

A locator action waits for a visible target and fails immediately on ambiguity. The application controls mouse reporting. `hover`, `click`, `doubleClick`, `down`, `up`, and `wheel` all accept a point or a locator. Drag resolves both endpoints once before pressing the button, as in `await mouse.drag(textLocator('File'), textLocator('Archive'))`. Its destination can also be a point or an offset such as `{ by: { columns: 8, rows: 0 } }`. Invalid destinations fail before button-down.

## Coordinate mouse interaction

```ts
await terminal.mouse.hover({ column: 10, row: 4 });
await terminal.mouse.down({ column: 10, row: 4 }, { button: 'left' });
await terminal.mouse.up({ column: 10, row: 4 }, { button: 'left' });

await terminal.mouse.drag({ column: 2, row: 3 }, { column: 20, row: 3 }, { button: 'left' });
```

For terminal mouse reports, Shift, Alt/Option and Ctrl use the protocol modifier bits. Super/Command is available for display-only hover when mouse reporting is disabled. Asking to encode it in a mouse report raises `UnsupportedModifierError` (`GW_UNSUPPORTED_MODIFIER`). Desktop shortcut behavior depends on the frontend and platform.

Coordinates are zero-based terminal cells. Out-of-range coordinates fail before input is sent.

## Wheel

```ts
await terminal.mouse.wheel({ column: 10, row: 4 }, { deltaRows: 1 });
await terminal.mouse.wheel(textLocator('Results'), { deltaColumns: -1 });
```

At least one axis must have a nonzero integer delta. Positive row deltas scroll down and negative deltas scroll up. `deltaColumns` sends horizontal wheel input.

## Resize

```ts
await terminal.resize({
	columns: 100,
	rows: 30,
});

await terminal.waitFor(
	() => expect(terminal.screen.current().viewport).toMatchObject({ columns: 100, rows: 30 }),
	{ timeoutMs: 5_000, settleMs: 100 },
);
```

Ghostwright updates both the Ghostty engine and kernel PTY dimensions. The foreground process group receives ordinary `SIGWINCH`; no synthetic resize sequence is injected into stdin.

## Process status and exit

```ts
const running = terminal.process.status();

const status = await terminal.process.waitForExit({
	timeoutMs: 5_000,
});

expect(status.exitCode).toBe(0);
expect(status.signal).toBeNull();
expect(status.ptyEof).toBe(true);
```

Direct-child exit and PTY EOF are tracked separately. Ghostwright drains final output before completing exit waits.

## Read cells and styles

```ts
const snapshot = terminal.screen.current();
const cell = terminal.screen.getCell({ column: 4, row: 2 });

expect(cell.text).toBe('A');
expect(cell.style.bold).toBe(true);
expect(cell.style.foreground).toEqual({
	kind: 'palette',
	index: 42,
});
```

Wide leading cells have `width: 2`. Their continuation cell has `width: 0`, `continuation: true`, and empty text. Combining codepoints remain together in the leading cell's grapheme string.

## Verify alternate-screen restoration

A strong outside-in conformance scenario is:

1. Launch interactive Bash.
2. Print `hello world` on the primary screen.
3. Open vi and verify the alternate buffer is active.
4. Exit vi with Escape, `:q!`, Enter.
5. Verify the primary buffer is active and `hello world` is still visible.

Runnable versions:

- [`../examples/async/bash-vi-roundtrip.test.ts`](../examples/async/bash-vi-roundtrip.test.ts)
- [`../examples/effection/bash-vi-roundtrip.test.ts`](../examples/effection/bash-vi-roundtrip.test.ts)

## Effection form

```ts
import { run } from 'effection';
import { withTerminal } from 'ghostwright/effection';

await run(function* () {
	return yield* withTerminal(options, function* (terminal) {
		yield* terminal.screen.findByText('Ready');
		yield* terminal.keyboard.press('Enter');
		yield* terminal.screen.findByText('Done', { settleMs: 100 });
	});
});
```

Effection cancellation halts the scoped operation and triggers the same terminal and process-group cleanup as the async facade.
