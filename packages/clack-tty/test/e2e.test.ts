import { fileURLToPath } from 'node:url';
// oxlint-disable-next-line import/no-unassigned-import -- Register terminal matchers with Vitest.
import 'ghostwright/vitest';
import { expect, test } from 'vitest';
import { withTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';

test('custom attribute names survive the producer, wire decoder, and CSS query', async () => {
	await withTerminal(
		{
			command: process.execPath,
			args: [fileURLToPath(new URL('fixtures/custom-attributes.ts', import.meta.url))],
			extensions: [clackTtyExtension()],
		},
		async ({ screen, keyboard, process: child }) => {
			const contact = locator(
				'div[data-__proto__="contact"][data-constructor="field"][data-tostring="label"]',
			);
			expect(await screen.findBy(contact)).toContainText('Contact details');
			await keyboard.press('Enter');
			expect((await child.waitForExit()).exitCode).toBe(0);
		},
	);
});
