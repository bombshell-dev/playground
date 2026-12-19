import { expect } from 'vitest';
import type { InProcessExecution, RegionInspection } from 'ghostwright';
import { locator } from '@ghostwright/clack-tty';

const delivery = locator('form#delivery');
const name = delivery.locator('input#name');
const address = delivery.locator('input#address');
const dialog = locator('dialog#card');

function expectFormStyle(form: RegionInspection, title: string): void {
	for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
		expect(form).toHaveEdgeStyle(edge, { foreground: '#3178c6' });
	}
	expect(form).toHaveTextStyle(title, { foreground: '#00cdcd', bold: false });
}

export async function fillForm({
	screen,
	keyboard,
	waitFor,
}: Pick<InProcessExecution, 'screen' | 'keyboard' | 'waitFor'>): Promise<void> {
	expectFormStyle(await screen.findBy(delivery), 'Pizza Delivery');
	expect(screen.getBy(locator('#name:focus'))).toContainCursor();

	// Fix a typo in the name, then fill in the address.
	await keyboard.type('Ryn');
	await waitFor(() => expect(screen.getBy(name)).toContainText('Ryn'));
	const end = screen.getBy(name).screen.cursor.column;
	await keyboard.press('ArrowLeft');
	await waitFor(() => expect(screen.getBy(name).screen.cursor.column).toBeLessThan(end));
	await keyboard.type('a');
	await waitFor(() => expect(screen.getBy(name)).toContainText('Ryan'));

	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#address:focus'))).toContainCursor();
	await keyboard.type('1 Main St');
	await waitFor(() => expect(screen.getBy(address)).toContainText('1 Main St'));

	// Open the dialog and enter the sample card details.
	await keyboard.press('Tab');
	const opener = await screen.findBy(locator('#add-card:focus'));
	expect(opener).toContainText('Add card');
	expect(opener.screen.cursor.visible).toBe(false);
	await keyboard.press('Enter');
	expectFormStyle(await screen.findBy(dialog.locator('form#card-payment')), 'Card Details');
	expect(screen.getBy(locator('#card-number:focus'))).toContainCursor();

	// Both directions wrap inside the dialog.
	await keyboard.press('Shift+Tab');
	expect(await screen.findBy(locator('#submit-card:focus'))).toContainText('Submit card');
	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#card-number:focus'))).toContainCursor();

	for (const [id, value] of [
		['card-number', '4242'],
		['expiry', '12/30'],
		['cvc', '123'],
	] as const) {
		const field = dialog.locator('#' + id + ':focus');
		expect(await screen.findBy(field)).toContainCursor();
		await keyboard.type(value);
		await waitFor(() => expect(screen.getBy(field)).toContainText(value));
		await keyboard.press('Tab');
	}

	// Submitting the card should leave the delivery details intact.
	expect(await screen.findBy(locator('#submit-card:focus'))).toContainText('Submit card');
	await keyboard.press('Enter');
	await waitFor(() => {
		expect(screen.queryBy(dialog)).toBeNull();
		expect(screen.getBy(locator('#add-card:focus'))).toContainText('Add card');
		expect(screen.getBy(name)).toContainText('Ryan');
		expect(screen.getBy(address)).toContainText('1 Main St');
	});
	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#name:focus'))).toContainCursor();
}
