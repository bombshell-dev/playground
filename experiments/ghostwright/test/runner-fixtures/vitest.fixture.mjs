import { expect, afterAll } from 'vitest';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { test } from 'ghostwright/vitest';
import {
	createTerminal as openTerminal,
	pty,
	streams,
	regionLocator,
	defineMatchers,
	textContains,
} from 'ghostwright';
import { chooseTheme } from '../../examples/in-process/theme.ts';
import { createRunnerMatchers } from 'ghostwright/matchers';
import { checkScreenSnapshots } from './screen.mjs';

test('a color change affects only the screen snapshot', () => checkScreenSnapshots(expect));

test('registering terminal matchers preserves Vitest predicates', () => {
	expect(42).toSatisfy((value) => value > 0);
});

test.each([streams(), pty()])('preview a theme with $name before Enter', async (transport) => {
	await using terminal = await openTerminal({ transport, viewport: { columns: 52, rows: 9 } });
	terminal.run(() => chooseTheme(terminal.appIO));
	const selected = { style: { bold: true } };
	await terminal.screen.findByText('Midnight', selected);
	await terminal.keyboard.press('ArrowDown');
	await terminal.screen.findByText('Lagoon', selected);
	expect(terminal.screen.getByText('Midnight')).toHaveStyle({ bold: false });
});

const owned = [];
let escapedLaunch;
let escapedCreate;
let localAcquisition;
let joined = false;

test('the fixture owns pending and running in-process terminals', async ({ createTerminal }) => {
	escapedCreate = createTerminal;
	const local = await createTerminal();
	local.run(async () => {
		await new Promise((resolve) => local.signal.addEventListener('abort', resolve, { once: true }));
		joined = true;
	});
	localAcquisition = createTerminal();
});

afterAll(async () => {
	expect(joined).toBe(true);
	expect((await localAcquisition).signal.aborted).toBe(true);
	await expect(escapedCreate()).rejects.toMatchObject({ code: 'GW_SESSION_CLOSED' });
	for (const acquiring of owned) {
		const terminal = await acquiring;
		expect(terminal.signal.aborted).toBe(true);
		expect(terminal.process.status().state).toBe('closed');
	}
	await expect(escapedLaunch({ command: '/bin/sh' })).rejects.toMatchObject({
		code: 'GW_SESSION_CLOSED',
	});
	if (process.env.GHOSTWRIGHT_CLEANUP_REPORT)
		await writeFile(
			process.env.GHOSTWRIGHT_CLEANUP_REPORT,
			JSON.stringify({ closed: owned.length }),
		);
});

test('the fixture owns acquisition before it completes', ({ launchTerminal }) => {
	escapedLaunch = launchTerminal;
	owned.push(
		launchTerminal({
			command: process.execPath,
			args: ['-e', 'process.stdin.resume()'],
			trace: 'off',
		}),
	);
});

expect.extend(
	createRunnerMatchers(
		defineMatchers({
			toShowGreeting: (region, name) => ({
				pass: region.text() === `hello ${name}`,
				expected: `greeting for ${name}`,
				actual: region.text(),
			}),
		}),
	),
);

test('real Vitest assertions use frozen terminal evidence and local matchers', async ({
	launchTerminal,
}) => {
	const terminal = await launchTerminal({
		command: process.execPath,
		args: ['-e', 'process.stdout.write("hello Ryan")'],
		trace: 'off',
	});
	const { screen } = terminal;
	const greeting = await screen.findByText('hello Ryan');
	expect(greeting).toBeVisible();
	expect(greeting).toMatchRegion(textContains('Ryan'));
	expect(greeting).toHaveStyle({ bold: false });
	expect(greeting).toShowGreeting('Ryan');
	expect(greeting).not.toContainText('Ada');
	expect(screen.queryByText('missing')).not.toBeVisible();
	expect(
		screen.getBy(regionLocator({ column: 200, row: 0, width: 1, height: 1 })),
	).not.toBeVisible();
});

if (process.env.GHOSTWRIGHT_NEGATIVE) {
	test('one cleanup failure does not leak another terminal', async ({ launchTerminal }) => {
		owned.push(
			Promise.resolve(
				await launchTerminal({
					command: process.execPath,
					args: ['-e', 'process.stdin.resume()'],
					trace: 'off',
				}),
			),
		);
		owned.push(
			Promise.resolve(
				await launchTerminal({
					command: process.execPath,
					args: ['-e', 'process.stdin.resume()'],
					trace: { policy: 'on', directory: fileURLToPath(import.meta.url) },
				}),
			),
		);
	});
	test('failure artifacts follow the runner outcome', async ({ launchTerminal }) => {
		const terminal = await launchTerminal({
			command: process.execPath,
			args: ['-e', 'process.stdout.write("actual terminal text")'],
			trace: { policy: 'retain-on-failure', directory: process.env.GHOSTWRIGHT_TRACES },
		});
		expect(await terminal.screen.findByText('actual terminal text')).toContainText(
			'expected terminal text',
		);
	});
}
