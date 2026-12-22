import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
// oxlint-disable-next-line no-restricted-imports -- path module needed for path resolution
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { HistoryEvictedError, StrictLocatorError } from '../src/errors.ts';
import {
	type ScreenRevision,
	replayTrace,
	GhostwrightError,
	textLocator,
	withTerminal,
} from '../src/index.ts';

const node = process.execPath;

test('lazy locators preserve wide-cell geometry and strictness', async () => {
	await withTerminal(
		{
			command: node,
			args: ['-e', `setTimeout(() => process.stdout.write("文字 unique duplicate duplicate"), 20)`],
			viewport: { columns: 50, rows: 4 },
			trace: 'off',
		},
		async (terminal) => {
			const wide = textLocator('文字');
			const match = await terminal.screen.findBy(wide);
			expect(match.bounds).toEqual({ column: 0, row: 0, width: 4, height: 1 });
			await expect(terminal.mouse.click(textLocator('duplicate'))).rejects.toBeInstanceOf(
				StrictLocatorError,
			);
			expect(terminal.screen.getBy(textLocator('duplicate').nth(1)).bounds.column).toBeGreaterThan(
				terminal.screen.getBy(textLocator('duplicate').nth(0)).bounds.column,
			);
		},
	);
});

test('visual stability uses the existing visual-change timestamp', async () => {
	await withTerminal(
		{
			command: node,
			args: ['-e', `process.stdout.write("stable"); setTimeout(() => {}, 250)`],
			trace: 'off',
		},
		async (terminal) => {
			await terminal.screen.findByText('stable');
			await new Promise((resolve) => setTimeout(resolve, 120));
			const started = performance.now();
			await terminal.screen.findByText('stable', { settleMs: 100 });
			expect(performance.now() - started).toBeLessThan(50);
		},
	);
});

test('history eviction is explicit', async () => {
	await withTerminal(
		{
			command: node,
			args: [
				'-e',
				`let i=0; const timer=setInterval(() => { process.stdout.write("\\r" + i++); if(i===8){clearInterval(timer);setTimeout(()=>process.exit(),20)} }, 15)`,
			],
			history: { maxRevisions: 2 },
			trace: 'off',
		},
		async (terminal) => {
			const receipt = await terminal.resize({ columns: 80, rows: 24 });
			await terminal.process.waitForExit();
			await expect(
				terminal.revisions.collect({
					since: receipt,
					until: (snapshot) => snapshot.lines.some((line) => line.text.includes('never')),
					timeoutMs: 10,
				}),
			).rejects.toBeInstanceOf(HistoryEvictedError);
		},
	);
});

