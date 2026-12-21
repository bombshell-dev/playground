import { expect, test } from 'bun:test';
import { run } from 'effection';
import { withTerminal } from 'ghostwright/effection';

const prompt = {
	command: '/bin/sh',
	args: [
		'-c',
		`stty -echo || exit 1
		while printf 'Token? ' && IFS= read -r token; do
			printf '\\nReceived %s characters\\n' "\${#token}"
		done`,
	],
	trace: 'off' as const,
};

test('keep a paste private while inspecting the Enter key', async () => {
	await run(function* () {
		yield* withTerminal(prompt, function* (terminal) {
			yield* terminal.screen.findByText('Token?');

			const clip = yield* terminal.capture({ input: 'bytes' }, function* ({ keyboard, screen }) {
				yield* keyboard.paste('demo-token', { trace: 'redact' });
				yield* keyboard.press('Enter');
				yield* screen.findByText('Received 10 characters');
			});

			const [paste, enter] = clip.io;
			expect(paste).toMatchObject({ kind: 'paste', redacted: true });
			expect(paste).not.toHaveProperty('base64');
			expect(enter).toMatchObject({
				kind: 'press',
				key: 'Enter',
				base64: Buffer.from('\r').toString('base64'),
			});
		});
	});
});
