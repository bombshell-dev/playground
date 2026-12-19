import { fileURLToPath } from 'node:url';
/* oxlint-disable bombshell-dev/exported-function-async -- Vitest collects tests synchronously. */
import { expect } from 'vitest';
import { test } from 'ghostwright/vitest';
import { createTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';
import { demoRecording } from '@playground/recordings';
import { fillForm } from './fill-form.ts';
import type { TerminalIO } from '../src/terminal.ts';

const name = locator('form#delivery input#name');
const dialog = locator('dialog#card');

/** Run the same terminal contract against each implementation and its real CLI. */
export function pizzaTests(pizza: (io: TerminalIO) => Promise<void>, entry: URL): void {
	const command = {
		command: process.execPath,
		args: ['--import', import.meta.resolve('tsx'), fileURLToPath(entry)],
		cwd: fileURLToPath(new URL('../', entry)),
		env: { CLACK_UI_SEMANTIC: '1' },
	};
	test('adds a card without losing the delivery details', async () => {
		await using terminal = await createTerminal({
			viewport: { columns: 50, rows: 15 },
			extensions: [clackTtyExtension(), demoRecording('pizza')],
		});
		terminal.run(() => pizza({ ...terminal.appIO, extensions: [semantic()] }));
		await fillForm(terminal);
	});

	test('the same order works in the CLI and Ctrl+C exits cleanly', async ({ launchTerminal }) => {
		const terminal = await launchTerminal({ ...command, extensions: [clackTtyExtension()] });
		await fillForm(terminal);
		await terminal.keyboard.press('Control+c');
		expect((await terminal.process.waitForExit()).exitCode).toBe(0);
	});

	test('the cursor follows a correction in the middle of the name', async () => {
		await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
		const { appIO, screen, keyboard, waitFor } = terminal;
		terminal.run(() => pizza({ ...appIO, extensions: [semantic()] }));

		await screen.findBy(locator('#name:focus'));
		await keyboard.type('Ryn');
		await waitFor(() => expect(screen.getBy(name)).toContainText('Ryn'));
		await keyboard.press('ArrowLeft');
		await waitFor(() => {
			const field = screen.getBy(name);
			// The opening bracket takes one cell. The cursor follows the "Ry".
			expect(field.screen.cursor.column).toBe(field.bounds.column + 3);
		});
		await keyboard.type('a');
		await waitFor(() => {
			const field = screen.getBy(name);
			expect(field).toContainText('Ryan');
			expect(field).toContainCursor();
			expect(field.screen.cursor.column).toBe(field.bounds.column + 4);
		});
	});

	test('a narrow viewport keeps the modal, values and caret usable', async ({ launchTerminal }) => {
		const { screen, keyboard, resize, waitFor } = await launchTerminal({
			...command,
			extensions: [clackTtyExtension()],
		});
		await screen.findBy(locator('#name:focus'));
		await keyboard.type('Alex');
		await keyboard.press('Enter');
		await screen.findBy(locator('#card-number:focus'));
		await keyboard.type('424');
		await keyboard.press('ArrowLeft');
		await waitFor(() => {
			const field = screen.getBy(locator('#card-number:focus'));
			expect(field).toContainText('424');
			expect(field.screen.cursor.column).toBe(field.bounds.column + 3);
		});
		await resize({ columns: 36, rows: 20 });
		await waitFor(() => {
			const card = screen.getBy(dialog);
			expect(card.screen.viewport.columns).toBe(36);
			expect(card.visibleBounds).toEqual(card.bounds);
			expect(card).toContainText('Card Details');
			expect(screen.getBy(locator('#card-number:focus'))).toContainCursor();
			expect(screen.getBy(name)).toContainText('Alex');
		});
		await keyboard.type('1');
		await waitFor(() => expect(screen.getBy(locator('#card-number'))).toContainText('4214'));
		await keyboard.press('Escape');
		await waitFor(() => {
			expect(screen.queryBy(dialog)).toBeNull();
			expect(screen.getBy(locator('#add-card:focus'))).toContainText('Add card');
		});
	});

	test('scrolls long input by terminal cells and edits a wide character after resize', async () => {
		await using terminal = await createTerminal({ extensions: [clackTtyExtension()] });
		terminal.run(() => pizza({ ...terminal.appIO, extensions: [semantic()] }));
		const { screen, keyboard, waitFor } = terminal;
		await screen.findBy(locator('#name:focus'));
		await keyboard.type('abcdefghijklmnop界');
		await waitFor(() => expect(screen.getBy(name)).toContainText('abcdefghijklmnop界'));
		await terminal.resize({ columns: 36, rows: 20 });
		await waitFor(() => {
			const field = screen.getBy(name);
			expect(field.screen.viewport.columns).toBe(36);
			expect(field).toContainText('mnop界');
			expect(field).toContainCursor();
			expect(field.screen.cursor.column).toBe(field.bounds.column + field.bounds.width - 2);
		});
		await keyboard.press('Backspace');
		await waitFor(() => expect(screen.getBy(name)).toContainText('abcdefghijklmnop'));
		await keyboard.press('Home');
		await keyboard.press('Delete');
		await waitFor(() => expect(screen.getBy(name)).toContainText('[bcdefghijklmnop'));
	});

	test('two documents keep their input and terminal state separate without metadata', async () => {
		await using left = await createTerminal();
		await using right = await createTerminal();
		left.run(() => pizza(left.appIO));
		right.run(() => pizza(right.appIO));
		await left.screen.findByText('Pizza Delivery');
		await right.screen.findByText('Pizza Delivery');
		await left.keyboard.type('Alice');
		await right.keyboard.type('Bob');
		expect(await left.screen.findByText('Alice')).toBeVisible();
		expect(await right.screen.findByText('Bob')).toBeVisible();
		expect(left.screen.queryByText('Bob')).toBeNull();
		expect(right.screen.queryByText('Alice')).toBeNull();
		expect(Buffer.from(left.screen.rawOutput()).toString()).not.toContain('7777;clack.ui');
	});
}
