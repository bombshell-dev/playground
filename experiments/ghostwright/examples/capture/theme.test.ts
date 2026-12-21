import { expect, test } from 'bun:test';
import { createTerminal, settled, textLocator } from 'ghostwright';
import { chooseTheme } from '../in-process/theme.ts';

test('capture the keys that applied Lagoon', async () => {
	await using terminal = await createTerminal();
	terminal.run(() => chooseTheme(terminal.appIO));
	await terminal.screen.findByText('Midnight', { style: { bold: true } });

	const confirmation = textLocator('Applied Lagoon');
	const clip = await terminal.capture({ until: settled(confirmation) }, async ({ keyboard }) => {
		await keyboard.press('ArrowDown');
		await keyboard.press('Enter');
	});

	expect(terminal.screen.getBy(confirmation).text()).toBe('Applied Lagoon');
	const keys = clip.io.filter((event) => event.kind === 'press');
	expect(keys.map((event) => event.key)).toEqual(['ArrowDown', 'Enter']);
});
