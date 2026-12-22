import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchTerminal } from '../../src/index.ts';
import { usePtyHostForTesting } from '../../src/profile.ts';

const extension = process.platform === 'win32' ? '.exe' : '';
usePtyHostForTesting(
	fileURLToPath(new URL(`./target/debug/ghostwright-conpty-probe${extension}`, import.meta.url)),
);

async function launch(t, source) {
	const terminal = await launchTerminal({
		command: process.execPath,
		args: ['-e', source],
		env: { PROBE_LABEL: 'child' },
		viewport: { columns: 60, rows: 12, cellWidth: 9, cellHeight: 19 },
		trace: 'off',
	});
	t.after(() => terminal.close());
	return terminal;
}

test('launch, raw keyboard input, resize, exit and final output', async (t) => {
	const terminal = await launch(
		t,
		String.raw`
		const { stdin, stdout } = process;
		if (!stdin.isTTY || !stdout.isTTY || !process.stderr.isTTY) process.exit(2);
		stdin.setRawMode(true);
		let keys = '';
		stdin.on('data', bytes => {
			keys += bytes;
			if (keys.includes('go')) {
				const size = new (require('node:tty').WriteStream)(1).getWindowSize();
				stdout.write('received ' + size.join('x') + '\r\n', () => process.exit(7));
			}
		});
		console.log(process.env.PROBE_LABEL, stdout.columns + 'x' + stdout.rows);
	`,
	);
	await terminal.screen.findByText('child 60x12');
	await terminal.resize({ columns: 72, rows: 14 });
	await terminal.keyboard.type('go');
	const result = await terminal.process.waitForExit();
	assert.equal(result.exitCode, 7);
	assert.ok(result.ptyEof);
	assert.ok(terminal.screen.getByText('received 72x14'));
});

test('closing the terminal stops a waiting application', async (t) => {
	const terminal = await launch(t, "process.stdin.resume(); console.log('waiting')");
	await terminal.screen.findByText('waiting');
	const { pid } = terminal.process.status();
	assert.ok(pid > 1);
	await terminal.close();
	assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('launch errors reach the caller', async () => {
	await assert.rejects(
		launchTerminal({ command: 'ghostwright-does-not-exist-3497', trace: 'off' }),
		{
			code: 'GW_LAUNCH',
		},
	);
});

test('measure Kitty graphics and pixel size queries through the OS terminal', async (t) => {
	const terminal = await launch(
		t,
		String.raw`
		process.stdin.setRawMode(true);
		let input = '';
		process.stdin.on('data', bytes => {
			input += bytes;
			if (input.includes('!')) {
				console.log('reply=' + Buffer.from(input.split('!')[0]).toString('hex'));
				process.exitCode = 0;
				process.stdin.pause();
			}
		});
		process.stdout.write('\x1b_Ga=T,f=24,s=1,v=1,i=42,c=1,r=1,q=2;/wAA\x1b\\');
		process.stdout.write('\x1b[16t\x1b[14t');
		console.log('probe sent');
	`,
	);
	await terminal.screen.findByText('probe sent');
	await terminal.keyboard.type('!');
	const result = await terminal.process.waitForExit();
	assert.equal(result.exitCode, 0);
	const raw = Buffer.from(terminal.screen.rawOutput()).toString();
	const image = await checkImage(terminal);
	const report = {
		kittyBytes: raw.includes('\x1b_G'),
		kittyImage: Boolean(image),
		cellQuery: raw.includes('\x1b[16t'),
		areaQuery: raw.includes('\x1b[14t'),
		visible: terminal.screen.getText().trim(),
	};
	t.diagnostic(JSON.stringify(report));
	assert.ok(report.cellQuery && report.areaQuery);
	assert.ok(
		report.visible.includes('reply=' + Buffer.from('\x1b[6;19;9t\x1b[4;228;540t').toString('hex')),
	);
});

test('send Kitty APC directly through the console without Node', async (t) => {
	const terminal = await launchTerminal({
		command: fileURLToPath(new URL(`./target/debug/kitty${extension}`, import.meta.url)),
		trace: 'off',
	});
	t.after(() => terminal.close());
	const result = await terminal.process.waitForExit();
	assert.equal(result.exitCode, 0);
	assert.ok(result.ptyEof);
	assert.ok(terminal.screen.getByText('before'));
	assert.ok(terminal.screen.getByText('after'));
	const raw = Buffer.from(terminal.screen.rawOutput()).toString();
	const image = await checkImage(terminal);
	t.diagnostic(
		JSON.stringify({ directConsole: true, kittyImage: Boolean(image), raw: raw.slice(-512) }),
	);
});

async function checkImage(terminal) {
	const image = await terminal.graphics.inspectImage(42);
	// The system ConPTY build varies by Windows release. Record that result,
	// and require byte-for-byte image fidelity on the two known transports.
	if (!image && process.platform === 'win32' && !process.env.GW_PROBE_PINNED) return;
	assert.ok(image, 'The Kitty image did not reach Ghostty');
	assert.equal(image.width, 1);
	assert.equal(image.height, 1);
	assert.equal(image.format, 'rgb');
	assert.deepEqual(await terminal.graphics.copyImageData(42), Uint8Array.of(255, 0, 0));
	return image;
}
