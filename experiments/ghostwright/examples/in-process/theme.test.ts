import { expect, test } from 'bun:test';
import { createTerminal, pty, streams } from 'ghostwright';
import { chooseTheme } from './theme.ts';

test.each([streams(), pty()])('preview and apply a theme with $name', async (transport) => {
	await using terminal = await createTerminal({ transport, viewport: { columns: 52, rows: 9 } });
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
