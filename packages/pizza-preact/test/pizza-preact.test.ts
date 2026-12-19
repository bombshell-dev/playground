import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { pizza } from '../src/app.tsx';
import { pizzaTests } from '../../pizza/test/journeys.ts';

test('Tab stays inside Card Details until Escape returns focus to Add card', async () => {
	await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
	const { appIO, screen, keyboard } = terminal;
	terminal.run(() => pizza({ ...appIO, extensions: [semantic()] }));

	await screen.findBy(locator('#name:focus'));
	await keyboard.press('Tab');
	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#add-card:focus'))).toContainText('Add card');

	await keyboard.press('Enter');
	const dialog = locator('dialog#card');
	const card = await screen.findBy(dialog.locator('form#card-payment'));
	expect(card.text().split('\n')).toEqual([
		'┌─────────────────────────────────────────┐',
		'│ Card Details                            │',
		'│ card-number: [                        ] │',
		'│ expiry:      [                        ] │',
		'│ cvc:         [                        ] │',
		'│ [ Submit card ]                         │',
		'└─────────────────────────────────────────┘',
	]);
	for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
		expect(card).toHaveEdgeStyle(edge, { foreground: '#3178c6' });
	}
	expect(card).toHaveTextStyle('Card Details', { foreground: '#00cdcd', bold: false });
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
});

// The same order also runs against the plain DOM app.
pizzaTests(pizza, new URL('../src/index.tsx', import.meta.url));
