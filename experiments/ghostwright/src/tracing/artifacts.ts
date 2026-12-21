import { randomUUID } from 'node:crypto';
import {
	rmdir,
	copyFile,
	link,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises';
// oxlint-disable-next-line no-restricted-imports -- Each named terminal owns a directory under the requested root.
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { InvalidOptionsError, TraceWriteError } from '../errors.ts';
import type { ArtifactOptions } from '../types.ts';
import type { CaptureEvidence } from './recording.ts';
import { render } from '../viewer.ts';

type Files = Record<string, string | Uint8Array>;
const runName = /^\d{16}-[a-f0-9-]{36}$/;

function missing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function isDirectory(path: string): Promise<boolean> {
	try {
		if (!(await lstat(path)).isDirectory())
			throw new TraceWriteError(`Expected a directory at ${path}`);
		return true;
	} catch (error) {
		if (missing(error)) return false;
		throw error;
	}
}

// Refuse to rotate someone else's directory, even when it happens to be named "latest".
async function owned(path: string): Promise<boolean> {
	if (!(await isDirectory(path))) return false;
	const contents = await readdir(path, { withFileTypes: true });
	if (!contents.some((entry) => entry.name === 'manifest.json' && entry.isFile()))
		throw new TraceWriteError(`Unmanaged artifact directory at ${path}`);
	const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
	if (
		manifest.format !== 'ghostwright-artifacts-v1' ||
		!runName.test(manifest.id) ||
		!Array.isArray(manifest.files) ||
		contents.some(
			(entry) =>
				!entry.isFile() || (entry.name !== 'manifest.json' && !manifest.files.includes(entry.name)),
		)
	)
		throw new TraceWriteError(`Unrecognized files in artifact directory at ${path}`);
	return true;
}

// Publish a complete set together. Share the file contents with any other retained copies.
async function replace(source: string, target: string): Promise<void> {
	const next = await mkdtemp(source + '-copy-');
	const previous = next + '-previous';
	try {
		for (const name of await readdir(source)) {
			const from = join(source, name),
				to = join(next, name);
			try {
				await link(from, to);
			} catch (error) {
				if (!['EPERM', 'ENOTSUP', 'EXDEV'].includes((error as NodeJS.ErrnoException).code ?? ''))
					throw error;
				await copyFile(from, to);
			}
		}
		const exists = await owned(target);
		if (exists) await rename(target, previous);
		try {
			await rename(next, target);
		} catch (error) {
			if (exists) await rename(previous, target);
			throw error;
		}
		if (exists) await rm(previous, { recursive: true });
	} finally {
		await rm(next, { recursive: true, force: true });
	}
}

/** A capture and a PTY trace rotate independently, with the same history limit. */
export class ArtifactStore {
	readonly root: string;
	readonly retention: 'on' | 'retain-on-failure' | 'off';
	readonly history: number;
	constructor(options: ArtifactOptions, name = 'session') {
		const {
			history = 'latest',
			retention = 'retain-on-failure',
			directory = '.ghostwright',
		} = options;
		if (
			history !== 'all' &&
			history !== 'latest' &&
			(!Number.isSafeInteger(history) || history < 1)
		)
			throw new InvalidOptionsError('Artifact history must be latest, all or a positive integer');
		if (!['on', 'retain-on-failure', 'off'].includes(retention))
			throw new InvalidOptionsError('Invalid artifact retention policy');
		if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*$/.test(name) || /[. ]$/.test(name))
			throw new InvalidOptionsError('Use a single file-safe terminal name for artifacts');
		this.root = resolve(directory, name);
		this.retention = retention;
		this.history = history === 'all' ? Infinity : history === 'latest' ? 1 : history;
	}

	async capture(clip: CaptureEvidence): Promise<string | undefined> {
		if (this.retention === 'off') return;
		if (this.retention !== 'on') return this.clear();
		return this.save(
			{
				'recording.json': JSON.stringify(clip.recording),
				'replay.html': await render(clip),
			},
			false,
		);
	}

	/** Diagnostics must never replace an assertion or lose its recording on renderer failure. */
	async failure(clip: CaptureEvidence, error: object): Promise<void> {
		if (this.retention === 'off') return;
		const suppressed: unknown[] = [];
		try {
			const failure = error instanceof Error ? error.message : String(error);
			const files: Files = { 'recording.json': JSON.stringify(clip.recording) };
			try {
				files['replay.html'] = await render(clip, { failure });
			} catch (cause) {
				suppressed.push(cause);
				files['failure.txt'] = failure;
			}
			const artifactPath = await this.save(files, true);
			if (Object.isExtensible(error)) Object.assign(error, { artifactPath });
		} catch (cause) {
			suppressed.push(cause);
		}
		if (suppressed.length && Object.isExtensible(error)) Object.assign(error, { suppressed });
	}

	// Serialize short publication steps across workers. Rendering happens before locking.
	async #locked<T>(publish: () => Promise<T>): Promise<T> {
		const lock = join(this.root, '.publishing');
		const deadline = Date.now() + 5000;
		for (;;) {
			try {
				await mkdir(lock, { mode: 0o700 });
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > deadline)
					throw error;
				await delay(10);
			}
		}
		try {
			return await publish();
		} finally {
			await rmdir(lock);
		}
	}

	async clear(): Promise<undefined> {
		if (!(await isDirectory(this.root))) return;
		await this.#locked(async () => {
			const latest = join(this.root, 'latest');
			if (await owned(latest)) await rm(latest, { recursive: true });
		});
	}

	async save(files: Files, failed: boolean): Promise<string> {
		await mkdir(this.root, { recursive: true, mode: 0o700 });
		await isDirectory(this.root);
		const stage = await mkdtemp(join(this.root, '.pending-'));
		try {
			for (const [name, content] of Object.entries(files))
				await writeFile(join(stage, name), content, { mode: 0o600 });
			return await this.#locked(async () => {
				const history = join(this.root, 'history');
				const runs = (await isDirectory(history))
					? (await readdir(history)).filter((name) => runName.test(name)).toSorted()
					: [];
				const sequence = Math.max(Date.now(), Number(runs.at(-1)?.slice(0, 16) ?? 0) + 1);
				const id = String(sequence).padStart(16, '0') + '-' + randomUUID();
				const manifest = {
					format: 'ghostwright-artifacts-v1',
					id,
					failed,
					files: Object.keys(files),
				};
				await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
				const latest = join(this.root, 'latest');
				const lastFailure = join(this.root, 'last-failure');
				await replace(stage, latest);
				if (failed) await replace(stage, lastFailure);
				if (this.history > 1) {
					await mkdir(history, { recursive: true, mode: 0o700 });
					await rename(stage, join(history, id));
					runs.push(id);
				}
				const remove = runs.length - (this.history === 1 ? 0 : this.history);
				for (const run of runs.slice(0, Math.max(0, remove))) {
					const path = join(history, run);
					if (await owned(path)) await rm(path, { recursive: true });
				}
				return failed ? lastFailure : latest;
			});
		} finally {
			await rm(stage, { recursive: true, force: true });
		}
	}
}
