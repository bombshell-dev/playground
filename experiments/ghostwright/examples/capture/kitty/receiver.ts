import { createHash } from 'node:crypto';

// A small OSC 72 client that accepts one PNG copy.
function send(message: string): void {
	process.stdout.write(`\x1b]72;${message}\x1b\\`);
}

process.stdin.setRawMode(true);
send('t=a;image/png');
process.stdout.write('Drop a PNG');

let pending = '';
let image = '';
for await (const chunk of process.stdin) {
	// PTY reads can split a message or contain several of them.
	pending += chunk.toString('ascii');
	const messages = pending.split('\x1b\\');
	pending = messages.pop()!;
	for (const message of messages) {
		const [prefix, header, data] = message.split(';');
		if (prefix !== '\x1b]72') continue;

		if (header.startsWith('t=m:') && data === 'image/png') send('t=m:o=1;image/png');
		if (header.startsWith('t=M:') && data === 'image/png') send('t=r:x=1');
		if (header === 't=r:x=1:m=1') image += data;
		if (header === 't=r:x=1:m=0') {
			const bytes = Buffer.from(image, 'base64');
			const digest = createHash('sha256').update(bytes).digest('hex');
			send('t=r:o=1');
			process.stdout.write(`\r\n${digest}\r\nReceived ${bytes.length} bytes`);
		}
	}
}
