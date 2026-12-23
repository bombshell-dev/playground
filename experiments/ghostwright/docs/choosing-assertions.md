# Choosing locators and assertions

Start with `const { screen, keyboard, waitFor } = terminal`. An injected-stream terminal and a PTY expose the same queries. Use your runner's assertions on the returned evidence. The matcher examples below assume `import 'ghostwright/vitest'` or `import 'ghostwright/jest'`.

## Choose a query

| Question                                     | Example                                          |
| -------------------------------------------- | ------------------------------------------------ |
| Is there exactly one match now?              | `screen.getByText('Ready')`                      |
| Is the label absent now?                     | `expect(screen.queryByText('Error')).toBeNull()` |
| Has the label appeared?                      | `await screen.findByText('Ready')`               |
| How many labels are present, including zero? | `screen.queryAllByText('Open').length`           |
| Are there any matches now?                   | `screen.getAllByText('Open')`                    |
| Has at least one appeared?                   | `await screen.findAllByText('Open')`             |

Replace `ByText(text)` with `By(recipe)` for any locator. Single-result queries require a unique match. Immediate queries throw on ambiguity. A finder keeps retrying until the match is unique or the deadline expires. The plural finders return as soon as at least one match exists. To wait for a particular count, use `waitFor`.

```ts
await waitFor(() => expect(screen.queryAllByText('Open')).toHaveLength(2));
```

## Match visible text

Text queries search the visible viewport one physical row at a time. Matching is literal and case-sensitive. The default is a substring match. Exact matching removes trailing padding from the searched row. Terminal columns account for wide cells and combining marks.

```ts
import { textLocator } from 'ghostwright';

const prompt = await screen.findByText('Ready', { exact: true });
const right = { column: 40, row: 0, width: 40, height: 24 };
const open = screen.getByText('Open', { within: right });
const active = screen.getByText('Save', { style: { inverse: true } });
const second = screen.getBy(textLocator('Open').nth(1));
```

Prefer a meaningful region or style filter when order can change. Use `terminal.history.findText` for retained scrollback. For a control identified by its position relative to a visual landmark, use [a screen locator](scoped-execution.md#screen-locators).

## Inspect known coordinates

```ts
const mark = screen.cell(3, 2);
const panel = screen.region({ column: 0, row: 1, width: 20, height: 4 });
expect(mark).toHaveStyle({ bold: true });
expect(panel.edge('top')).toContainText('Save');
```

Both return a frozen inspection of the current draw. Coordinates are zero-based, in cells. `bounds` keeps the requested rectangle. `visibleBounds` is its intersection with the viewport. A fully offscreen region has no visible bounds, an empty `cells()` array and empty `text()`. Coordinates and dimensions must be safe integers, and dimensions must be nonnegative.

Use `screen.getCell({ column, row })` for a raw cell. It throws outside the viewport.

## Wait for a value to change

Read the region inside `waitFor` so each attempt sees the latest draw. A region saved before the action keeps its original contents.

```ts
const status = { column: 0, row: 0, width: 40, height: 1 };
await screen.findByText('Ready');
const before = screen.region(status);
await keyboard.press('Enter');
await waitFor(() => {
	expect(screen.region(status)).toContainText('Saved');
	expect(screen.queryByText('Saving')).toBeNull();
});
expect(before).toContainText('Ready');
```

A callback succeeds when it returns normally, even if its return value is `false`. Throw or assert to request another attempt. Keep actions outside the callback. Async callbacks finish before the next attempt starts.

## Wait for visual quiet

```ts
await screen.findByText('Saved', { settleMs: 100 });
await waitFor(() => expect(screen.queryByText('Loading')).toBeNull(), { settleMs: 100 });
```

`settleMs` measures time since the last visual change of the whole screen, including the cursor, styles, buffer, and viewport. Earlier quiet time counts. An absence check can therefore succeed before an application starts work. First establish that the action took effect, for example by waiting for a completion label.

The default timeout is 4000 ms. Set `assertionTimeoutMs` on the terminal or `timeoutMs` on an individual wait. Keep the test runner's timeout long enough to report a useful failure.

To ignore animation outside the status line, use `settled(regionLocator(status), 100)` as the capture condition. The locator reads the same coordinates on each draw. It won't follow the status line if it moves.

## Inspect styles, cells, and the cursor

```ts
expect(screen.getByText('Submit')).toHaveStyle({ inverse: true });
expect(screen.getByText('Error')).toHaveStyle({ foreground: '#ff0000' });
await waitFor(() => expect(screen.region(status)).toContainCursor({ visible: true }));
```

`toHaveStyle` checks all leading cells of the selected region. `toHaveTextStyle` checks a matching substring. `toHaveEdgeStyle` requires the entire specified edge. Use `match.bounds`, `match.visibleBounds`, `match.cells()`, and `match.cursor()` for geometry or custom assertions. Adapter metadata can identify a focused DOM element. A visible caret or highlight requires separate terminal evidence.

## Check fleeting output

Save the action receipt as an exclusive baseline. Collection checks retained revisions first, then listens for new ones. This still works when the progress message disappeared before the action resolved.

```ts
const since = await keyboard.press('Enter');
await terminal.revisions.collect({
	since,
	until: (snapshot) => snapshot.lines.some((line) => line.text.includes('Saving')),
});
await screen.findByText('Saved', { settleMs: 100 });
```

`screen.revisions({ since })` reads the retained range immediately. A baseline older than retained history raises `HistoryEvictedError`. Increase `history.maxRevisions` when the application produces many revisions.

For ordered region changes or metadata updates, start a [capture](scoped-execution.md) around the action. `sequence` requires separate observations. A PTY can combine multiple writes in a single read. Ghostwright can only check intermediate states that reached the emulator as distinct revisions or registered description boundaries.

## Fine-tune a wait

`findBy` and `waitFor` accept `timeoutMs`, `intervalMs`, `settleMs`, and an abort `signal`. Text finders accept search filters in the same object. A wait starts immediately. Observations trigger fresh attempts, and a 50 ms interval covers changes that produce no output. PTY exit alone does not end a generic wait. Cancellation or the deadline ends it.

Colors accept `'#rrggbb'`, `'rgb(r,g,b)'`, `'default'`, `'palette:N'`, or a structured `TerminalColor`. Omitted style fields are ignored.

## Scrollback and graphics

Scrollback searches retained Ghostty history. An application can also have its own virtual history outside this buffer. Pages default to 200 rows (maximum 1,000), and generation guards prevent mixed pagination after output or reflow:

```ts
const page = await terminal.history.read({ count: 200 });
const matches = await terminal.history.findText('tool completed', { direction: 'newest-first' });
```

`ScreenSnapshot.graphics` exposes active-screen renderer-ready Kitty placement/image metadata. The shipped deterministic profile accepts bounded direct raw RGB/RGBA/gray transfers (64 MiB per screen by default), hashes decoded pixels, and rejects file/shared-memory media. PNG transport/playback support is not enabled in this artifact. Graphics inspection proves Ghostty accepted and prepared image data for rendering; it does not prove font/GPU-composited pixels.
