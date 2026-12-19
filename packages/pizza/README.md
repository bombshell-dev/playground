# Testing a pizza order with Ghostwright

A form can have the right fields and still look wrong. Start by checking the
box the terminal draws. Then follow the highlight as you tab through the form,
type an address and open the card dialog.

## 1. Check the border, spacing and title

The [first test](test/pizza.test.ts) uses a CSS locator to find the delivery
form. Every assertion reads the terminal cells inside that rectangle.

```ts
import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { pizza } from '../src/app.ts';

test('Pizza Delivery has a blue border and a cyan title', async () => {
	await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
	const { appIO, screen } = terminal;
	terminal.run(() => pizza({ ...appIO, extensions: [semantic()] }));

	const form = await screen.findBy(locator('form#delivery'));
	expect(form.text().split('\n')).toEqual([
		'┌─────────────────────────────────────────┐',
		'│ Pizza Delivery                          │',
		'│ name:        [                        ] │',
		'│ address:     [                        ] │',
		'│ [ Add card ]                            │',
		'└─────────────────────────────────────────┘',
	]);

	for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
		expect(form).toHaveEdgeStyle(edge, { foreground: '#3178c6' });
	}
	expect(form).toHaveTextStyle('Pizza Delivery', { foreground: '#00cdcd', bold: false });
});
```

The six lines check the box characters, padding and field alignment.
`toHaveEdgeStyle` checks every cell along each side, including the corners.
`toHaveTextStyle` checks the cyan title in regular weight. Change the blue
border to red and the text still matches, but the color assertion fails.

The test calls the same `pizza` function as the CLI. The app sends DOM bounds
with `semantic()`, and `clackTtyExtension()` uses them to locate the form.
[Vitest](vitest.config.ts) sets `COLORTERM=truecolor` so the app emits the
same RGB colors on different machines.

After [setup](../clack-tty/README.md#run-it), run the first test on its own.

```sh
pnpm --filter @ghostwright/pizza exec vitest run test/pizza.test.ts -t 'blue border'
```

## 2. Watch the highlight move

The [Tab test](test/pizza.test.ts) checks both ends of a focus change.
Address should turn white and Name should turn gray.

```ts
const active = { foreground: '#ffffff' };
const inactive = { foreground: '#a0a0a0' };
expect(await screen.findBy(locator('#name:focus'))).toHaveStyle(active);
expect(screen.getBy(locator('#address'))).toHaveStyle(inactive);

await keyboard.press('Tab');
expect(await screen.findBy(locator('#address:focus'))).toHaveStyle(active);
expect(screen.getBy(locator('#name'))).toHaveStyle(inactive);
```

`findBy` waits until Address has focus. `toHaveStyle` checks
the foreground color across the whole field. If the old field stays white,
the last assertion catches it.

## 3. Check where typing lands

Focus tells you which control is active. Does the terminal draw the cursor
there too? In the [typing test](test/pizza.test.ts), type a name, press Tab
and check the address field before typing into it.

```ts
expect(await screen.findBy(locator('#name:focus'))).toContainCursor();
await keyboard.type('Ryan');
await keyboard.press('Tab');

expect(await screen.findBy(locator('#address:focus'))).toContainCursor();
await keyboard.type('1 Main St');
await waitFor(() => {
	expect(screen.getBy(locator('#address'))).toContainText('1 Main St');
	expect(screen.getBy(locator('#name'))).toContainText('Ryan');
});
```

The fields already exist when you type. Use `waitFor` to check their updated
text together. Keep the keystrokes outside the callback so a retry only
repeats the assertions.

## 4. Keep focus inside a dialog

The [Preact test](../pizza-preact/test/pizza-preact.test.ts) tabs to **Add card**
and presses Enter. It checks the card form’s border, title and layout.
The opener should turn gray while the card number field shows the cursor.

```ts
const dialog = locator('dialog#card');
await screen.findBy(dialog);
expect(screen.getBy(locator('#add-card'))).toHaveStyle({ foreground: '#a0a0a0' });
expect(screen.getBy(dialog.locator('#card-number:focus'))).toContainCursor();

// From the first field, moving backward wraps to the last control.
await keyboard.press('Shift+Tab');
expect(await screen.findBy(dialog.locator('#submit-card:focus'))).toContainText('Submit card');
await keyboard.press('Tab');
expect(await screen.findBy(dialog.locator('#card-number:focus'))).toContainCursor();

await keyboard.press('Escape');
expect(await screen.findBy(locator('#add-card:focus'))).toHaveStyle({ foreground: '#ffffff' });
expect(screen.queryBy(dialog)).toBeNull();
```

`dialog.locator(...)` limits the search to controls inside the dialog.
After Escape, the button should turn white again and the dialog should disappear.

## 5. Reuse the whole order

Now combine the steps. [`fillForm`](test/fill-form.ts) corrects a typo, enters
an address, adds a sample card and checks that the delivery details survived.
It reuses the border and title checks for both forms. The setup stays the same.

```ts
import { fillForm } from './fill-form.ts';

test('adds a card without losing the delivery details', async () => {
	await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
	terminal.run(() => pizza({ ...terminal.appIO, extensions: [semantic()] }));

	await fillForm(terminal);
});
```

![Ghostwright corrects a name, enters an address and adds a sample card](pizza.gif)

The [shared tests](test/journeys.ts) call `await fillForm(terminal)` for both
[Clack DOM](src/app.ts) and [Preact](../pizza-preact/src/app.tsx). First they pass
in Ghostwright's streams. Then they launch the CLI in a PTY, where they can
also press Ctrl+C and check the exit code.

The remaining tests cover exact cursor positions, resizing, wide characters
and two independent terminals.

## Run the examples

```sh
pnpm --filter @ghostwright/pizza start
pnpm --filter @ghostwright/pizza-preact start
pnpm test:pizza
pnpm test:clack
```

Use Tab and Shift+Tab to move, Enter to open or submit Card Details, and Escape
to cancel. Resize the terminal while editing to see the cursor follow the text.

Use fictional data. Both demos display the values you type in plain text.
They send no orders or payments. Press Ctrl+C to quit.

For a smaller Preact example, the [counter test](../pizza-preact/test/components.test.tsx)
checks that the cyan highlight moves with Tab and Enter increments only the
focused [counter](../pizza-preact/src/counters.tsx).

![Tab moves focus between two counters and Enter increments the focused one](../pizza-preact/counters.gif)

With [agg](https://github.com/asciinema/agg) on your PATH, `pnpm record:pizza`
regenerates casts and GIFs under each package's ignored
`.ghostwright/recordings/` directory. The [recorder](../recordings/record.ts) captures
the same terminal cells the tests inspect.
