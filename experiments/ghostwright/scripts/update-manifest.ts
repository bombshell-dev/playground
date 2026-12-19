import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { terminfoEntries } from '../src/assets.ts';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// Refresh only local checksums. Preserve build flags, ABI metadata and other targets.
const root = new URL('../', import.meta.url),
	artifactsRoot = new URL('artifacts/', root),
	lockUrl = new URL('ghostty.lock.json', root),
	lock = JSON.parse(await readFile(lockUrl, 'utf8'));

const built: string[] = [];
for (const name of await readdir(artifactsRoot))
	if (name === 'ghostty-vt.wasm' || name.startsWith('pty-host-')) built.push(name);
for (const name of terminfoEntries)
	try {
		await stat(new URL(name, artifactsRoot));
		built.push(name);
	} catch {
		// terminfo entry not compiled on this machine; keep any recorded checksum.
	}

const artifacts: Record<string, { sha256: string }> = { ...lock.artifacts },
	refreshed: string[] = [];
for (const name of built.toSorted()) {
	const key = `artifacts/${name}`,
		sha256 = createHash('sha256')
			.update(await readFile(new URL(name, artifactsRoot)))
			.digest('hex');
	if (artifacts[key]?.sha256 !== sha256) refreshed.push(key);
	artifacts[key] = { sha256 };
}

const preserved = Object.keys(artifacts).filter(
	(key) => !built.some((name) => `artifacts/${name}` === key),
);
lock.artifacts = Object.fromEntries(
	Object.entries(artifacts).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
);
await writeFile(lockUrl, JSON.stringify(lock, null, '\t') + '\n');

// JSON.stringify expands short arrays that the committed lockfile keeps inline.
// Normalize through the repo formatter so a no-op build produces no diff. This
// is best effort: the lockfile is valid JSON either way.
for (let dir = new URL('./', lockUrl); ; dir = new URL('../', dir)) {
	const bsh = new URL('node_modules/.bin/bsh', dir);
	if (existsSync(bsh)) {
		spawnSync(fileURLToPath(bsh), ['format', fileURLToPath(lockUrl)], { stdio: 'ignore' });
		break;
	}
	if (new URL('../', dir).href === dir.href) break;
}

console.info(
	`manifest: ${refreshed.length} checksum(s) updated, ${built.length - refreshed.length} unchanged, ${preserved.length} preserved for targets not built here${
		preserved.length ? ` (${preserved.join(', ')})` : ''
	}`,
);
