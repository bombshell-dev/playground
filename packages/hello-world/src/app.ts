import { emitKeypressEvents, type Key } from 'node:readline';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import {
	createUI,
	type Element,
	type HTMLDocument,
	type HTMLInputElement,
	type UIExtension,
} from '@clack/ui';

interface Greeting {
	root: Element;
	greeting: Element;
	say: HTMLInputElement;
	to: HTMLInputElement;
}

function createApp(document: HTMLDocument): Greeting {
	const root = document.createElement('div');
	root.id = 'hello';
	root.style.flexDirection = 'column';

	const greeting = document.createElement('div');
	root.appendChild(greeting);
	return { root, greeting, say: field('say'), to: field('to') };

	function field(id: string): HTMLInputElement {
		const input = document.createElement('input') as HTMLInputElement;
		input.id = id;
		root.appendChild(input);
		return input;
	}
}

interface HelloWorldOptions {
	input: Readable & { isRaw?: boolean; setRawMode?(enabled: boolean): unknown };
	output: Writable & { columns?: number; rows?: number };
	signal?: AbortSignal;
	extensions?: readonly UIExtension[];
}

export async function helloWorld({
	input,
	output,
	signal,
	extensions,
}: HelloWorldOptions): Promise<void> {
	const controller = new AbortController();
	const quit = (): void => controller.abort();
	const ui = await createUI({
		input,
		output,
		extensions,
		signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
		width: output.columns,
		height: output.rows,
	});

	const { document } = ui;
	const { root, greeting, say, to } = createApp(document);
	document.body!.appendChild(root);
	say.focus();
	render();

	// Keep readline's decoder local to this run, even when the caller reuses input.
	const keys = new PassThrough();
	const wasRaw = input.isRaw;
	try {
		input.setRawMode?.(true);
		emitKeypressEvents(keys);
		keys.on('keypress', onKey);
		keys.once('end', quit);
		input.pipe(keys);
		await ui.main();
	} finally {
		quit();
		input.unpipe(keys);
		keys.destroy();
		input.setRawMode?.(wasRaw ?? false);
	}

	function onKey(text: string | undefined, key: Key): void {
		if (key.name === 'return' || (key.ctrl && key.name === 'c')) return quit();

		const active = document.activeElement === say ? say : to;
		if (key.name === 'tab') (active === say ? to : say).focus();
		else if (key.name === 'backspace')
			active.value = Array.from(active.value).slice(0, -1).join('');
		else if (text && !key.ctrl && !key.meta && text >= ' ') active.value += text;
		render();
	}

	function render(): void {
		greeting.textContent = `${say.value || 'Hello'}, ${to.value || 'World'}!`;
		for (const field of [say, to]) {
			const marker = document.activeElement === field ? '>' : ' ';
			field.textContent = `${marker} ${field.id}: ${field.value}`;
		}
	}
}
