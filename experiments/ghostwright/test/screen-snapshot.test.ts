import { expect, test } from 'bun:test';
import { createTerminal, textLocator } from '../src/index.ts';
import { formatScreenSnapshot, formatTextSnapshot } from '../src/screen-snapshot.ts';

test('attribute ranges count terminal cells and preserve styling past the visible text', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 8, rows: 4 } });
	const { screen, appIO } = terminal;
	appIO.output.write(
		'\x1b[1;38;2;0;215;255m文a\u0301\x1b[0m\x1b[44m  \x1b[0m\r\n' +
			'\x1b]8;;https://example.org\x07docs\x1b]8;;\x07\r\n' +
			'\x1b[8msecret\x1b[0m\x1b[?25l\x1b]22;pointer\x07',
	);
	expect(formatTextSnapshot(screen)).toBe('文a\u0301\ndocs');
	expect(formatScreenSnapshot(screen)).toBe(
		[
			'8×4  cursor=hidden  pointer=pointer',
			'',
			'0 │ 文a\u0301',
			'1 │ docs',
			'',
			'0:0-1 wide bold fg=#00d7ff',
			'0:2 bold fg=#00d7ff',
			'0:3-4 bg=palette:4',
			'1:0-3 href="https://example.org"',
			'2:0-5 invisible',
		].join('\n'),
	);
});

test('frame timing, output chunking and title changes do not affect the baseline', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 8, rows: 3 } });
	const { screen, appIO } = terminal;
	appIO.output.write('  A\r\n\r\nB');
	const before = screen.current();
	appIO.output.write('\x1b[2J\x1b[H  A');
	appIO.output.write('\r\n\r\nB\x1b]2;temporary title\x07');
	expect(screen.current().sequence).toBeGreaterThan(before.sequence);
	expect(formatTextSnapshot(screen)).toBe('  A\n\nB');
	expect(formatScreenSnapshot(screen)).toEqual(formatScreenSnapshot(before));
	appIO.output.write('\x1b[5 q');
	expect(formatScreenSnapshot(screen)).toContain('blinking bar at 2:1');
	expect(formatScreenSnapshot(before)).not.toContain('blinking bar');
});

test('a changed link destination and a soft wrap survive identical text', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 4, rows: 2 } });
	const { screen, appIO } = terminal;
	appIO.output.write('\x1b]8;;https://example.org/one\x07abcde\x1b]8;;\x07');
	const before = screen.current();
	appIO.output.write('\x1b[2J\x1b[H\x1b]8;;https://example.org/two\x07abcd\r\ne\x1b]8;;\x07');
	expect(formatTextSnapshot(screen)).toEqual(formatTextSnapshot(before));
	expect(formatScreenSnapshot(before)).toContain('0 wrapped');
	expect(formatScreenSnapshot(screen)).not.toContain('wrapped');
	expect(formatScreenSnapshot(before)).toContain('0:0-3 href="https://example.org/one"');
	expect(formatScreenSnapshot(screen)).toContain('1:0 href="https://example.org/two"');
});

test('snapshot matchers explain invalid subjects', () => {
	expect(() => formatScreenSnapshot(textLocator('not a screen'))).toThrow('Ghostwright screen');
	expect(() => formatTextSnapshot(null)).toThrow('Ghostwright screen');
});
