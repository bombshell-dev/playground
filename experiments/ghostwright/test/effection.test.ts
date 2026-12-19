import { expect, test } from 'bun:test';
import { run } from 'effection';
import { withTerminal } from '../src/effection/index.ts';
test('destructured Effection actions keep the same scope as screen queries', async () => {
	await run(function* () {
		yield* withTerminal(
			{
				command: '/bin/sh',
				args: ['-c', 'printf READY; read value; printf "got %s" "$value"'],
				trace: 'off',
			},
			function* ({ screen, resize, execute, process: child }) {
				yield* screen.findByText('READY');
				yield* resize({ columns: 50, rows: 10 });
				yield* execute(function* ({ keyboard }) {
					yield* keyboard.type('generator');
					yield* keyboard.press('Enter');
				});
				const match = yield* screen.findByText('got generator');
				expect(match.screen.viewport.columns).toBe(50);
				expect((yield* child.waitForExit()).exitCode).toBe(0);
			},
		);
	});
});

test('Effection queries and waitFor use the same frozen evidence contracts', async () => {
	const result = await run(function* () {
		return yield* withTerminal(
			{ command: '/bin/sh', args: ['-c', 'printf generator'], trace: 'off' },
			function* (terminal) {
				const found = yield* terminal.screen.findByText('generator');
				const value = yield* terminal.waitFor(() => false);
				expect(value).toBe(false);
				expect(terminal.screen.queryByText('missing')).toBeNull();
				return found.text();
			},
		);
	});
	expect(result).toBe('generator');
});

test('Effection cancellation closes the PTY scope and application process', async () => {
	let pid = 0,
		started!: () => void;
	const ready = new Promise<void>((resolve) => (started = resolve)),
		task = run(function* () {
			return yield* withTerminal(
				{ command: '/bin/sh', args: ['-c', 'while :; do sleep 1; done'], trace: 'off' },
				function* (terminal) {
					pid = terminal.process.status().pid!;
					started();
					yield* terminal.screen.findByText('never', { timeoutMs: 60_000 });
				},
			);
		});
	await ready;
	await task.halt();
	expect(() => process.kill(pid, 0)).toThrow();
});
