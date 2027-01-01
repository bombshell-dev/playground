// oxlint-disable bombshell-dev/exported-function-async -- Options are needed before opening the terminal.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { TestContext } from 'vitest';
import type { Capture } from '../execution.ts';
import type { EmulatorOptions } from '../types.ts';
import { failedRecording, type Recording } from '../tracing/recording.ts';
import { kittyLayers } from './kitty.ts';

function defaultName(task: TestContext['task']): string {
	const slug =
		task.name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '') || 'terminal';
	const scope = task.id || task.fullName;
	if (!scope) return slug;
	const suffix = createHash('sha256').update(scope).digest('hex').slice(0, 8);
	return `${slug.slice(0, 80)}-${suffix}`;
}

/** Capture settings shared by emulators and in-process terminals. */
export interface TerminalReportOptions extends Pick<
	EmulatorOptions,
	'name' | 'artifacts' | 'renderer'
> {
	/** Attach raw display output and Kitty overlays for the interactive panel. */
	browser?: boolean;
}

/** Attach retained captures to this test without replacing the test's own failure. */
export function terminalReport(
	{ task, annotate }: Pick<TestContext, 'task' | 'annotate'>,
	{ browser = false, name, artifacts, renderer }: TerminalReportOptions = {},
): {
	options: Pick<EmulatorOptions, 'name' | 'artifacts' | 'renderer'>;
	attach<T>(capture: Promise<Capture<T>>): Promise<Capture<T>>;
} {
	const frames = new WeakMap<Recording, Uint8Array>();
	const options: Pick<EmulatorOptions, 'name' | 'artifacts' | 'renderer'> = {
		name: name ?? defaultName(task),
		artifacts: { retention: browser || task.fails ? 'on' : 'retain-on-failure', ...artifacts },
	};
	if (renderer) {
		options.renderer = async (recording) => {
			const result = await renderer(recording);
			const last = result.images.at(-1);
			if (last) frames.set(recording, last);
			return result;
		};
	}

	async function attachFiles(directory: string, recording: Recording): Promise<void> {
		if (browser) {
			const overlays = await kittyLayers(recording);
			await annotate('Ghostwright terminal', {
				body: Buffer.from(JSON.stringify({ title: task.name, recording, overlays })),
				contentType: 'application/json',
			});
		}
		const last = frames.get(recording);
		if (last) await annotate('Native Ghostty frame', { body: last, contentType: 'image/png' });
		let html: Buffer;
		try {
			html = await readFile(new URL('replay.html', pathToFileURL(directory + '/')));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
			throw error;
		}
		await annotate('Ghostwright replay', { body: html, contentType: 'text/html' });
	}

	return {
		options,
		async attach<T>(capture: Promise<Capture<T>>): Promise<Capture<T>> {
			let clip: Capture<T>;
			try {
				clip = await capture;
			} catch (error) {
				const recording = failedRecording(error);
				if (
					recording &&
					error instanceof Error &&
					'artifactPath' in error &&
					typeof error.artifactPath === 'string'
				) {
					await attachFiles(error.artifactPath, recording).catch(console.error);
				}
				throw error;
			}
			if (clip.artifactPath) {
				await attachFiles(clip.artifactPath, clip.recording).catch(console.error);
			}
			return clip;
		},
	};
}
