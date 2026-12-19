import { expect } from '@jest/globals';
import { toMatchSnapshot, type Context } from 'jest-snapshot';
import {
	formatScreenSnapshot,
	formatTextSnapshot,
	type SnapshotAssertions,
} from './screen-snapshot.ts';
import { terminalMatchers, type RunnerAssertions } from './runner-matchers.ts';
import type { builtInMatchers } from './matchers.ts';

// Jest treats an explicit undefined hint as the property matcher overload.
expect.extend({
	...terminalMatchers,
	toMatchScreenSnapshot(actual: unknown, hint = '') {
		return toMatchSnapshot.call(this as Context, formatScreenSnapshot(actual), hint);
	},
	toMatchTextSnapshot(actual: unknown, hint = '') {
		return toMatchSnapshot.call(this as Context, formatTextSnapshot(actual), hint);
	},
});
declare module 'expect' {
	interface Matchers<R extends void | Promise<void>, T = unknown>
		extends RunnerAssertions<typeof builtInMatchers, R>, SnapshotAssertions<R> {}
}
