import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
// oxlint-disable-next-line import/no-unassigned-import -- Install Ghostwright's screen matchers.
import 'ghostwright/vitest';
import { createUI } from '@clack/ui';
import { panels } from './fixtures/panels.ts';
import { createTerminal, streams, withTerminal } from 'ghostwright';
import { clackTtyExtension, locator } from '@ghostwright/clack-tty';
import { semantic } from '@ghostwright/clack-tty/render';

test('a component renders directly into the terminal without metadata', async () => {
	await using terminal = await createTerminal();
	const ui = await createUI(terminal.appIO);
	const greeting = ui.document.createElement('div');
	greeting.textContent = 'Hello, World!';
	ui.document.body!.appendChild(greeting);
	terminal.run(ui.main);
	expect(await terminal.screen.findByText('Hello, World!')).toBeVisible();
	greeting.textContent = 'Goodbye!';
	expect(await terminal.screen.findByText('Goodbye!')).toBeVisible();
	expect(terminal.screen.queryByText('Hello, World!')).toBeNull();
});

test('the panel DOM runs directly on injected streams', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [clackTtyExtension()],
	});
	const { appIO, screen, keyboard, waitFor } = terminal;
	terminal.run(() => panels({ ...appIO, extensions: [semantic()] }));

	const left = locator('#left-panel').locator('[data-slot="value"]');
	const right = locator('#right');
	expect(await screen.findBy(left)).toContainText('Ready');
	expect(screen.getBy(right)).toContainText('Ready');
	await keyboard.type('n');
	await waitFor(() => {
		expect(screen.getBy(left)).toContainText('Updated');
		expect(screen.getBy(right)).toContainText('Ready');
	});
	await keyboard.type('f');
	expect(await screen.findBy(locator('#right:focus'))).toContainText('Ready');
	await keyboard.type('r');
	await waitFor(() => {
		expect(screen.getBy(locator('#left-panel[data-phase="removed"]'))).toContainText('Updated');
		expect(screen.queryBy(right)).toBeNull();
	});
});

const command = {
	command: process.execPath,
	args: [fileURLToPath(new URL('fixtures/panels-cli.ts', import.meta.url))],
	extensions: [clackTtyExtension()],
};

test('panel locators follow updates, replayed siblings, and removal through terminal output', async () => {
	await withTerminal(
		{ ...command, env: { CLACK_UI_SEMANTIC: '1' } },
		async ({ screen, keyboard, waitFor, process: child }) => {
			const left = locator('div[label="left"] > div[data-slot="value"]');
			const right = locator('div[label="right"] > div[data-slot="value"]');
			expect(await screen.findBy(left)).toContainText('Ready');
			expect(screen.getBy(right)).toContainText('Ready');
			expect(() => screen.getBy(locator('[data-slot="value"]'))).toThrowError(
				expect.objectContaining({ code: 'GW_LOCATOR_STRICT' }),
			);
			await keyboard.type('n');
			await waitFor(() => {
				expect(screen.getBy(left)).toContainText('Updated');
				expect(screen.getBy(right)).toContainText('Ready');
			});
			await keyboard.type('r');
			expect(await screen.findBy(locator('div[label="left"][data-phase="removed"]'))).toContainText(
				'Updated',
			);
			expect(screen.queryBy(right)).toBeNull();
			await keyboard.type('q');
			expect((await child.waitForExit()).exitCode).toBe(0);
		},
	);
});

test('the same UI runs without metadata; text remains visible but CSS locators have no evidence', async () => {
	await withTerminal(
		{ ...command, env: { CLACK_UI_SEMANTIC: '0' } },
		async ({ screen, keyboard, process: child }) => {
			expect((await screen.findAllByText('Ready'))[0]).toBeVisible();
			expect(() => screen.queryBy(locator('div[label="left"]'))).toThrowError(
				expect.objectContaining({ code: 'GW_QUERY_UNAVAILABLE' }),
			);
			expect(Buffer.from(screen.rawOutput()).toString()).not.toContain('7777;clack.ui');
			await keyboard.type('q');
			expect((await child.waitForExit()).exitCode).toBe(0);
		},
	);
});

test('authored attributes and DOM focus follow metadata-only changes', async () => {
	await withTerminal(
		{ ...command, env: { CLACK_UI_SEMANTIC: '1' } },
		async ({ screen, keyboard, process: child }) => {
			expect(
				await screen.findBy(
					locator(
						'#left.field[name="left"][aria-label="left value"][purpose="status"][title="Status"][data-empty=""][style="color: red"]:focus',
					),
				),
			).toContainText('Ready');
			expect(screen.getBy(locator('#left-panel:focus-within'))).toContainText('Ready');
			expect(screen.queryBy(locator('#right:focus'))).toBeNull();
			await keyboard.type('f');
			expect(await screen.findBy(locator('#right:focus'))).toContainText('Ready');
			expect(screen.getBy(locator('#right-panel:focus-within'))).toContainText('Ready');
			expect(screen.queryBy(locator('#left:focus'))).toBeNull();
			expect(screen.queryBy(locator('#left-panel:focus-within'))).toBeNull();
			await keyboard.type('a');
			expect(await screen.findBy(locator('#left.changed:not([title])'))).toContainText('Ready');
			expect(screen.queryBy(locator('#left.field'))).toBeNull();
			await keyboard.type('r');
			expect(await screen.findBy(locator('#left-panel[data-phase="removed"]'))).toContainText(
				'Ready',
			);
			expect(screen.queryBy(locator('#right:focus'))).toBeNull();
			expect(screen.queryBy(locator('#right-panel:focus-within'))).toBeNull();
			await keyboard.type('q');
			expect((await child.waitForExit()).exitCode).toBe(0);
		},
	);
});
