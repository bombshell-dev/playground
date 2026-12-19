import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { expect } from 'expect';
import * as api from 'ghostwright';
import { createTerminal, textContains } from 'ghostwright';
import { InvalidKeyError } from 'ghostwright/errors';
import { composeOperation, createKeyboardOperations } from 'ghostwright/effection';
import { formatScreenSnapshot, formatTextSnapshot, terminalMatchers } from 'ghostwright/matchers';

// Specialized exports share the same runtime classes as the package root.
assert.throws(() => api.parseKey('Entr'), InvalidKeyError);
assert.ok(InvalidKeyError.prototype instanceof api.GhostwrightError);
assert.equal(typeof composeOperation, 'function');
assert.equal(typeof createKeyboardOperations, 'function');
for (const name of [
	'Observations',
	'immutable',
	'validateBounds',
	'intersect',
	'composeOperation',
	'createKeyboardOperations',
	'InvalidKeyError',
])
	assert.equal(name in api, false, `Unexpected root export ${name}`);

// Consumers can register the matchers without loading a test runner.
expect.extend(terminalMatchers);
const terminal = await createTerminal();
try {
	terminal.appIO.output.write('Ready');
	assert.equal(formatTextSnapshot(terminal.screen), 'Ready');
	assert.match(formatScreenSnapshot(terminal.screen.current()), /0 │ Ready/);
	expect(terminal.screen.getByText('Ready')).toMatchRegion(textContains('Ready'));
} finally {
	await terminal.close();
}

const cwd = fileURLToPath(new URL('..', import.meta.url));
const runners = [
	['Vitest', ['run', 'test:vitest']],
	['Jest', ['run', 'test:jest']],
];
for (const [name, args] of runners) {
	for (const negative of [false, true]) {
		const directory = await mkdtemp(`${tmpdir()}/ghostwright-runner-`);
		const result = spawnSync('pnpm', args, {
			cwd,
			encoding: 'utf8',
			timeout: 30_000,
			env: {
				...process.env,
				NODE_OPTIONS: '--experimental-vm-modules',
				GHOSTWRIGHT_NEGATIVE: negative ? '1' : '',
				GHOSTWRIGHT_TRACES: directory,
				GHOSTWRIGHT_CLEANUP_REPORT: `${directory}.cleanup.json`,
			},
		});
		const output = stripVTControlCharacters(result.stdout + result.stderr);
		assert.equal(result.status, negative ? 1 : 0, `${name}: ${output}`);
		if (name === 'Vitest') {
			const cleanup = JSON.parse(await readFile(`${directory}.cleanup.json`, 'utf8'));
			assert.equal(cleanup.closed, negative ? 3 : 1, output);
			await rm(`${directory}.cleanup.json`);
		}
		const artifacts = await readdir(directory);
		assert.equal(artifacts.length, negative ? 1 : 0, `${name}: artifacts ${artifacts}; ${output}`);
		if (negative) {
			// The label stayed the same. Only the cell's foreground should have changed.
			assert.match(output, /status 1/);
			assert.match(output, /bold fg=palette:2/);
			assert.match(output, /bold fg=palette:1/);
			assert.match(output, /1 snapshot failed|Snapshots\s+1 failed/i);
			assert.match(output, /Expected text containing/);
			assert.match(output, /actual terminal text/);
			const failure = await readFile(`${directory}/${artifacts[0]}/failure.txt`, 'utf8');
			assert.match(failure, /expected terminal text/);
		}
		await rm(directory, { recursive: true, force: true });
	}
	console.info(`${name} integration: positive assertions and failure artifacts passed`);
}
