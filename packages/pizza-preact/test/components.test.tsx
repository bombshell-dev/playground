import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { demoRecording } from '@playground/recordings';
import { counters } from '../src/counters.tsx';

for (const count of [1, 2] as const) {
	test(`routes Enter to the focused counter (${count} mounted)`, async () => {
		await using terminal = await createTerminal({
			viewport: { columns: 24, rows: 4 },
			extensions: [clackTtyExtension(), demoRecording(`counter-${count}`)],
		});
		const { appIO, screen, keyboard, waitFor } = terminal;
		terminal.run(() => counters({ ...appIO, count, extensions: [semantic()] }));

		const active = { foreground: '#00cdcd' };
		const inactive = { foreground: '#a0a0a0' };
		expect(await screen.findBy(locator('#first:focus'))).toHaveTextStyle('Count: 0', active);
		for (const value of [1, 2]) {
			await keyboard.press('Enter');
			await waitFor(() => expect(screen.getBy(locator('#first'))).toContainText(`Count: ${value}`));
		}
		if (count === 2) {
			expect(screen.getBy(locator('#second'))).toHaveTextStyle('Count: 0', inactive);
			await keyboard.press('Tab');
			expect(await screen.findBy(locator('#second:focus'))).toHaveTextStyle('Count: 0', active);
			expect(screen.getBy(locator('#first'))).toHaveTextStyle('Count: 2', inactive);
			await keyboard.press('Enter');
			await waitFor(() => {
				expect(screen.getBy(locator('#second'))).toContainText('Count: 1');
				expect(screen.getBy(locator('#first'))).toContainText('Count: 2');
			});
		}
	});
}
