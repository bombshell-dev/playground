import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { run } from 'effection';
import {
	createTerminal,
	failedCapture,
	parseRecording,
	replayTrace,
	type Capture,
	type InProcessTerminal,
	type Recording,
	type ArtifactOptions,
} from '../src/index.ts';
import { withTerminal } from '../src/effection/index.ts';

interface Fixture extends AsyncDisposable {
	directory: string;
	root: string;
	terminal: InProcessTerminal;
	draw(text: string, error?: Error): Promise<Capture<void>>;
	recording(name: string): Promise<Recording>;
}

async function fixture(options: ArtifactOptions = {}): Promise<Fixture> {
	const directory = await mkdtemp(tmpdir() + '/ghostwright-artifacts-');
	const root = directory + '/slider';
	const terminal = await createTerminal({
		name: 'slider',
		viewport: { columns: 16, rows: 2 },
		artifacts: { directory, ...options },
	});
	const draw = (text: string, error?: Error): Promise<Capture<void>> =>
		terminal.capture(() => {
			terminal.appIO.output.write('\x1b[H' + text);
			if (error) throw error;
		});
	const recording = async (name: string): Promise<Recording> =>
		parseRecording(await readFile(root + '/' + name + '/recording.json', 'utf8'));
	return {
		directory,
		root,
		terminal,
		draw,
		recording,
		async [Symbol.asyncDispose]() {
			await terminal.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}

test('refresh the latest replay without losing the last failure', async () => {
	await using t = await fixture({ retention: 'on' });
	const error = new TypeError('Expected 50%');
	await expect(t.draw('49%', error)).rejects.toBe(error);
	expect(error).toMatchObject({ artifactPath: t.root + '/last-failure' });
	const failed = failedCapture(error)!.recording;
	expect(await t.recording('latest')).toEqual(failed);
	expect(await readFile(t.root + '/last-failure/replay.html', 'utf8')).toContain('Expected 50%');

	const fixed = await t.draw('50%');
	expect(fixed.artifactPath).toBe(t.root + '/latest');
	expect(await t.recording('latest')).toEqual(fixed.recording);
	expect(await t.recording('last-failure')).toEqual(failed);
	expect(await readFile(t.root + '/latest/replay.html', 'utf8')).not.toContain('Expected 50%');
	expect((await readdir(t.root)).toSorted()).toEqual(['last-failure', 'latest']);

	const again = new TypeError('Expected 100%');
	await expect(t.draw('99%', again)).rejects.toBe(again);
	expect(await t.recording('last-failure')).toEqual(failedCapture(again)!.recording);
});

test('failure-only retention clears stale latest evidence after a pass', async () => {
	await using t = await fixture();
	await t.draw('pass');
	expect(await readdir(t.directory)).toEqual([]);
	await expect(t.draw('fail', new TypeError('missing'))).rejects.toThrow('missing');
	await t.draw('pass');
	expect(await readdir(t.root)).toEqual(['last-failure']);
});

test('numeric history rotates across sessions and pins the last failure outside the window', async () => {
	await using t = await fixture({ history: 2, retention: 'on' });
	await expect(t.draw('fail', new TypeError('missing'))).rejects.toThrow('missing');
	const failed = await t.recording('last-failure');
	const second = await t.draw('two');
	await using retry = await createTerminal({
		name: 'slider',
		artifacts: { directory: t.directory, history: 2, retention: 'on' },
	});
	const third = await retry.capture(() => retry.appIO.output.write('three'));
	const history = (await readdir(t.root + '/history')).toSorted();
	expect(history).toHaveLength(2);
	expect(await t.recording('history/' + history[0])).toEqual(second.recording);
	expect(await t.recording('history/' + history[1])).toEqual(third.recording);
	expect(await t.recording('last-failure')).toEqual(failed);
});

test('parallel writers preserve every run with all history', async () => {
	await using t = await fixture({ history: 'all', retention: 'on' });
	await Promise.all([t.draw('A'), t.draw('B'), t.draw('C')]);
	expect(await readdir(t.root + '/history')).toHaveLength(3);
	expect((await readdir(t.root)).toSorted()).toEqual(['history', 'latest']);
});

test('nested clips export once and never save the input log or callback result', async () => {
	await using t = await fixture({ history: 'all', retention: 'on' });
	// Echoed input is visible output and belongs in a replay.
	t.terminal.appIO.input.setRawMode(true);
	const clip = await t.terminal.capture({ input: 'bytes' }, async ({ capture }) => {
		await capture(({ keyboard }) => keyboard.type('private'));
		return 'hidden value';
	});
	expect(clip.io[0]).toHaveProperty('base64');
	expect(await readdir(t.root + '/history')).toHaveLength(1);
	for (const file of await readdir(t.root + '/latest')) {
		const contents = await readFile(t.root + '/latest/' + file, 'utf8');
		expect(contents).not.toContain('hidden value');
		expect(contents).not.toContain(Buffer.from('private').toString('base64'));
	}
});

test('invalid names and history limits are rejected before running the app', async () => {
	for (const history of [0, -1, 1.5, Infinity, NaN]) {
		await expect(createTerminal({ artifacts: { history } })).rejects.toThrow('history');
	}
	await expect(createTerminal({ name: '../outside', artifacts: {} })).rejects.toThrow('name');
});

test('unmanaged directories survive failed exports and the original assertion wins', async () => {
	await using t = await fixture({ retention: 'on' });
	await mkdir(t.root + '/latest', { recursive: true });
	await writeFile(t.root + '/latest/mine.txt', 'keep');
	const error = new TypeError('original failure');
	await expect(t.draw('fail', error)).rejects.toBe(error);
	expect(error).toHaveProperty('suppressed');
	expect(await readFile(t.root + '/latest/mine.txt', 'utf8')).toBe('keep');
	expect(await readdir(t.root)).toEqual(['latest']);
});

test('Effection rotates replayable PTY traces separately from display recordings', async () => {
	await using t = await fixture();
	const options = {
		name: 'slider',
		command: process.execPath,
		args: ['-e', "process.stdout.write('Ready'); process.stdin.resume()"],
		trace: 'on' as const,
		artifacts: { directory: t.directory, retention: 'on' as const },
	};
	async function attempt(): Promise<void> {
		await run(function* () {
			yield* withTerminal(options, function* (terminal) {
				yield* terminal.capture(function* ({ screen }) {
					yield* screen.findByText('Ready');
				});
			});
		});
	}
	await attempt();
	await attempt();
	expect(await readdir(t.root + '/traces')).toEqual(['latest']);
	const replay = await replayTrace(t.root + '/traces/latest');
	expect(replay.finalSnapshot.lines[0]!.text).toContain('Ready');
	expect(await readdir(t.root + '/latest')).toContain('replay.html');
});

test('a renderer failure retains the failed recording and the original exception', async () => {
	await using t = await fixture();
	const unavailable = new TypeError('native renderer unavailable');
	await using terminal = await createTerminal({
		name: 'slider',
		artifacts: { directory: t.directory },
		renderer: async () => {
			throw unavailable;
		},
	});
	const error = new TypeError('expected the label');
	await expect(
		terminal.capture(() => {
			throw error;
		}),
	).rejects.toBe(error);
	expect(error).toMatchObject({ suppressed: [unavailable] });
	expect(await t.recording('last-failure')).toEqual(failedCapture(error)!.recording);
	expect(await readFile(t.root + '/last-failure/failure.txt', 'utf8')).toBe(error.message);
});

test('rotation refuses to delete an extra file in a managed directory', async () => {
	await using t = await fixture({ retention: 'on' });
	const first = await t.draw('initial');
	await writeFile(t.root + '/latest/notes.txt', 'keep');
	await expect(t.draw('updated')).rejects.toThrow('Unrecognized files');
	expect(await readFile(t.root + '/latest/notes.txt', 'utf8')).toBe('keep');
	expect(await t.recording('latest')).toEqual(first.recording);
});
