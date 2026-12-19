import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';

const command = {
	command: process.execPath,
	args: [fileURLToPath(new URL('../src/hello-world.ts', import.meta.url))],
};

test('the CLI reads terminal input and exits on Enter', async ({ launchTerminal }) => {
	const {
		screen,
		keyboard,
		waitFor,
		process: child,
	} = await launchTerminal({
		...command,
		env: { CLACK_UI_SEMANTIC: '1' },
		extensions: [clackTtyExtension()],
	});

	expect(await screen.findBy(locator('#say:focus'))).toContainText('> say');
	await keyboard.type('Hi');
	await keyboard.press('Tab');
	expect(await screen.findBy(locator('#to:focus'))).toContainText('> to');
	await keyboard.type('Sam');
	await waitFor(() => expect(screen.getBy(locator('#hello'))).toContainText('Hi, Sam!'));

	await keyboard.press('Enter');
	expect((await child.waitForExit()).exitCode).toBe(0);
});

test('the plain CLI exits on Ctrl+C without emitting DOM metadata', async ({ launchTerminal }) => {
	const {
		screen,
		keyboard,
		process: child,
	} = await launchTerminal({
		...command,
		env: { CLACK_UI_SEMANTIC: '0' },
	});

	expect(await screen.findByText('Hello, World!')).toBeVisible();
	await keyboard.press('Ctrl+c');
	expect((await child.waitForExit()).exitCode).toBe(0);
	expect(Buffer.from(screen.rawOutput()).toString()).not.toContain('7777;clack.ui');
});
