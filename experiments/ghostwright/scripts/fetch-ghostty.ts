import { fileURLToPath } from 'node:url';
import { $ } from 'bun';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { GhostwrightError } from '../src/errors.ts';

const root = fileURLToPath(new URL('..', import.meta.url)),
	cache = `${root}/.cache/ghostty`,
	lock = JSON.parse(await readFile(`${root}/ghostty.lock.json`, 'utf8'));
await mkdir(`${root}/.cache`, { recursive: true });
// Keep the commit available for both builds without checking out over an older
// release's patched files. Each build exports its own tree with git archive.
if (!existsSync(`${cache}/.git`)) await $`git init --quiet ${cache}`;
await $`git -C ${cache} fetch --depth=1 ${lock.ghostty.repository} ${lock.ghostty.commit}`;
const actual = (await $`git -C ${cache} rev-parse FETCH_HEAD`.text()).trim();
if (actual !== lock.ghostty.commit)
	throw new GhostwrightError({
		code: 'GW_CHECKOUT_MISMATCH',
		message: `Ghostty fetch mismatch: expected ${lock.ghostty.commit}, got ${actual}`,
	});
