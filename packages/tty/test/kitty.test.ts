import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { close, createTerm, grow, open, text } from '@bomb.sh/tty';
import { createRecorder, createTerminal, streams, textLocator } from 'ghostwright';
import { expect, test } from 'vitest';
import { screenshot } from './kitty/index.ts';

const dir = '.ghostwright/kitty';
const native = test.runIf(process.env.GHOSTWRIGHT_KITTY === '1');

native('Kitty previews the URL under the pointer', { timeout: 30000 }, async () => {
	const recorder = createRecorder();
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 40, rows: 5 },
		extensions: [recorder],
	});
	const { appIO, screen, mouse } = terminal;
	const tty = await createTerm({ width: 40, height: 5 });
	const link = textLocator('docs');

	async function capture(name: string, href?: string): Promise<Buffer> {
		const frame = tty.render([text('see '), text('docs', { href }), text(' now')]);
		appIO.output.write(Buffer.from(frame.output));
		for (const cell of screen.getBy(link).cells()) expect(cell.hyperlink).toBe(href);

		await mouse.hover(link);
		expect(appIO.input.read()).toBeNull();
		return previewPixels(name, await screenshot(recorder.snapshot()));
	}

	const docs = await capture('docs', 'https://example.com/docs');
	const guide = await capture('guide', 'https://example.com/guide');
	const plain = await capture('plain');

	expect(new Set(docs).size).toBeGreaterThan(1);
	expect(new Set(guide).size).toBeGreaterThan(1);
	expect(guide.equals(docs)).toBe(false);
	expect(new Set(plain).size).toBe(1);
});

native(
	'the pointer follows the link onto its second row after resize',
	{ timeout: 15000 },
	async () => {
		const recorder = createRecorder();
		await using terminal = await createTerminal({
			transport: streams(),
			viewport: { columns: 60, rows: 6 },
			extensions: [recorder],
		});
		const { appIO, screen, mouse } = terminal;
		const tty = await createTerm({ width: 60, height: 6 });
		const instructions = [
			open('link', { layout: { width: grow(), height: grow() } }),
			text('Follow the link to the Ghostwright documentation', {
				href: 'https://example.com/docs',
			}),
			close(),
		];
		appIO.output.write(Buffer.from(tty.render(instructions).output));
		appIO.output.once('resize', () => {
			tty.update([{ type: 'resize', width: appIO.output.columns, height: appIO.output.rows }]);
			appIO.output.write(Buffer.from(tty.render(instructions).output));
		});

		const label = textLocator('documentation');
		expect(screen.getBy(label).bounds.row).toBe(0);
		await terminal.resize({ columns: 36, rows: 5 });
		expect(screen.getBy(label).bounds.row).toBe(1);
		await mouse.hover(label);

		const preview = await previewPixels('wrapped', await screenshot(recorder.snapshot()));
		expect(new Set(preview).size).toBeGreaterThan(1);
	},
);

// Only Kitty's URL preview reaches the bottom third. Ignore the text and both cursors.
async function previewPixels(name: string, png: Buffer): Promise<Buffer> {
	await mkdir(dir, { recursive: true });
	await writeFile(`${dir}/${name}.png`, png);
	return execFileSync(
		'ffmpeg',
		[
			'-loglevel',
			'error',
			'-i',
			'pipe:0',
			'-vf',
			'crop=iw:ih/3:0:ih-oh',
			'-pix_fmt',
			'gray',
			'-f',
			'rawvideo',
			'pipe:1',
		],
		{ input: png },
	);
}
