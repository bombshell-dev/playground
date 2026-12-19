import {
	delivery,
	payment,
	formStyle,
	type Form,
	runPizza,
	type TerminalIO,
	type PizzaView,
} from './terminal.ts';
import type { Element } from '@clack/ui';

export async function pizza(io: TerminalIO): Promise<void> {
	await runPizza(io, mountPizza);
}

/** Build the two forms directly in a Clack document. */
const mountPizza: PizzaView = (document) => {
	function createForm(model: Form): Element {
		const form = document.createElement('form');
		form.id = model.id;
		form.setAttribute('aria-label', model.title);
		Object.assign(form.style, formStyle);
		const title = document.createElement('span');
		title.style.color = '#00cdcd';
		title.textContent = model.title;
		form.appendChild(title);
		for (const id of model.fields) {
			const row = document.createElement('div');
			const label = document.createElement('label');
			label.setAttribute('for', id);
			label.textContent = (id + ':').padEnd(13);
			const input = document.createElement('input');
			input.id = id;
			input.setAttribute('name', id);
			row.append(label, input);
			form.appendChild(row);
		}
		const button = document.createElement('button');
		button.id = model.button;
		button.setAttribute('type', 'submit');
		button.textContent = '[ ' + model.action + ' ]';
		form.appendChild(button);
		return form;
	}
	const body = document.body!;
	body.style.flexDirection = 'column';
	const order = createForm(delivery);
	body.appendChild(order);
	let dialog: Element | undefined;
	return {
		showCard(open) {
			if (open) {
				dialog = document.createElement('dialog');
				dialog.id = 'card';
				dialog.setAttribute('aria-modal', 'true');
				dialog.appendChild(createForm(payment));
				body.appendChild(dialog);
			} else {
				dialog?.remove();
				dialog = undefined;
			}
		},
		unmount() {
			dialog?.remove();
			order.remove();
		},
	};
};
