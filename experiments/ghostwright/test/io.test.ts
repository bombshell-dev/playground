import { expect, test } from 'bun:test';
import { run } from 'effection';
import {
	createTerminal,
	streams,
	failedCapture,
	textContains,
	textLocator,
	type IOEvent,
} from '../src/index.ts';
import { withTerminal } from '../src/effection/index.ts';
import { renderRecordingHtml } from '../src/viewer.ts';

function bytes(event: IOEvent): string | undefined {
	return 'base64' in event && event.base64 !== undefined
		? Buffer.from(event.base64, 'base64').toString()
		: undefined;
}

test('a capture shows what happened without exposing printable input by default', async () => {
	await using t = await createTerminal({ transport: streams() });
	await t.keyboard.type('before');
	t.appIO.output.write('Ready');
	const clip = await t.capture(async ({ keyboard }) => {
		await keyboard.press('Shift+Tab');
		await keyboard.press('x');
		await keyboard.type('secret');
		await keyboard.paste('another secret');
		await keyboard.focus('in');
		t.appIO.output.write('\rSaved');
	});
	expect(clip.io.map((e) => e.kind)).toEqual([
		'press',
		'press',
		'type',
		'paste',
		'focus',
		'output',
	]);
	expect(clip.io[0]).toMatchObject({ direction: 'to-app', key: 'Tab', shift: true });
	expect(clip.io[1]).not.toHaveProperty('key');
	expect(clip.io[4]).toMatchObject({ state: 'in', bytes: 0 });
	expect(clip.io.map(bytes)).toEqual([
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		'\rSaved',
	]);
	expect(JSON.stringify(clip.io)).not.toContain('secret');
	expect(clip.recording.events).toHaveLength(2);
	expect(Object.isFrozen(clip.io)).toBe(true);
});

test('byte capture follows dispatch order and honors per-action redaction', async () => {
	await using t = await createTerminal({ transport: streams() });
	t.appIO.output.write('\x1b[?2004h');
	const clip = await t.capture({ input: 'bytes' }, async ({ keyboard }) => {
		await keyboard.paste('ok');
		await keyboard.type('private', { trace: 'redact' });
		await keyboard.paste('private', { trace: 'redact' });
		return keyboard.press('Enter');
	});
	expect(clip.io.map(bytes)).toEqual(['\x1b[200~ok\x1b[201~', undefined, undefined, '\r']);
	expect(clip.io[1]).toMatchObject({ kind: 'type', redacted: true });
	expect(clip.io[2]).toMatchObject({ kind: 'paste', redacted: true });
	expect(clip.io[3]).toMatchObject({ actionSequence: clip.value.actionSequence });
	expect(clip.recording.frames).toHaveLength(1);
	expect(JSON.stringify(clip.recording)).not.toContain(
		Buffer.from('\x1b[200~ok\x1b[201~').toString('base64'),
	);
	expect(await renderRecordingHtml(clip.recording)).not.toContain('private');
});

test('mouse reports, zero-byte hover, and resize stay ordered with application output', async () => {
	await using t = await createTerminal({ transport: streams() });
	t.appIO.output.on('resize', () => t.appIO.output.write('resized'));
	const clip = await t.capture({ input: 'bytes' }, async ({ mouse, resize }) => {
		await mouse.hover({ column: 1, row: 1 });
		t.appIO.output.write('\x1b[?1002h\x1b[?1006h');
		await mouse.drag({ column: 0, row: 0 }, { column: 2, row: 1 });
		await mouse.wheel({ column: 2, row: 1 }, { deltaRows: 1 });
		await resize({ columns: 40, rows: 12 });
	});
	expect(clip.io.map((e) => e.kind)).toEqual([
		'move',
		'output',
		'down',
		'move',
		'up',
		'wheel',
		'resize',
		'output',
	]);
	expect(clip.io[0]).toMatchObject({ column: 1, row: 1, bytes: 0 });
	expect(clip.io[5]).toMatchObject({ deltaRows: 1 });
	expect(clip.io[6]).toMatchObject({ viewport: { columns: 40, rows: 12 } });
	expect(
		clip.io
			.filter((e) => e.direction === 'to-app')
			.map(bytes)
			.join(''),
	).toBe(t.appIO.input.read().toString());
	expect(clip.io.every((e, i) => e.timestamp >= (clip.io[i - 1]?.timestamp ?? 0))).toBe(true);
});

