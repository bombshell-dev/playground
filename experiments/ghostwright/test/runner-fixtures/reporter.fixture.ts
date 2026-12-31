import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmulator } from 'ghostwright';
import { terminalReport } from 'ghostwright/vitest/reporter';

let directory: string;
beforeEach(async () => {
	directory = await mkdtemp(`${tmpdir()}/ghostwright-report-`);
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

it('does not attach a passing capture by default', async (test) => {
	const report = terminalReport(test, { artifacts: { directory } });
	await using terminal = await createEmulator(report.options);

	const clip = await report.attach(
		terminal.capture(({ write }) => {
			write('Ready');
			return 42;
		}),
	);

	expect(clip.value).toBe(42);
	expect(clip.artifactPath).toBeUndefined();
	expect(test.task.annotations).toEqual([]);
});

it('attaches the display recording and portable replay without a renderer', async (test) => {
	const report = terminalReport(test, { browser: true, artifacts: { directory } });
	await using terminal = await createEmulator(report.options);

	const clip = await report.attach(
		terminal.capture(async ({ frame, write }) => {
			await frame(0, () => write('Ready'));
			await frame(100, () => write('!'));
		}),
	);

	const [trace, replay] = test.task.annotations;
	expect(trace.message).toBe('Ghostwright terminal');
	expect(trace.attachment?.contentType).toBe('application/json');
	expect(JSON.parse(Buffer.from(String(trace.attachment!.body), 'base64').toString())).toEqual({
		title: test.task.name,
		recording: clip.recording,
		overlays: [null, null],
	});
	expect(replay.message).toBe('Ghostwright replay');
	expect(replay.attachment?.contentType).toBe('text/html');
});

it('reuses the final rendered frame without attaching raw bytes in a static report', async (test) => {
	const renderer = vi.fn(async () => ({ images: [Uint8Array.of(1), Uint8Array.of(2)] }));
	const report = terminalReport(test, { renderer, artifacts: { directory, retention: 'on' } });
	await using terminal = await createEmulator(report.options);

	await report.attach(
		terminal.capture(async ({ frame, write }) => {
			await frame(0, () => write('A'));
			await frame(50, () => write('B'));
		}),
	);

	expect(renderer).toHaveBeenCalledOnce();
	expect(test.task.annotations.map((note) => note.message)).toEqual([
		'Native Ghostty frame',
		'Ghostwright replay',
	]);
	expect(test.task.annotations[0].attachment?.body).toBe(Buffer.from([2]).toString('base64'));
});

it('attaches the failed recording and rethrows the same assertion', async (test) => {
	const report = terminalReport(test, {
		browser: true,
		artifacts: { directory, retention: 'retain-on-failure' },
	});
	await using terminal = await createEmulator(report.options);
	const assertion = new TypeError('expected Ready');

	const capture = terminal.capture(({ write }) => {
		write('Waiting');
		throw assertion;
	});

	await expect(report.attach(capture)).rejects.toBe(assertion);
	expect(test.task.annotations.map((note) => note.message)).toEqual([
		'Ghostwright terminal',
		'Ghostwright replay',
	]);
});

it('preserves the original assertion when Vitest cannot attach the replay', async ({ task }) => {
	const failure = new TypeError('attachment unavailable');
	const annotate = vi.fn().mockRejectedValue(failure);
	const report = terminalReport({ task, annotate }, { artifacts: { directory } });
	await using terminal = await createEmulator(report.options);
	const assertion = new TypeError('expected Ready');
	using diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});

	const capture = terminal.capture(({ write }) => {
		write('Waiting');
		throw assertion;
	});

	await expect(report.attach(capture)).rejects.toBe(assertion);
	expect(diagnostic).toHaveBeenCalledWith(failure);
});

it('does not fail a passing test when Vitest cannot attach the replay', async ({ task }) => {
	const failure = new TypeError('attachment unavailable');
	const annotate = vi.fn().mockRejectedValue(failure);
	const report = terminalReport({ task, annotate }, { browser: true, artifacts: { directory } });
	await using terminal = await createEmulator(report.options);
	using diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});

	const clip = await report.attach(
		terminal.capture(({ write }) => {
			write('Ready');
			return 42;
		}),
	);

	expect(clip.value).toBe(42);
	expect(diagnostic).toHaveBeenCalledWith(failure);
});

it('skips the missing HTML attachment when rendering a failed capture fails', async (test) => {
	const renderer = vi.fn().mockRejectedValue(new TypeError('renderer offline'));
	const report = terminalReport(test, {
		browser: true,
		renderer,
		artifacts: { directory, retention: 'retain-on-failure' },
	});
	await using terminal = await createEmulator(report.options);
	const assertion = new TypeError('expected Ready');
	using diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});

	const capture = terminal.capture(({ write }) => {
		write('Waiting');
		throw assertion;
	});

	await expect(report.attach(capture)).rejects.toBe(assertion);
	expect(test.task.annotations.map((note) => note.message)).toEqual(['Ghostwright terminal']);
	expect(diagnostic).not.toHaveBeenCalled();
});

describe('default artifact names across suites', () => {
	const names: string[] = [];

	describe('suite a', () => {
		it('renders', (test) => {
			names.push(terminalReport(test).options.name!);
		});
	});

	describe('suite b', () => {
		it('renders', (test) => {
			names.push(terminalReport(test).options.name!);
			expect(names).toHaveLength(2);
			expect(names[0]).not.toBe(names[1]);
			expect(names[0]).toMatch(/^renders-[0-9a-f]{8}$/);
			expect(names[1]).toMatch(/^renders-[0-9a-f]{8}$/);
		});
	});
});
