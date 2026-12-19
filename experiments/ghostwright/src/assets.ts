import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { AssetIntegrityError } from './errors.ts';

// Both src/ and the bundled dist/ chunks sit directly under the package root.
export const PACKAGE_VERSION = pkg.version;
export const artifactRoot = fileURLToPath(new URL('../artifacts/', import.meta.url));

export const terminfoEntries = [
	'terminfo/67/ghostty',
	'terminfo/78/xterm-ghostty',
	'terminfo/g/ghostty',
	'terminfo/x/xterm-ghostty',
] as const;

interface Manifest {
	ghostty: { commit: string };
	artifacts: Record<string, { sha256: string }>;
}

/** Read the manifest distributed alongside the native artifacts. */
export async function readManifest(): Promise<Manifest> {
	return JSON.parse(await readFile(new URL('../ghostty.lock.json', import.meta.url), 'utf8'));
}

/** Verify the exact bytes that will be handed to the emulator. */
export async function readVerifiedAsset(
	path: string,
	expected: string | undefined,
): Promise<Buffer<ArrayBuffer>> {
	const bytes = await readFile(path);
	const actual = createHash('sha256').update(bytes).digest('hex');
	if (!expected || actual !== expected)
		throw new AssetIntegrityError(
			`${path}: checksum mismatch (expected ${expected ?? 'manifest entry'}, got ${actual})`,
		);
	return bytes;
}
