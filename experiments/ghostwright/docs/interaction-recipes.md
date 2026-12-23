# Interaction recipes

These recipes use the async API. With Effection, import `withTerminal` from `ghostwright/effection` and replace `await` with `yield*`; operation names and semantics remain the same.

## Test an interactive app in process

Pass `terminal.appIO` to an application that accepts Node streams. For the [theme picker](../examples/in-process/theme.test.ts), use a private PTY to check that arrow keys work before Enter. Use `streams()` for a component that needs no kernel input processing.

```ts
import { createTerminal } from 'ghostwright';
import { chooseTheme } from './theme.ts';

await using terminal = await createTerminal();
terminal.run(() => chooseTheme(terminal.appIO));
await terminal.screen.findByText('Midnight', { style: { bold: true } });
await terminal.keyboard.press('ArrowDown');
await terminal.screen.findByText('Lagoon', { style: { bold: true } });
await terminal.keyboard.press('Enter');
await terminal.screen.findByText('Applied Lagoon');
```

## Step through a draw

Both modes start immediately. With `terminal.run(echo)`, Ghostwright flushes
each draw and resumes the generator with `undefined`. The app can wait for
input or use its own clock. Plain callbacks run without checkpoints.

With `{ manual: true }`, the generator pauses at each yield. Await
`app.ready` before sending keys so the app has enabled raw mode and the
initial draw is visible. Each `app.next()` resumes the generator once.
You can request the next draw before sending the input it needs.

```ts
import { createTerminal, type AppIO } from 'ghostwright';

async function* echo({ input, output }: AppIO) {
	const wasRaw = input.isRaw;
	input.setRawMode(true);
	try {
		output.write('Key: ');
		yield;
		for await (const bytes of input.iterator({ destroyOnReturn: false })) {
			output.write(bytes);
			yield;
		}
	} finally {
		input.setRawMode(wasRaw);
	}
}

await using terminal = await createTerminal();
const app = terminal.run(echo, { manual: true });
await app.ready;

const clip = await terminal.capture(async ({ keyboard, frame }) => {
	await frame(0, () => app.ready);
	await frame(125, async () => {
		const echoed = app.next();
		await keyboard.press('a');
		await echoed;
		expect(terminal.screen.getByText('Key: a')).toBeVisible();
	});
});
```

A checkpoint drains the writes preceding that yield. A single input read
can contain several keys or part of a sequence. For structured input, let
the application's parser decide when a draw is ready. See the
[TTY example](../../../packages/tty/test/transition.test.ts), which passes
`nextDeltaMs` from `animate()` into `app.next()` and checks the resulting
screen. The test controls recording timestamps through `frame()` or
`animate()`. A checkpoint by itself adds no timestamp.

### Effection checkpoints

Use `yield value` in an async generator and `yield* checkpoint(value)` in
an Effection operation. Both receive the next value from `app.next()` in
manual mode.
The handle's futures support both `await` and `yield*`.

```ts
const app = terminal.run<string, string>(
	function* ({ output, checkpoint }) {
		output.write('Ready');
		const label = yield* checkpoint('initial');
		output.write('\r' + label);
		yield* checkpoint('complete');
	},
	{ manual: true },
);

await terminal.execute(function* () {
	expect(yield* app.ready).toBe('initial');
	expect(yield* app.next('Saved')).toBe('complete');
});
```

Wait for the preceding draw before requesting another. Calling `next()`
while a draw is pending throws. If the application ends before a requested
draw, the future rejects. Application errors also reach the terminal owner.

If an Effection race cancels a checkpoint, a value already delivered by
`ready` or `next()` stays valid. The next call to `next()` resumes whichever
checkpoint is currently paused. It throws if none is waiting.

Closing the terminal ends stdin and cancels the application's Effection
scope. In an async generator, use the supplied `signal` to cancel other
blocking work. JavaScript cannot interrupt an arbitrary promise. If the
generator stays blocked for a second, `close()` rejects with
`GW_IN_PROCESS_CLEANUP` and releases the terminal.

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

Every mouse action accepts a point, a rectangle, or a locator. The application controls mouse reporting.

```ts
const bounds = { column: 3, row: 2, width: 5, height: 3 };
await mouse.click(bounds); // Center cell (5, 3)
await mouse.click({ column: 3, row: 2 }); // Top-left cell
```

Rectangles and locators target the center of the visible cells. Ties go to the left or upper cell. If the rectangle is offscreen, the action waits for it to intersect the viewport. Empty rectangles and ambiguous locators fail immediately.

Drag resolves both endpoints before pressing the button, as in `await mouse.drag(textLocator('File'), textLocator('Archive'))`. Its destination can also be an offset such as `{ by: { columns: 8, rows: 0 } }`. Invalid destinations fail before button-down.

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

Choose a grid or a pixel area at startup and on each resize. Both accept
optional cell dimensions in whole pixels. They default to 10×20.

```ts
await using terminal = await createTerminal({
	viewport: { columns: 80, rows: 24, cellWidth: 9, cellHeight: 19 },
});

// Keep the 9×19 cells. The new window fits 100 columns and 30 rows.
await terminal.resize({ widthPixels: 900, heightPixels: 570 });
```

To reproduce a font change, use the cell sizes the terminal reports with
`CSI 16 t`. For example, Kitty 0.41.1 on Linux with 11.5 pt DejaVu Sans Mono
reported 9×19 at 96 DPI and 14×28 at 144 DPI. The same window now fits
64 columns and 20 rows.

```ts
await terminal.resize({ widthPixels: 900, heightPixels: 570, cellWidth: 14, cellHeight: 28 });
```

These dimensions control what the app sees. Native Ghostty screenshots use
the exporter's own font metrics. Its `pixelRatio` controls image density.

The app receives a `resize` event even if only the pixel dimensions change.
For a launched command the kernel sends `SIGWINCH` to the foreground process
group. Apps that enable mode 2048 also receive libghostty's size reports on
stdin.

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
