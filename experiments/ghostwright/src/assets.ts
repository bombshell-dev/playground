import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { PROTOCOL_MARKER, PROTOCOL_VERSION } from './pty/protocol.ts';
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

/** An older build can still match the last recorded checksum for its platform. */
export function verifyHostProtocol(bytes: Buffer): void {
	if (!bytes.includes(PROTOCOL_MARKER))
		throw new AssetIntegrityError(
			`Expected a Ghostwright PTY host with protocol version ${PROTOCOL_VERSION}. Install a matching package or run \`bun run setup\` in a source checkout.`,
		);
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
			`${path}: checksum mismatch (expected ${expected ?? 'manifest entry'}, got ${actual}). Reinstall the package or run \`bun run setup\` in a source checkout.`,
		);
	return bytes;
}
