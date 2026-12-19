import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { helloWorld } from '../src/app.ts';

test('greets the person you type', async () => {
	await using terminal = await createTerminal();
	const { appIO, screen, keyboard } = terminal;
	terminal.run(() => helloWorld(appIO));

	expect(await screen.findByText('Hello, World!')).toBeVisible();
	await keyboard.press('Tab');
	await keyboard.type('Sam');
	expect(await screen.findByText('Hello, Sam!')).toBeVisible();
});

test('typing edits the focused part of the greeting', async () => {
	await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
	const { appIO, screen, keyboard, waitFor } = terminal;
	terminal.run(() => helloWorld({ ...appIO, extensions: [semantic()] }));

	const group = locator('#hello');
	expect(await screen.findBy(group)).toContainText('Hello, World!');
	expect(screen.getBy(locator('input#say:focus'))).toContainText('> say');
	await keyboard.type('Hii');
	await keyboard.press('Backspace');
	await waitFor(() => expect(screen.getBy(group)).toContainText('Hi, World!'));
	await keyboard.press('Tab');
	expect(await screen.findBy(locator('input#to:focus'))).toContainText('> to');
	await keyboard.type('Sam');
	await waitFor(() => expect(screen.getBy(group)).toContainText('Hi, Sam!'));
});