test('trace-on artifacts replay the same final terminal state', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-replay-test-'));
	try {
		let expected = '';
		await withTerminal(
			{
				command: node,
				args: ['-e', `process.stdout.write("first\\rsecond")`],
				trace: { policy: 'on', directory },
			},
			async (terminal) => {
				await terminal.process.waitForExit();
				expected = terminal.screen.getText();
			},
		);
		const [artifact] = await readdir(directory),
			replay = await replayTrace(join(directory, artifact));
		expect(replay.finalSnapshot.lines.map((line) => line.text).join('\n')).toBe(expected);
		expect(replay.revisions.length).toBeGreaterThan(0);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

function revisionSummary({
	sequence,
	cause,
	sourceFrameSequence,
	changedRows,
	visualChange,
}: ScreenRevision): Omit<ScreenRevision, 'snapshot' | 'timestamp'> {
	return { sequence, cause, sourceFrameSequence, changedRows, visualChange };
}

test('live and replayed revisions agree on resize, repaint and metadata changes', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-resize-replay-'));
	try {
		const expected = await withTerminal(
			{
				command: node,
				args: [
					'-e',
					String.raw`
				process.stdin.setRawMode(true);
				process.stdout.on('resize', () => {
					const { columns, rows } = process.stdout;
					const lines = Array.from({ length: rows }, (_, row) =>
						(row === 0 ? 'TOP' : row === rows - 1 ? 'BOTTOM' : 'body').padEnd(columns, '.'));
					process.stdout.write('\x1b[2J\x1b[H' + lines.join('\r\n'));
				});
				process.stdin.once('data', () => process.stdout.write('\x1b]2;Complete\x07', () => process.exit(0)));
				process.stdout.write('\x1b[?1049hREADY');
			`,
				],
				viewport: { widthPixels: 720, heightPixels: 190, cellWidth: 9, cellHeight: 19 },
				trace: { policy: 'on', directory },
			},
			async (terminal) => {
				await terminal.screen.findByText('READY');
				await terminal.resize({ columns: 36, rows: 4 });
				await terminal.waitFor(
					() => {
						const screen = terminal.screen.current();
						expect(screen.lines[0].text.startsWith('TOP')).toBe(true);
						expect(screen.lines[3].text.startsWith('BOTTOM')).toBe(true);
					},
					{ settleMs: 100 },
				);
				await terminal.keyboard.press('Enter');
				await terminal.process.waitForExit();
				return {
					text: terminal.screen.getText(),
					revisions: terminal.screen.revisions({ since: 0 }).map(revisionSummary),
				};
			},
		);
		const [artifact] = await readdir(directory);
		const metadata = JSON.parse(await readFile(join(directory, artifact, 'metadata.json'), 'utf8'));
		expect(metadata.profile).toMatchObject({ cellWidth: 9, cellHeight: 19 });
		const replay = await replayTrace(join(directory, artifact));
		expect(replay.finalSnapshot.viewport).toEqual({
			columns: 36,
			rows: 4,
			cellWidth: 9,
			cellHeight: 19,
			widthPixels: 324,
			heightPixels: 76,
		});
		expect(replay.finalSnapshot.lines.map((line) => line.text).join('\n')).toBe(expected.text);
		expect(replay.finalSnapshot.title).toBe('Complete');
		expect(expected.revisions.at(-1)).toMatchObject({ changedRows: [], visualChange: false });
		expect(replay.revisions.map(revisionSummary)).toEqual(expected.revisions);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('replay rejects incomplete recordings instead of reconstructing a plausible screen', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-incomplete-replay-'));
	// Keep the files if any assertion fails, including failures during offline replay.
	await withTerminal(
		{
			command: node,
			args: ['-e', 'process.stdout.write("complete terminal output")'],
			trace: { policy: 'on', directory },
		},
		async (terminal) => {
			await terminal.process.waitForExit();
		},
	);
	const path = join(directory, (await readdir(directory))[0]!);
	const metadataPath = join(path, 'metadata.json');
	const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
	expect(metadata.schemaVersion).toBe(2);
	await writeFile(metadataPath, JSON.stringify({ ...metadata, schemaVersion: 1 }));
	await expect(replayTrace(path)).rejects.toThrow('Unsupported trace schema');
	for (const field of ['backend', 'extensions']) {
		const incomplete = { ...metadata };
		delete incomplete[field];
		await writeFile(metadataPath, JSON.stringify(incomplete));
		await expect(replayTrace(path)).rejects.toMatchObject({ code: 'GW_ASSET_INTEGRITY' });
	}
	await writeFile(metadataPath, JSON.stringify(metadata));
	const eventsPath = join(path, 'trace.jsonl');
	const outputPath = join(path, 'output.bin');
	const events = await readFile(eventsPath, 'utf8');
	const output = await readFile(outputPath);

	await writeFile(eventsPath, events.replace('"schemaVersion":2', '"schemaVersion":1'));
	await expect(replayTrace(path)).rejects.toThrow('Unsupported trace event schema');
	await writeFile(eventsPath, events.split('\n').slice(1).join('\n'));
	await expect(replayTrace(path)).rejects.toMatchObject({
		code: 'GW_ASSET_INTEGRITY',
		message: expect.stringContaining('Trace beginning was evicted'),
	});
	await writeFile(eventsPath, events);

	await writeFile(outputPath, output.subarray(0, output.length - 1));
	await expect(replayTrace(path)).rejects.toMatchObject({
		code: 'GW_ASSET_INTEGRITY',
		message: expect.stringContaining('Trace raw range is incomplete'),
	});
	await writeFile(outputPath, output);

	const replay = await replayTrace(path);
	expect(replay.finalSnapshot.lines[0]!.text).toContain('complete terminal output');
	await rm(directory, { recursive: true, force: true });
});

test('marked input is redacted from trace bytes', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-redaction-test-'));
	try {
		await withTerminal(
			{
				command: node,
				args: [
					'-e',
					`process.stdin.setRawMode(true); process.stdout.write("READY"); process.stdin.once("data", () => process.exit(0))`,
				],
				trace: { policy: 'on', directory },
			},
			async (terminal) => {
				await terminal.screen.findByText('READY');
				await terminal.keyboard.type('synthetic-input-secret', { trace: 'redact' });
				await terminal.process.waitForExit();
			},
		);
		const [artifact] = await readdir(directory),
			path = join(directory, artifact),
			trace = await readFile(join(path, 'trace.jsonl'), 'utf8'),
			raw = await readFile(join(path, 'output.bin'));
		expect(trace).toContain('"redacted":true');
		expect(trace).not.toContain('synthetic-input-secret');
		expect(raw.includes(Buffer.from('synthetic-input-secret'))).toBe(false);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('retain-on-failure writes private complete artifacts and preserves the primary error', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ghostwright-trace-test-'));
	try {
		let failure: unknown;
		try {
			await withTerminal(
				{
					command: node,
					args: ['-e', `process.stdout.write("actual")`],
					trace: { policy: 'retain-on-failure', directory, redactArgumentIndexes: [1] },
					env: { API_TOKEN: 'synthetic-secret' },
					name: 'trace test',
				},
				async (terminal) => {
					await terminal.screen.findByText('missing', { timeoutMs: 30 });
				},
			);
		} catch (error) {
			failure = error;
		}
		expect(failure).toBeInstanceOf(GhostwrightError);
		const tracePath = (failure as GhostwrightError).tracePath!;
		expect(tracePath).toBeTruthy();
		expect((failure as Error).message).toContain('trace artifact:');
		expect((await readdir(tracePath)).toSorted()).toEqual(
			['failure.txt', 'final-screen.txt', 'metadata.json', 'output.bin', 'trace.jsonl'].toSorted(),
		);
		const metadata = await readFile(join(tracePath, 'metadata.json'), 'utf8'),
			trace = await readFile(join(tracePath, 'trace.jsonl'), 'utf8'),
			mode = (await stat(tracePath)).mode & 0o777;
		expect(mode).toBe(0o700);
		expect(metadata).not.toContain('synthetic-secret');
		expect(metadata).toContain('"<redacted>"');
		const lock = JSON.parse(
			await readFile(new URL('../ghostty.lock.json', import.meta.url), 'utf8'),
		);
		expect(JSON.parse(metadata).backend).toEqual({
			name: 'ghostty',
			version: lock.artifacts['artifacts/ghostty-vt.wasm'].sha256,
		});
		expect(trace).toContain('"type":"session-start"');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
