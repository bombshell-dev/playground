import { expect, test } from 'bun:test';
import { terminalMatchers } from '../src/runner-matchers.ts';
import { DEFAULT_ASSERTION_TIMEOUT_MS } from '../src/types.ts';
import { InvalidKeyError } from '../src/errors.ts';
import { createTerminal, regionLocator, textLocator, withTerminal } from '../src/index.ts';

/** Emits red "ALERT", plain "READY", then parks the cursor on a known cell. */
const coloured = {
	command: '/bin/sh',
	args: [
		'-c',
		`printf '\\033[38;2;255;0;0mALERT\\033[0m\\r\\nREADY\\r\\n'; printf '\\033[1;1H'; sleep 30`,
	],
	viewport: { columns: 40, rows: 6 },
	trace: 'off' as const,
};

test('toHaveStyle matches a foreground colour', async () => {
	await withTerminal(coloured, async ({ screen }) => {
		const alert = await screen.findByText('ALERT');
		for (const foreground of ['rgb(255,0,0)', '#ff0000'])
			expect(terminalMatchers.toHaveStyle.call({}, alert, { foreground }).pass).toBe(true);
	});
});

test('style mismatch reports the rendered colour', async () => {
	await withTerminal(coloured, async ({ screen }) => {
		const ready = await screen.findByText('READY');
		const result = terminalMatchers.toHaveStyle.call({}, ready, { foreground: '#ff0000' });
		expect(result.pass).toBe(false);
		expect(result.message()).toContain('foreground');
		expect(result.message()).toContain('default');
	});
});

test('style failures locate the first wrong cell beyond the preview', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 10, rows: 3 } });
	terminal.appIO.output.write('\x1b[2;3Habc界\x1b[4;32mZ');
	const word = terminal.screen.getByText('abc界Z');
	const style = { underline: 0 };
	for (const result of [
		terminalMatchers.toHaveStyle.call({}, word, style),
		terminalMatchers.toHaveEdgeStyle.call({}, word, 'top', style),
		terminalMatchers.toHaveTextStyle.call({}, word, '界Z', style),
	]) {
		expect(result.pass).toBe(false);
		expect(result.message()).toContain('column: 7');
		expect(result.message()).toContain('underline: 1');
		expect(result.message()).toContain('palette:2');
	}
});

test('style evidence masks invisible text and accepts a later matching occurrence', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 12, rows: 1 } });
	terminal.appIO.output.write('Save\x1b[1mSave\x1b[8mX');
	const row = terminal.screen.getBy(regionLocator({ column: 0, row: 0, width: 9, height: 1 }));
	expect(terminalMatchers.toHaveTextStyle.call({}, row, 'Save', { bold: true }).pass).toBe(true);
	const hidden = terminalMatchers.toHaveStyle.call({}, row, { invisible: false });
	expect(hidden.pass).toBe(false);
	expect(hidden.message()).toContain('invisible: true');
	expect(hidden.message()).not.toContain('X');
});

test('style-filtered locators disambiguate identical text', async () => {
	await withTerminal(
		{
			command: '/bin/sh',
			args: ['-c', `printf '\\033[38;2;255;0;0mSAVE\\033[0m\\r\\nSAVE\\r\\n'; sleep 30`],
			viewport: { columns: 40, rows: 6 },
			trace: 'off' as const,
		},
		async (terminal) => {
			// Unfiltered the locator is ambiguous; the colour filter makes it unique.
			const red = textLocator('SAVE', { style: { foreground: 'rgb(255,0,0)' } });
			const match = await terminal.screen.findBy(red);
			expect(match.bounds.row).toBe(0);
			expect(terminal.screen.getAllByText('SAVE').length).toBe(2);
			expect(terminal.screen.getAllBy(red).length).toBe(1);
		},
	);
});

test('cursor evidence tracks where the terminal cursor sits', async () => {
	await withTerminal(coloured, async (terminal) => {
		// The trailing escape parks the cursor at row 0, column 0, inside "ALERT".
		await terminal.waitFor(() =>
			expect(terminal.screen.getByText('ALERT').cursor().inside).toBe(true),
		);
		expect(terminal.screen.getByText('READY').cursor().inside).toBe(false);
	});
});

test('locator matches expose their backing cells', async () => {
	await withTerminal(coloured, async (terminal) => {
		const match = await terminal.screen.findByText('ALERT');
		expect(match.cells().length).toBe(5);
		expect(
			match
				.cells()
				.map((cell) => cell.text)
				.join(''),
		).toBe('ALERT');
		expect(match.cells()[0].style.foreground).toEqual({ kind: 'rgb', red: 255, green: 0, blue: 0 });
	});
});

test('screen.getCells returns a rectangle of cells', async () => {
	await withTerminal(coloured, async (terminal) => {
		await terminal.screen.findByText('READY');
		const cells = terminal.screen.getCells({ column: 0, row: 0, width: 5, height: 1 });
		expect(cells.map((cell) => cell.text).join('')).toBe('ALERT');
		expect(terminal.screen.getCells({ column: 0, row: 0, width: 5, height: 2 }).length).toBe(10);
	});
});

test('text queries can be scoped to a terminal rectangle', async () => {
	await withTerminal(coloured, async ({ screen }) => {
		const within = { column: 0, row: 0, width: 5, height: 1 };
		const recipe = textLocator('ALERT', { within });
		const alert = await screen.findBy(recipe);
		expect(alert.screen).toBe(screen.current());
		expect(screen.queryByText('READY', { within })).toBeNull();
		within.row = 1;
		expect(screen.getBy(recipe).bounds.row).toBe(0);
		expect(screen.getByText('READY', { within }).bounds.row).toBe(1);
		expect(() => screen.getByText('READY', { within: { ...within, row: -1 } })).toThrow('viewport');
	});
});

test('waitFor retries throwing checks and reports the last failure', async () => {
	await withTerminal(coloured, async ({ screen, waitFor }) => {
		await waitFor(() => expect(screen.getByText('READY').text()).toBe('READY'));
		await expect(
			waitFor(
				() => {
					expect(screen.getByText('READY').text()).toBe('always broken');
				},
				{ timeoutMs: 40 },
			),
		).rejects.toMatchObject({
			code: 'GW_WAIT_TIMEOUT',
			message: expect.stringContaining('always broken'),
		});
	});
});

test('unknown key names fail fast instead of timing out', async () => {
	await withTerminal(coloured, async (terminal) => {
		await terminal.screen.findByText('READY');
		await expect(terminal.keyboard.press('Retrun')).rejects.toBeInstanceOf(InvalidKeyError);
	});
});

test('modifier combinations are accepted by press', async () => {
	await withTerminal(coloured, async (terminal) => {
		await terminal.screen.findByText('READY');
		// Shift+Tab used to encode nothing at all and surface as a timeout.
		const receipt = await terminal.keyboard.press('Shift+Tab');
		expect(receipt.bytesWritten).toBeGreaterThan(0);
	});
});

test('the default assertion timeout stays below common runner defaults', () => {
	expect(DEFAULT_ASSERTION_TIMEOUT_MS).toBeLessThan(5000);
});
