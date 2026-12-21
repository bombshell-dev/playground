import type { RegionInspection } from './inspection.ts';
import {
	terminalMatchers,
	type RunnerAssertions,
	type RunnerMatcherResult,
} from './runner-matchers.ts';

type Context = { value: unknown; isNot: boolean };
type Matcher = (context: Context, ...args: unknown[]) => RunnerMatcherResult;
type DenoExpect = {
	(value: unknown, message?: string): unknown;
	extend(matchers: Record<string, Matcher>): void;
};

type TerminalExpect<E extends DenoExpect> = ((
	value: RegionInspection | null,
	message?: string,
) => ReturnType<E> & RunnerAssertions & { not: RunnerAssertions }) &
	E;

/** Register the region matchers on the caller's copy of @std/expect. */
export function withTerminalMatchers<E extends DenoExpect>(expect: E): TerminalExpect<E> {
	const matchers: Record<string, Matcher> = {};
	for (const [name, matcher] of Object.entries(terminalMatchers)) {
		// Deno passes the received value and negation together as the first argument.
		matchers[name] = (context, ...args) =>
			Reflect.apply(matcher, context, [context.value, ...args]);
	}
	expect.extend(matchers);
	return expect as TerminalExpect<E>;
}
