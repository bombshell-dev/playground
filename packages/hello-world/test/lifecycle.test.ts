import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { helloWorld } from '../src/app.ts';

test('Enter closes the app and leaves the caller’s terminal open', async () => {
	await using terminal = await createTerminal({
		viewport: { columns: 10, rows: 6 },
		extensions: [clackTtyExtension()],
	});
	const { appIO, screen, keyboard, waitFor } = terminal;
	terminal.run(() => helloWorld({ ...appIO, extensions: [semantic()] }));

	const greeting = await screen.findBy(locator('#hello'));
	expect(greeting.bounds).toMatchObject({ width: 10, height: 4 });
	expect(appIO.input.isRaw).toBe(true);
	await keyboard.press('Enter');
	await waitFor(() => expect(appIO.input.isRaw).toBe(false));
	expect(appIO.signal.aborted).toBe(false);
});

test('a render failure restores the terminal and propagates to the caller', async () => {
	await using terminal = await createTerminal();
	const { appIO } = terminal;
	const failure = new Error('render failed');
	const extension = {
		onRender(): never {
			throw failure;
		},
	};

	await expect(helloWorld({ ...appIO, extensions: [extension] })).rejects.toBe(failure);
	expect(appIO.signal.aborted).toBe(false);
	expect(appIO.input.isRaw).toBe(false);
	expect(appIO.input.listenerCount('data')).toBe(0);
});
