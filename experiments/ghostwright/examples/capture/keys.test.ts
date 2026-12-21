import { expect, test } from 'bun:test';
import { createTerminal } from 'ghostwright';
import { render } from 'ghostwright/viewer';
import { chooseTheme } from '../in-process/theme.ts';

test('replay the keys that previewed Orchid and applied Lagoon', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 34, rows: 9 } });
	terminal.run(() => chooseTheme(terminal.appIO));
	const selected = { style: { bold: true } };
	await terminal.screen.findByText('Midnight', selected);

	const clip = await terminal.capture(async ({ frame, keyboard, screen }) => {
		await frame(0, () => screen.getByText('Midnight', selected));
		await frame(600, async () => {
			await keyboard.press('ArrowDown');
			await screen.findByText('Lagoon', selected);
		});
		await frame(1200, async () => {
			await keyboard.press('ArrowDown');
			await screen.findByText('Orchid', selected);
		});
		await frame(2200, async () => {
			await keyboard.press('ArrowUp');
			await screen.findByText('Lagoon', selected);
		});
		await frame(3100, async () => {
			await keyboard.press('Enter');
			await screen.findByText('Applied Lagoon');
		});
		await frame(4200, () => screen.getByText('Applied Lagoon'));
	});

	expect(terminal.screen.getByText('Applied Lagoon').text()).toBe('Applied Lagoon');
	const html = await render(clip, { inputs: true, title: 'Choosing Lagoon' });
	await Bun.write('.ghostwright/examples/keys.html', html);
});
