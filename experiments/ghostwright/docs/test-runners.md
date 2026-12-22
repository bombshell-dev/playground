# Use your test runner

Ghostwright's core imports no test runner. Use ordinary assertions on `region.text()`, `region.bounds`, `region.cells()`, and `region.cursor()`, or register the terminal matchers.

## Deno

Pass your project's `@std/expect` to `withTerminalMatchers` once in a shared test module. It registers the region matchers on that copy of `expect` and returns it with TypeScript definitions. Ordinary assertions and `.not` still work.

```ts
import { expect as base } from 'jsr:@std/expect@1';
import { createEmulator } from 'ghostwright';
import { withTerminalMatchers } from 'ghostwright/deno';

const expect = withTerminalMatchers(base);

Deno.test('the status is green and bold', async () => {
	await using terminal = await createEmulator();
	terminal.write('\x1b[1;32mReady\x1b[0m');
	const status = terminal.screen.getByText('Ready');
	expect(status).toHaveStyle({ bold: true, foreground: 'palette:2' });
});
```

With the preview installed in `node_modules`, run `deno test --allow-read --node-modules-dir=manual`. The adapter provides the region matchers below. For screen snapshots, pass `formatScreenSnapshot(screen)` from `ghostwright/matchers` to your snapshot assertion.

For the default `createTerminal()` connection, Deno also needs `--allow-env` and
permission to run the host for your platform, for example
`--allow-run=./node_modules/ghostwright/artifacts/pty-host-linux-x64`.
The [private PTY test](../test/runner-fixtures/deno-pty.fixture.mts) uses
the same packaged host as Node and Bun.

## Vitest and Jest

Import `ghostwright/vitest` or `ghostwright/jest` once in your setup file or test module. The Vitest adapter uses the snapshot helpers in Vitest 4.1.3 or newer. For Jest, install `jest-snapshot` alongside `@jest/globals` at your Jest version. Both adapters register these matchers on the runner's own `expect`.

## Region matchers

| Matcher                        | Checks                                                |
| ------------------------------ | ----------------------------------------------------- |
| `toBeVisible()`                | At least one on-screen cell lacks the invisible style |
| `toContainText(text)`          | Visible text in a region                              |
| `toHaveStyle(style)`           | Style on every leading cell                           |
| `toHaveTextStyle(text, style)` | A complete occurrence with the requested style        |
| `toHaveEdgeStyle(edge, style)` | The full edge, including clipping checks              |
| `toContainCursor()`            | A visible terminal cursor inside the region           |
| `toMatchRegion(matcher)`       | A custom inspection of the evidence                   |

Matchers run once. Query inside `waitFor` to check for changes. Use `expect(screen.queryByText('Error')).toBeNull()` for absence. A query returning `null` also passes `.not.toBeVisible()`.

When text matches but its style differs, the failure shows the first mismatched cell's zero-based row and column, foreground, background and requested attributes.

## Snapshot a terminal screen

Wait for the application to finish drawing before you take a snapshot.
This test uses a fixed viewport so changes to the layout show up in review.

```ts
import { expect, test } from 'vitest';
import 'ghostwright/vitest';
import { createEmulator } from 'ghostwright';

test('the status is green and bold', async () => {
	await using terminal = await createEmulator({ viewport: { columns: 12, rows: 2 } });
	const { write, screen } = terminal;
	write('\x1b[1;32mReady\x1b[0m');

	expect(screen).toMatchScreenSnapshot('status');
});
```

The runner stores this text in its normal `.snap` file.

```text
12×2  cursor=block at 0:5  pointer=text

0 │ Ready

0:0-4 bold fg=palette:2
```

Coordinates are zero-based. The last line says that columns 0 through 4 of
row 0 are bold and use foreground palette entry 2. Truecolor values use hex.
Style ranges count terminal cells, so a wide character occupies two columns.
The baseline also records soft wraps, selection, OSC 8 link destinations,
styled blank cells, the visible text cursor and the current mouse shape.
Ghostty starts at `pointer=text` even before an app sends a pointer command.
Review URLs and visible output for secrets before committing.

Use `expect(screen).toMatchTextSnapshot('label')` for just the text. Both
matchers preserve indentation and interior blank lines. They omit right
padding and trailing empty lines from the text. Pass `screen.current()` to
assert against a saved frame after a redraw.

These matchers read a single frame. Keep them outside `waitFor`. They ignore
timing, revision numbers, scrollback, terminal modes and graphics. Font
rasterization and hover effects drawn by the desktop require pixel tests.

Run the test locally to create the baseline, then commit the `.snap` file.
After an intentional change, run `vitest run -u` or `jest -u` with the test
file path and review the diff. CI checks the committed baselines.

## Who owns cleanup?

Use `await using` or `try/finally` with `await terminal.close()` for explicit ownership. `withTerminal(options, body)` handles cleanup and reports a failed PTY callback to the tracer before closing.

Vitest owns terminals acquired through either fixture and joins application loops during cleanup. The PTY fixture also reports test failures to the tracer.

```ts
import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';

test('component renders', async ({ createTerminal }) => {
	const { appIO, screen } = await createTerminal();
	appIO.output.write('Ready');
	await screen.findByText('Ready');
	expect(screen).toMatchTextSnapshot();
});

test('CLI starts', async ({ launchTerminal }) => {
	const { screen } = await launchTerminal(options);
	expect(await screen.findByText('Ready')).toBeVisible();
});
```

For Jest, import `ghostwright/jest` to install the same immediate matchers. Use the callback helper for automatic failure artifacts. `ghostwright/matchers` exports `terminalMatchers` and `createRunnerMatchers(definitions)` for local `expect.extend(...)` integrations. Other runners can pass `formatTextSnapshot(screen)` or `formatScreenSnapshot(screen.current())` from `ghostwright/matchers` to their own snapshot assertion.

Effection users import `withTerminal` from `ghostwright/effection`; see the [Effection examples](../examples/effection/).

See [custom matchers](scoped-execution.md#matchers) for typed extensions and [failure artifacts](debugging-failures.md) for the trace policy.
