import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { pizza } from '../src/app.ts';
import { pizzaTests } from './journeys.ts';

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

test('Tab moves the white highlight from Name to Address to Add card', async () => {
	await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
	const { appIO, screen, keyboard } = terminal;
	terminal.run(() => pizza({ ...appIO, extensions: [semantic()] }));

	const active = { foreground: '#ffffff' };
	const inactive = { foreground: '#a0a0a0' };
	expect(await screen.findBy(locator('#name:focus'))).toHaveStyle(active);
	expect(screen.getBy(locator('#address'))).toHaveStyle(inactive);

	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#address:focus'))).toHaveStyle(active);
	expect(screen.getBy(locator('#name'))).toHaveStyle(inactive);

	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#add-card:focus'))).toHaveTextStyle('Add card', active);
	expect(screen.getBy(locator('#address'))).toHaveStyle(inactive);

	await keyboard.press('Shift+Tab');
	expect(await screen.findBy(locator('#address:focus'))).toHaveStyle(active);
	expect(screen.getBy(locator('#add-card'))).toHaveTextStyle('Add card', inactive);
});

test('typing after Tab edits the address and leaves the name alone', async () => {
	await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
	const { appIO, screen, keyboard, waitFor } = terminal;
	terminal.run(() => pizza({ ...appIO, extensions: [semantic()] }));

	expect(await screen.findBy(locator('#name:focus'))).toContainCursor();
	await keyboard.type('Ryan');
	await keyboard.press('Tab');

	expect(await screen.findBy(locator('#address:focus'))).toContainCursor();
	await keyboard.type('1 Main St');
	await waitFor(() => {
		expect(screen.getBy(locator('#address'))).toContainText('1 Main St');
		expect(screen.getBy(locator('#name'))).toContainText('Ryan');
	});
});

// Now run the complete order and the terminal edge cases shared with Preact.
pizzaTests(pizza, new URL('../src/pizza.ts', import.meta.url));
