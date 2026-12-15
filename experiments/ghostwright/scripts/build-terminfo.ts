import { $ } from 'bun';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { terminfoEntries } from '../src/assets.ts';

// tic uses letter directories on Linux, hex on macOS, and may symlink aliases.
// npm omits symlinks, so materialize each spelling from the same compiled entry.
const root = new URL('../', import.meta.url);
const source = fileURLToPath(new URL('native/terminfo/xterm-ghostty.src', root));
const temp = await mkdtemp(`${tmpdir()}/ghostwright-terminfo-`);
try {
	await $`tic -x -o ${temp} ${source}`;
	const compiled = existsSync(`${temp}/x/xterm-ghostty`)
		? `${temp}/x/xterm-ghostty`
		: `${temp}/78/xterm-ghostty`;
	for (const name of terminfoEntries) {
		const destination = new URL(`artifacts/${name}`, root);
		await mkdir(new URL('.', destination), { recursive: true });
		await rm(destination, { force: true });
		await copyFile(compiled, destination);
	}
} finally {
	await rm(temp, { recursive: true, force: true });
}
