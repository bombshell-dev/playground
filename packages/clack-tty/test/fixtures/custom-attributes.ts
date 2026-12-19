import { stdin, stdout } from 'node:process';
import { createUI } from '@clack/ui';
import { semantic } from '@ghostwright/clack-tty/render';

const controller = new AbortController();
const ui = await createUI({
	input: stdin,
	output: stdout,
	signal: controller.signal,
	extensions: [semantic()],
});
const contact = ui.document.createElement('div');
contact.setAttribute('data-__proto__', 'contact');
contact.setAttribute('data-constructor', 'field');
contact.setAttribute('data-toString', 'label');
contact.appendChild(ui.document.createTextNode('Contact details'));
ui.document.body!.appendChild(contact);

// Keep the static frame on screen until the test sends Enter.
const quit = (): void => controller.abort();
stdin.once('data', quit);
stdin.once('end', quit);
try {
	await ui.main();
} finally {
	stdin.off('data', quit);
	stdin.off('end', quit);
	stdin.pause();
}