test('automatic terminal replies are distinct from user actions', async () => {
	await using t = await createTerminal({ transport: streams() });
	const clip = await t.capture({ input: 'bytes' }, async ({ keyboard }) => {
		t.appIO.output.write('Ready\x1b[6n');
		await keyboard.press('Enter');
	});
	expect(clip.io.map((e) => e.kind)).toEqual(['output', 'reply', 'press']);
	expect(clip.io.map(bytes)).toEqual(['Ready\x1b[6n', '\x1b[1;6R', '\r']);
	expect(clip.io[0]?.direction).toBe('from-app');
});

test('nested scopes have independent input policies and stop at the matching output', async () => {
	await using t = await createTerminal({ transport: streams() });
	const until = textLocator('Done').satisfies(textContains('Done'));
	const outer = await t.capture(async ({ capture }) => {
		return capture({ until, input: 'bytes' }, async ({ keyboard }) => {
			await keyboard.type('inside');
			t.appIO.output.write('Done');
			await keyboard.type('after');
			t.appIO.output.write('!');
		});
	});
	expect(outer.value.io.map(bytes)).toEqual(['inside', 'Done']);
	expect(outer.io.map(bytes)).toEqual([undefined, 'Done', undefined, '!']);
});

test('Effection captures real PTY input and output', async () => {
	await run(function* () {
		yield* withTerminal(
			{
				command: process.execPath,
				args: [
					'-e',
					"process.stdin.setRawMode(true);process.stdin.on('data',()=>process.stdout.write('Saved'));process.stdout.write('Ready')",
				],
				trace: 'off',
			},
			function* (t) {
				yield* t.screen.findByText('Ready');
				const clip = yield* t.capture({ input: 'bytes' }, function* ({ keyboard, screen }) {
					yield* keyboard.press('Enter');
					yield* screen.findByText('Saved');
				});
				expect(clip.io[0]).toMatchObject({ kind: 'press', key: 'Enter' });
				expect(
					clip.io
						.filter((e) => e.direction === 'from-app')
						.map(bytes)
						.join(''),
				).toBe('Saved');
				expect(bytes(clip.io[0]!)).toBe('\r');
			},
		);
	});
});

test('failed captures retain input evidence in memory', async () => {
	await using t = await createTerminal({ transport: streams() });
	const failure = await t
		.capture(
			{ input: 'bytes', timeoutMs: 50, until: textLocator('Done').satisfies(textContains('Done')) },
			async ({ keyboard }) => {
				await keyboard.type('waiting');
			},
		)
		.catch((error: unknown) => error);
	expect(failure).toMatchObject({ code: 'GW_CAPTURE_TIMEOUT' });
	expect(failedCapture(failure)?.io.map(bytes)).toEqual(['waiting']);
});

