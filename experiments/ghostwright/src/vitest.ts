import { expect, Snapshots, test as base } from 'vitest';
import { createTerminal, launchTerminal } from './async.ts';
import { terminalMatchers, type RunnerAssertions } from './runner-matchers.ts';
import {
	formatScreenSnapshot,
	formatTextSnapshot,
	type SnapshotAssertions,
} from './screen-snapshot.ts';
import { SessionClosedError } from './errors.ts';

expect.extend({
	...terminalMatchers,
	toMatchScreenSnapshot(actual: unknown, hint?: string) {
		return Snapshots.toMatchSnapshot.call(this, formatScreenSnapshot(actual), hint);
	},
	toMatchTextSnapshot(actual: unknown, hint?: string) {
		return Snapshots.toMatchSnapshot.call(this, formatTextSnapshot(actual), hint);
	},
});
// Vitest 4 and 5 have different defaulted generic parameters. Augment the shared surface.
declare module 'vitest' {
	interface Assertion extends RunnerAssertions, SnapshotAssertions {}
}

class TerminalFixtureCleanupError extends AggregateError {
	constructor(errors: unknown[]) {
		super(errors, 'Terminal fixture cleanup failed');
		this.name = 'TerminalFixtureCleanupError';
	}
}

/** Own pending acquisitions as well as terminals already returned to the test. */
async function ownTerminals<A extends unknown[], T extends AsyncDisposable>(
	acquire: (...args: A) => Promise<T>,
	{
		use,
		beforeClose,
	}: {
		use: (factory: (...args: A) => Promise<T>) => Promise<void>;
		beforeClose?: (terminal: T) => Promise<void>;
	},
): Promise<void> {
	const acquisitions: Promise<T>[] = [];
	let closed = false;
	await using ownership = {
		async [Symbol.asyncDispose](): Promise<void> {
			closed = true;
			const failures: unknown[] = [];
			const results = await Promise.allSettled(acquisitions);
			for (const result of results.toReversed()) {
				if (result.status === 'rejected') continue;
				try {
					await beforeClose?.(result.value);
				} catch (error) {
					failures.push(error);
				}
				try {
					await result.value[Symbol.asyncDispose]();
				} catch (error) {
					failures.push(error);
				}
			}
			if (failures.length) throw new TerminalFixtureCleanupError(failures);
		},
	};
	void ownership;
	await use((...args) => {
		if (closed) return Promise.reject(new SessionClosedError('Vitest terminal fixture has ended'));
		const acquiring = acquire(...args);
		acquisitions.push(acquiring);
		return acquiring;
	});
}

export const test = base.extend<{
	launchTerminal: typeof launchTerminal;
	createTerminal: typeof createTerminal;
}>({
	launchTerminal: async ({ task }, use) =>
		ownTerminals(launchTerminal, {
			use,
			beforeClose: async (terminal) => {
				if (task.result?.state !== 'fail') return;
				const failure = task.result.errors?.[0];
				const error = new Error(failure?.message ?? 'Vitest test failed');
				if (failure?.stack) error.stack = failure.stack;
				await terminal.recordFailure(error);
				if (failure) failure.message = error.message;
			},
		}),
	// Vitest discovers fixture dependencies from the destructuring pattern.
	// oxlint-disable-next-line no-empty-pattern -- This fixture has no dependencies.
	createTerminal: async ({}, use) => ownTerminals(createTerminal, { use }),
});
