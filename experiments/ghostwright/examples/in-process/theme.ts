import { emitKeypressEvents, type Key } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

const themes = [
	{ name: 'Midnight', colors: ['7684ff', '99b5ff', 'c1d9ff'] },
	{ name: 'Lagoon', colors: ['21abbd', '44dfc5', 'bef7c4'] },
	{ name: 'Orchid', colors: ['a47bfe', 'e79cfb', 'ffbdca'] },
];

function paint(hex: string, text: string): string {
	const rgb = hex.match(/../g)!.map((channel) => parseInt(channel, 16));
	return `\x1b[38;2;${rgb.join(';')}m${text}\x1b[0m`;
}

/** A small TUI that only needs Node streams. Arrow keys move, Enter confirms. */
export function chooseTheme({
	input,
	output,
}: {
	input: Readable & { isRaw?: boolean; setRawMode?(raw: boolean): unknown };
	output: Writable;
}): void {
	let selected = 0;
	const draw = (confirmed: boolean): void => {
		const theme = themes[selected]!;
		const accent = theme.colors[1]!;
		const rows = themes.map(({ name, colors }, index) => {
			const active = index === selected;
			const swatch = colors.map((color) => paint(color, '██')).join('');
			const label = active ? paint(accent, `\x1b[1m›  ${name}`) : `   ${name}`;
			return `   ${label}${' '.repeat(19 - name.length)}${swatch}`;
		});
		const footer = confirmed
			? paint(accent, `✓  Applied ${theme.name}`)
			: paint('a2abbd', '↑ ↓  Move    Enter  Apply');
		output.write(
			[
				'\x1b[?25l\x1b[2J\x1b[H',
				`   ${paint(accent, '◆')}  \x1b[1mChoose a theme\x1b[0m`,
				'',
				...rows,
				'',
				`   ${footer}`,
			].join('\r\n'),
		);
	};
	const wasRaw = input.isRaw ?? false;
	function restore(): void {
		input.off('end', restore);
		input.setRawMode?.(wasRaw);
	}
	input.setRawMode?.(true);
	input.once('end', restore);
	emitKeypressEvents(input);
	input.on('keypress', function onKey(_text: string, key: Key) {
		if (key.name === 'return') {
			input.off('keypress', onKey);
			restore();
			draw(true);
			output.write('\x1b[?25h');
			return;
		}
		if (key.name !== 'up' && key.name !== 'down') return;
		const direction = key.name === 'down' ? 1 : -1;
		selected = (selected + direction + themes.length) % themes.length;
		draw(false);
	});
	draw(false);
}