test('a Kitty image drop preserves the OSC 72 negotiation and binary payload in order', async () => {
	await using t = await createTerminal({ transport: streams() });
	const { input, output } = t.appIO;
	const png =
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
	const osc = (message: string): string => '\x1b]72;' + message + '\x1b\\';
	const offer = osc('t=m:x=2:y=1:X=20:Y=20:o=1;image/png');
	const accept = osc('t=m:o=1;image/png');
	const drop = osc('t=M:x=2:y=1:X=20:Y=20:o=1;image/png');
	const request = osc('t=r:x=1');
	const data = osc('t=r:x=1:m=1;' + png);
	const end = osc('t=r:x=1:m=0;');
	const done = osc('t=r:o=1');

	// Drive both ends of the protocol through the streams. No desktop is involved.
	const clip = await t.capture({ input: 'bytes' }, async ({ keyboard }) => {
		output.write(osc('t=a;image/png'));
		await keyboard.write(Buffer.from(offer));
		expect(input.read().toString()).toBe(offer);
		output.write(accept);
		await keyboard.write(Buffer.from(drop));
		expect(input.read().toString()).toBe(drop);
		output.write(request);
		await keyboard.write(Buffer.from(data));
		await keyboard.write(Buffer.from(end));
		expect(input.read().toString()).toBe(data + end);
		output.write(done);
	});
	expect(clip.io.map(bytes)).toEqual([
		osc('t=a;image/png'),
		offer,
		accept,
		drop,
		request,
		data,
		end,
		done,
	]);
	expect(clip.io.map((e) => e.direction)).toEqual([
		'from-app',
		'to-app',
		'from-app',
		'to-app',
		'from-app',
		'to-app',
		'to-app',
		'from-app',
	]);
	expect(clip.recording.events).toHaveLength(4);
	expect(JSON.stringify(clip.recording)).not.toContain(Buffer.from(data).toString('base64'));
});

test('binary writes preserve dispatch boundaries and one action sequence', async () => {
	await using t = await createTerminal({ transport: streams() });
	const payload = Uint8Array.from({ length: 65_539 }, (_, i) => i % 256);
	const received: Buffer[] = [];
	t.appIO.input.on('data', (part: Buffer) => received.push(part));
	const clip = await t.capture({ input: 'bytes' }, ({ keyboard }) => keyboard.write(payload));
	expect(clip.io).toHaveLength(2);
	expect(clip.io[0]).toMatchObject({
		kind: 'write',
		offset: 0,
		bytes: 65_536,
		actionSequence: clip.value.actionSequence,
	});
	expect(clip.io[1]).toMatchObject({
		kind: 'write',
		offset: 65_536,
		bytes: 3,
		actionSequence: clip.value.actionSequence,
	});
	const captured = clip.io.flatMap((event) =>
		'base64' in event && event.base64 ? [Buffer.from(event.base64, 'base64')] : [],
	);
	expect(Buffer.concat(captured)).toEqual(Buffer.from(payload));
	expect(Buffer.concat(received)).toEqual(Buffer.from(payload));
});

test('the opt-in byte limit fails explicitly and leaves the terminal usable', async () => {
	await using t = await createTerminal({ transport: streams() });
	t.appIO.input.on('data', () => {});
	await expect(
		t.capture({ input: 'bytes' }, ({ keyboard }) =>
			keyboard.write(new Uint8Array(4 * 1024 * 1024 + 1)),
		),
	).rejects.toMatchObject({ code: 'GW_CAPTURE_LIMIT' });
	const next = await t.capture(({ keyboard }) => keyboard.press('Enter'));
	expect(next.io.map((e) => e.kind)).toEqual(['press']);
});

test('timed capture keeps display frames independent of keyboard events', async () => {
	await using t = await createTerminal({ transport: streams() });
	const clip = await t.capture({ input: 'bytes' }, async ({ frame }) => {
		await frame(0, () => t.appIO.output.write('A'));
		await frame(100, ({ keyboard }) => keyboard.press('Enter'));
	});
	expect(clip.io.map(bytes)).toEqual(['A', '\r']);
	expect(clip.recording.frames).toEqual([
		{ timestamp: 0, eventCount: 1 },
		{ timestamp: 100, eventCount: 1 },
	]);
});

test('a capture cannot change a queued keystroke when the caller reuses its options', async () => {
	await using t = await createTerminal({ transport: streams() });
	const key = { key: 'Enter' };
	const clip = await t.capture(({ keyboard }) => {
		const sent = keyboard.press(key);
		key.key = 'ArrowRight';
		return sent;
	});
	expect(clip.io[0]).toMatchObject({ kind: 'press', key: 'Enter' });
	expect(t.appIO.input.read().toString()).toBe('\r');
});
