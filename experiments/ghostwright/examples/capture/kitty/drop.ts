import { strict as assert } from 'node:assert';
import type { ActionReceipt, AsyncExecution } from 'ghostwright';

function osc(message: string): string {
	return `\x1b]72;${message}\x1b\\`;
}

/** Play the terminal side of a single-format Kitty drop into a waiting application. */
export async function dropPng(
	{ keyboard, screen, waitFor }: AsyncExecution,
	image: Buffer,
): Promise<void> {
	const send = (message: string): Promise<ActionReceipt> =>
		keyboard.write(Buffer.from(osc(message)));
	const receive = (message: string): Promise<void> =>
		waitFor(() => {
			assert.ok(Buffer.from(screen.rawOutput()).includes(osc(message)), `Waiting for ${message}`);
		});

	await receive('t=a;image/png');
	await send('t=m:x=2:y=1:X=20:Y=20:o=1;image/png');
	await receive('t=m:o=1;image/png');
	await send('t=M:x=2:y=1:X=20:Y=20:o=1;image/png');
	await receive('t=r:x=1');

	// Kitty limits the encoded payload of each message to 4,096 bytes.
	const data = image.toString('base64');
	for (let offset = 0; offset < data.length; offset += 4096) {
		await send('t=r:x=1:m=1;' + data.slice(offset, offset + 4096));
	}
	await send('t=r:x=1:m=0;');
	await receive('t=r:o=1');
}
