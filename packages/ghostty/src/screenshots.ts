import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
// oxlint-disable-next-line no-restricted-imports -- Store screenshots beside the declaring test.
import { basename, dirname, join } from 'node:path';
import type { RunnerTestCase } from 'vitest';
import type { Recording } from 'ghostwright';
import { InvalidOptionsError } from 'ghostwright/errors';
import { PNG } from 'pngjs';
import { explainLayers, layers, type PointerCapture } from './layers.ts';
import { png } from './png.ts';

interface Snapshot {
	testPath: string;
	name: string;
	update: 'all' | 'new' | 'none';
	recording: Recording;
	actual: Buffer;
	rgbTolerance?: number;
	pointer?: PointerCapture;
}

function validateName(name: string): void {
	if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name))
		throw new InvalidOptionsError(
			'Name the screenshot using letters, numbers, underscores or hyphens',
		);
}

interface Claim {
	id: string;
	attempt: number;
}

// Vitest creates a snapshot state per test file and shares it across concurrent tests.
const claims = new WeakMap<object, Map<string, Claim>>();

/** Reserve the path before rendering so a second assertion cannot replace evidence. */
export function claimScreenshot(
	name: string,
	{ state, task }: { state: object; task?: Pick<RunnerTestCase, 'id' | 'result'> },
): void {
	validateName(name);
	if (!task) throw new InvalidOptionsError('Screenshot assertions require a running test');
	let names = claims.get(state);
	if (!names) {
		names = new Map();
		claims.set(state, names);
	}
	// Reject case-only collisions even on a case-sensitive development machine.
	const key = name.toLowerCase();
	const previous = names.get(key);
	const attempt = (task.result?.retryCount ?? 0) + (task.result?.repeatCount ?? 0);
	if (previous && (previous.id !== task.id || previous.attempt === attempt))
		throw new InvalidOptionsError(
			`Duplicate screenshot "${name}". Use a unique name for each screenshot in this test file.`,
		);
	names.set(key, { id: task.id, attempt });
}

/** Compare decoded RGBA channels, ignoring PNG filters, metadata and compression. */
function difference(
	expected: Buffer,
	{ actual, rgbTolerance = 0 }: Pick<Snapshot, 'actual' | 'rgbTolerance'>,
): { message: string; diff?: Buffer } | undefined {
	const before = PNG.sync.read(expected);
	const after = PNG.sync.read(actual);
	const { width, height } = after;
	if (before.width !== width || before.height !== height)
		return { message: `Expected ${before.width}×${before.height}, received ${width}×${height}` };
	if (before.data.equals(after.data)) return;

	const pixels = Buffer.alloc(after.data.length);
	let changed = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		if (
			Math.abs(before.data[i]! - after.data[i]!) > rgbTolerance ||
			Math.abs(before.data[i + 1]! - after.data[i + 1]!) > rgbTolerance ||
			Math.abs(before.data[i + 2]! - after.data[i + 2]!) > rgbTolerance ||
			before.data[i + 3] !== after.data[i + 3]
		) {
			pixels.writeUInt32BE(0xff2682ff, i);
			changed++;
		} else {
			const gray = Math.round((after.data[i]! + after.data[i + 1]! + after.data[i + 2]!) / 6);
			pixels.fill(gray, i, i + 3);
			pixels[i + 3] = 255;
		}
	}
	if (!changed) return;
	return {
		message: `${changed} of ${width * height} pixels changed`,
		diff: png(pixels, { width, height }),
	};
}

async function readBaseline(path: string): Promise<Buffer | undefined> {
	try {
		return await readFile(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
}

/** Apply the runner’s snapshot policy and preserve evidence for a failed comparison. */
export async function matchScreenshot(snapshot: Snapshot): Promise<string | undefined> {
	const { name, testPath, actual, recording, update, pointer, rgbTolerance = 0 } = snapshot;
	if (!Number.isInteger(rgbTolerance) || rgbTolerance < 0 || rgbTolerance > 255)
		throw new InvalidOptionsError('rgbTolerance must be an integer between 0 and 255');
	validateName(name);
	const key = join(basename(testPath), `${name}.${process.platform}-${process.arch}`);
	const baseline = join(dirname(testPath), '__screenshots__', key + '.png');
	const metadata = join(dirname(testPath), '__screenshots__', key + '.json');
	const evidence = join(dirname(testPath), '.ghostwright', 'screenshots', key);
	const expected = await readBaseline(baseline);
	const mismatch = expected ? difference(expected, snapshot) : { message: 'Missing screenshot' };

	// A retry must never show files from an earlier attempt.
	await rm(evidence, { recursive: true, force: true });
	if (update === 'all' || (!expected && update === 'new')) {
		const details = pointer && (await layers({ actual, recording, pointer }));
		await mkdir(dirname(baseline), { recursive: true });
		if (mismatch) await writeFile(baseline, actual, { flag: expected ? 'w' : 'wx' });
		if (details) await writeFile(metadata, JSON.stringify(details, null, '\t') + '\n');
		else await rm(metadata, { force: true });
		return;
	}

	if (!mismatch) return;

	await mkdir(evidence, { recursive: true });
	await Promise.all([
		writeFile(join(evidence, 'actual.png'), actual),
		expected && writeFile(join(evidence, 'expected.png'), expected),
		mismatch.diff && writeFile(join(evidence, 'diff.png'), mismatch.diff),
		writeFile(join(evidence, 'recording.json'), JSON.stringify(recording), { mode: 0o600 }),
	]);
	const message = [`${name}: ${mismatch.message}`];
	if (pointer && expected) {
		// A failed diagnostic replay must not obscure the original comparison or evidence.
		try {
			const details = await readBaseline(metadata);
			if (details)
				message.push(
					await explainLayers({ metadata: details, expected }, { actual, recording, pointer }),
				);
		} catch {
			message.push('Pointer details unavailable for this baseline.');
		}
	}
	return [
		...message,
		`Baseline: ${baseline}`,
		`Evidence: ${evidence}`,
		'Review the result before updating with vitest run -u.',
	].join('\n');
}
