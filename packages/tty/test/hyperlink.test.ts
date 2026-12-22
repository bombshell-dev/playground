import { close, createTerm, fixed, grow, open, text } from '@bomb.sh/tty';
import { createEmulator, type RegionInspection } from 'ghostwright';
import { expect, test } from 'vitest';

const docs = 'https://example.com/docs';
const guide = 'https://example.com/guide';

test('changing only the URL updates the link, and plain text clears it', async () => {
	await using emulator = await createEmulator({
		viewport: { columns: 12, rows: 2 },
	});
	const { screen } = emulator;
	const tty = await createTerm({ width: 12, height: 2 });

	function draw(href?: string): void {
		const frame = tty.render([text('see '), text('docs', { href }), text(' now')]);
		emulator.write(frame.output);
	}

	draw(docs);
	expectHref(screen.getByText('see '), undefined);
	expectHref(screen.getByText('docs'), docs);
	expectHref(screen.getByText(' now'), undefined);

	draw(guide);
	expectHref(screen.getByText('see '), undefined);
	expectHref(screen.getByText('docs'), guide);
	expectHref(screen.getByText(' now'), undefined);

	draw();
	expectHref(screen.getByText('see docs now'), undefined);
});

test('adjacent labels lead to different destinations', async () => {
	await using emulator = await createEmulator({
		viewport: { columns: 16, rows: 2 },
	});
	const { screen } = emulator;
	const tty = await createTerm({ width: 16, height: 2 });

	const frame = tty.render([
		text('[Docs]', { href: docs }),
		text('[Guide]', { href: guide }),
		text('.'),
	]);
	emulator.write(frame.output);

	expectHref(screen.getByText('[Docs]'), docs);
	expectHref(screen.getByText('[Guide]'), guide);
	expectHref(screen.getByText('.'), undefined);
});

test('a link wraps onto two rows when the terminal narrows', async () => {
	await using emulator = await createEmulator({
		viewport: { columns: 12, rows: 3 },
	});
	const { screen } = emulator;
	const tty = await createTerm({ width: 12, height: 3 });
	const instructions = [
		open('link', { layout: { width: grow(), height: grow() } }),
		text('read docs', { href: docs }),
		close(),
	];

	emulator.write(tty.render(instructions).output);
	expectHref(screen.getByText('read docs'), docs);

	await emulator.resize({ columns: 5, rows: 3 });
	tty.update([{ type: 'resize', width: 5, height: 3 }]);
	emulator.write(tty.render(instructions).output);

	const first = screen.getByText('read');
	const second = screen.getByText('docs');
	expect(first.bounds.row).toBe(0);
	expect(second.bounds.row).toBe(1);
	expectHref(first, docs);
	expectHref(second, docs);
});

test('clipping a link leaves the next cell unlinked', async () => {
	await using emulator = await createEmulator({
		viewport: { columns: 8, rows: 2 },
	});
	const { screen } = emulator;
	const tty = await createTerm({ width: 8, height: 2 });

	const frame = tty.render([
		open('clip', { layout: { width: fixed(3), height: fixed(1) }, clip: { horizontal: true } }),
		text('docs', { href: docs }),
		close(),
	]);
	emulator.write(frame.output);

	const cells = screen.getByText('doc ').cells();
	expect(cells.map((cell) => cell.hyperlink)).toEqual([docs, docs, docs, undefined]);
});

test('a plain overlay covers part of a link until the overlay closes', async () => {
	await using emulator = await createEmulator({
		viewport: { columns: 12, rows: 2 },
	});
	const { screen } = emulator;
	const tty = await createTerm({ width: 12, height: 2 });
	const link = text('read docs', { href: docs });
	const menu = [
		open('menu', { floating: { x: 5, y: 0, attachTo: 'root' } }),
		text('Menu'),
		close(),
	];

	emulator.write(tty.render([link]).output);
	expectHref(screen.getByText('read docs'), docs);

	emulator.write(tty.render([link, ...menu]).output);
	expectHref(screen.getByText('read '), docs);
	expectHref(screen.getByText('Menu'), undefined);

	emulator.write(tty.render([link]).output);
	expectHref(screen.getByText('read docs'), docs);
});

function expectHref(region: RegionInspection, href: string | undefined): void {
	for (const cell of region.cells()) {
		expect(cell.hyperlink, region.text()).toBe(href);
	}
}
