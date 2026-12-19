import { render, type VNode } from 'preact';
import {
	delivery,
	payment,
	formStyle,
	type Form,
	runPizza,
	type TerminalIO,
	type PizzaView,
} from '@ghostwright/pizza/terminal';

function PizzaForm({ model }: { model: Form }): VNode {
	return (
		<form id={model.id} aria-label={model.title} style={formStyle}>
			<span style={{ color: '#00cdcd' }}>{model.title}</span>
			{model.fields.map((id) => (
				<div key={id}>
					<label for={id}>{(id + ':').padEnd(13)}</label>
					<input id={id} name={id} />
				</div>
			))}
			<button id={model.button} type="submit">
				{'[ ' + model.action + ' ]'}
			</button>
		</form>
	);
}

function PizzaDelivery({ cardOpen }: { cardOpen: boolean }): VNode {
	return (
		<>
			<PizzaForm model={delivery} />
			{cardOpen && (
				<dialog id="card" aria-modal="true">
					<PizzaForm model={payment} />
				</dialog>
			)}
		</>
	);
}

export async function pizza(io: TerminalIO): Promise<void> {
	await runPizza(io, mountPizza);
}

/** Preact creates elements through the Clack container's ownerDocument. */
const mountPizza: PizzaView = (document) => {
	const body = document.body!;
	body.style.flexDirection = 'column';
	const showCard = (open: boolean): void => render(<PizzaDelivery cardOpen={open} />, body);
	showCard(false);
	return { showCard, unmount: () => render(null, body) };
};
