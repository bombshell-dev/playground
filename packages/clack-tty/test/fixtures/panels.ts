import { createUI, HTMLElement, type Element } from '@clack/ui';

/** Run the same panels on injected streams or in a real PTY. */
export async function panels(options: Parameters<typeof createUI>[0]): Promise<void> {
	const { input } = options;
	const controller = new AbortController();
	const ui = await createUI({
		...options,
		signal: AbortSignal.any([options.signal, controller.signal]),
	});
	const { document } = ui;
	const root = document.createElement('div');
	root.style.flexDirection = 'column';
	root.style.gap = '1px';
	function panel(label: string): { panel: Element; value: Element } {
		const box = document.createElement('div');
		box.setAttribute('label', label);
		box.setAttribute('id', `${label}-panel`);
		box.setAttribute('class', 'panel');
		const value = document.createElement('div');
		value.setAttribute('data-slot', 'value');
		value.setAttribute('id', label);
		value.setAttribute('class', 'value field');
		value.setAttribute('tabindex', '0');
		value.setAttribute('aria-label', `${label} value`);
		value.setAttribute('title', 'Status');
		value.setAttribute('name', label);
		value.setAttribute('purpose', 'status');
		value.setAttribute('data-empty', '');
		value.setAttribute('style', 'color: red');
		value.textContent = 'Ready';
		box.appendChild(value);
		root.appendChild(box);
		return { panel: box, value };
	}
	const left = panel('left');
	const right = panel('right');
	document.body!.appendChild(root);
	if (left.value instanceof HTMLElement) left.value.focus();

	// A byte-command fixture, deliberately independent of DOM keyboard/control behavior.
	const receive = (bytes: Buffer): void => {
		for (const command of bytes.toString()) {
			if (command === 'n') left.value.textContent = 'Updated';
			if (command === 'f' && right.value instanceof HTMLElement) right.value.focus();
			if (command === 'a') {
				left.value.removeAttribute('title');
				left.value.setAttribute('class', 'value changed');
			}
			if (command === 'r') {
				right.panel.remove();
				left.panel.setAttribute('data-phase', 'removed');
			}
			if (command === 'q') controller.abort();
		}
	};
	input.on('data', receive);
	try {
		await ui.main();
	} finally {
		input.off('data', receive);
	}
}
