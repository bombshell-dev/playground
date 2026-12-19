import { close, createTerm, detectTerminal, fixed, grow, open, text } from '@bomb.sh/tty';
import { createTerminal, regionLocator } from 'ghostwright';
import { test } from 'ghostwright/vitest';
import { expect } from 'vitest';
import { element } from './element.ts';

test('all four edges of an 8 by 4 box are white', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 12, rows: 5 } });
	const { appIO, screen } = terminal;
	const tty = await createTerm({
		width: 12,
		height: 5,
		terminfo: await detectTerminal({ env: { COLORTERM: 'truecolor' } }),
	});

	const frame = tty.render([
		open('box', {
			layout: { width: fixed(8), height: fixed(4) },
			border: { color: '#ffffff', top: 1, right: 1, bottom: 1, left: 1 },
		}),
		close(),
	]);
	appIO.output.write(frame.output);

	const box = screen.getBy(regionLocator({ column: 0, row: 0, width: 8, height: 4 }));
	expect(box.text()).toBe(['┌──────┐', '│      │', '│      │', '└──────┘'].join('\n'));
	for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
		expect(box).toHaveEdgeStyle(edge, { foreground: '#ffffff' });
	}
});

test('two equal panels share an odd number of columns without sharing a cell', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 41, rows: 1 } });
	const { appIO, screen } = terminal;
	const tty = await createTerm({ width: 41, height: 1 });
	const layout = { width: grow(), height: grow() };

	const frame = tty.render([
		open('left', { layout }),
		text('L'),
		close(),
		open('right', { layout }),
		text('R'),
		close(),
	]);
	appIO.output.write(frame.output);

	// Column 20 is centered exactly on the boundary. It belongs to the right panel.
	expect(screen.getBy(element(frame, 'left')).text()).toBe('L'.padEnd(20));
	expect(screen.getBy(element(frame, 'right')).text()).toBe('R'.padEnd(21));
});
