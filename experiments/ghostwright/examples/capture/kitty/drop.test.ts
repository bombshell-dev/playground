import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTerminal, type IOEvent } from 'ghostwright';
import { dropPng } from './drop.ts';

test('a dropped PNG arrives intact and can be recovered from the input log', async () => {
	const image = await readFile(new URL('./lagoon.png', import.meta.url));
	const digest = createHash('sha256').update(image).digest('hex');
	await using terminal = await launchTerminal({
		command: process.execPath,
		args: [fileURLToPath(new URL('./receiver.ts', import.meta.url))],
		trace: 'off',
	});
	await terminal.screen.findByText('Drop a PNG');

	const clip = await terminal.capture({ input: 'bytes' }, async (target) => {
		await dropPng(target, image);
		await target.screen.findByText(`Received ${image.length} bytes`);
	});

	expect(terminal.screen.getByText(digest).text()).toBe(digest);
	expect(capturedPng(clip.io)).toEqual(image);

	await Bun.write('.ghostwright/examples/drop.io.json', JSON.stringify(clip.io, null, 2));
});

/** Reassemble the image from the captured writes alone. */
function capturedPng(events: readonly IOEvent[]): Buffer {
	const writes = events.flatMap((event) =>
		event.kind === 'write' && event.base64 ? [Buffer.from(event.base64, 'base64')] : [],
	);
	const wire = Buffer.concat(writes).toString('ascii');
	const prefix = '\x1b]72;t=r:x=1:m=1;';
	const chunks = wire.split('\x1b\\').filter((message) => message.startsWith(prefix));
	return Buffer.from(chunks.map((message) => message.slice(prefix.length)).join(''), 'base64');
}
