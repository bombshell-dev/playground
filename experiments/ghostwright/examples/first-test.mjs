import { createInterface } from 'node:readline/promises';
import { test } from 'node:test';
import { createTerminal, streams } from 'ghostwright';

async function greet({ input, output }) {
	const prompt = createInterface({ input, output });
	try {
		const name = await prompt.question('Your name? ');
		output.write(`Hello, ${name}!`);
	} finally {
		prompt.close();
	}
}

test('greet the person at the keyboard', async () => {
	const transport = process.platform === 'win32' ? streams() : undefined;
	await using terminal = await createTerminal({ transport });
	const { appIO, screen, keyboard } = terminal;
	terminal.run(() => greet(appIO));

	await screen.findByText('Your name?');
	await keyboard.type('Ada');
	await keyboard.press('Enter');
	await screen.findByText('Hello, Ada!');
});
