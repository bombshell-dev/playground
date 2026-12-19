import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// Match the truecolor profile Ghostwright gives the CLI in a PTY.
		env: { COLORTERM: 'truecolor' },
		testTimeout: 60_000,
		hookTimeout: 30_000,
		teardownTimeout: 30_000,
		pool: 'forks',
		maxWorkers: 1,
	},
});
