# CSS locators for Clack UI

Two panels both say **Ready**. After a keystroke, only the left panel should
change. A CSS locator tells Ghostwright where to look. The assertion reads the
cells Ghostty rendered in that region.

```ts
import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal, streams } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { panels } from './test/fixtures/panels.ts';

test('only the left panel updates', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [clackTtyExtension()],
	});
	const { appIO, screen, keyboard, waitFor } = terminal;
	terminal.run(() => panels({ ...appIO, extensions: [semantic()] }));

	const left = locator('#left-panel').locator('[data-slot="value"]');
	const right = locator('#right');
	expect(await screen.findBy(left)).toContainText('Ready');
	expect(screen.getBy(right)).toContainText('Ready');

	await keyboard.type('n');
	await waitFor(() => {
		expect(screen.getBy(left)).toContainText('Updated');
		expect(screen.getBy(right)).toContainText('Ready');
	});
});
```

## Test the app directly

The [Hello World CLI](../hello-world/src/hello-world.ts) and its
[test](../hello-world/test/hello-world.test.ts) import the same
[helloWorld function](../hello-world/src/app.ts). It takes Node streams, creates
the Clack UI and handles input. For a text assertion, Ghostwright alone is enough.

```ts
import { helloWorld } from '../hello-world/src/app.ts';

await using terminal = await createTerminal();
const { appIO, screen, keyboard } = terminal;
terminal.run(() => helloWorld(appIO));

expect(await screen.findByText('Hello, World!')).toBeVisible();
await keyboard.press('Tab');
await keyboard.type('Sam');
expect(await screen.findByText('Hello, Sam!')).toBeVisible();
```

For CSS selectors, register `clackTtyExtension()` on the terminal and pass
`extensions: [semantic()]` to the app, as in the panels example above.
Both versions run in the test process. When the test scope ends, Ghostwright
aborts `appIO.signal` and waits for the app to finish cleaning up.

## Test a standalone CLI

Use `launchTerminal` for [process-level checks](../hello-world/test/cli.test.ts)
such as exit status or terminal mode. This is the path that starts a PTY
sidecar. The CLI opts into `semantic()` with `CLACK_UI_SEMANTIC=1` and the
test registers `clackTtyExtension()`. Both paths send terminal bytes to the
app's own input handler.

## Run it

Follow [Ghostwright’s build prerequisites](../../experiments/ghostwright/CONTRIBUTING.md#build-from-source).
From the Playground root, run

```sh
pnpm install --frozen-lockfile
(cd experiments/ghostwright && bun run setup && pnpm build)
pnpm test:clack
pnpm --filter @ghostwright/hello-world start
```

The workspace pins the [UI render extension preview](https://github.com/bombshell-dev/ui/pull/190).
The integration packages use that preview independently of older Playground examples.

## What the selector knows

- The app installs `semantic()` to append a description of each frame to the
  terminal write. Ghostwright installs `clackTtyExtension()` to pair that
  description with the screen at the same byte boundary. Create a fresh
  producer for each independent UI session.
- Select by element, ID, class, explicit attributes, document relationships,
  `:focus` or `:focus-within`. Chaining searches descendants in the DOM.
  Use `.nth(0)` when document order is intentional. Single-result queries
  reject ambiguous matches.
- Attributes include empty strings and authored `style` values. The adapter
  does not synthesize computed styles, edited input values or text nodes.
  Assertions such as `toContainText` and `toContainCursor` inspect cells.
  DOM focus alone cannot prove that a caret is visible.
- An inline element can be part of a selector. A final target without a
  rendered box raises `GW_CLACK_NO_GEOMETRY`. A missing match returns
  `null` from `queryBy`. Missing metadata raises `GW_QUERY_UNAVAILABLE`.
  Text queries work with metadata disabled.

## Keep metadata opt-in

The example commands enable the producer only with `CLACK_UI_SEMANTIC=1`.
The OSC 7777 `clack.ui` payload contains every explicit attribute, including
values that may be hidden on screen. Use synthetic data and treat raw terminal
output and failure traces as sensitive.
