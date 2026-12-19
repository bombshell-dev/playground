import { expect, test } from 'bun:test';
import { createTerminal } from 'ghostwright';
import { chooseTheme } from './theme.ts';

test('preview a theme with the arrow keys and apply it', async () => {
	await using terminal = await createTerminal();
	const { appIO, screen, keyboard } = terminal;
	terminal.run(() => chooseTheme(appIO));

	const selected = { style: { bold: true } };
	await screen.findByText('Midnight', selected);
	await keyboard.press('ArrowDown');
	await screen.findByText('Lagoon', selected);
	await keyboard.press('ArrowDown');
	await screen.findByText('Orchid', selected);
	await keyboard.press('Enter');
	expect((await screen.findByText('Applied Orchid')).text()).toBe('Applied Orchid');
});
