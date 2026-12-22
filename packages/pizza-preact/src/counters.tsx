import { render, type VNode } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import { createUI, HTMLElement, type HTMLDocument } from '@clack/ui';
import type { TerminalIO } from '@ghostwright/pizza/terminal';

function Counter({
	id,
	input,
	document,
}: {
	id: string;
	input: TerminalIO['input'];
	document: HTMLDocument;
}): VNode {
	const [count, setCount] = useState(0);
	useLayoutEffect(() => {
		const receive = (bytes: Buffer): void => {
			if (document.activeElement?.id === id && bytes.toString() === '\r')
				setCount((value) => value + 1);
		};
		input.on('data', receive);
		return () => {
			input.off('data', receive);
		};
	}, [id, input, document]);
	return <button id={id} type="button">{`Count: ${count}`}</button>;
}

/** Run the counters with Tab to move focus and Enter to increment. */
export async function counters({ count, ...io }: TerminalIO & { count: 1 | 2 }): Promise<void> {
	const { input, output } = io;
	const ui = await createUI({ ...io, width: output.columns, height: output.rows });
	const { document } = ui;
	const body = document.body!;
	body.style.flexDirection = 'column';
	const focus = (id: string): void => {
		const button = document.getElementById(id);
		if (button instanceof HTMLElement) button.focus();
		for (const item of document.querySelectorAll('button')) {
			item.style.color = item === button ? '#00cdcd' : '#a0a0a0';
		}
	};
	const tab = (bytes: Buffer): void => {
		if (bytes.toString() === '\t')
			focus(document.activeElement?.id === 'first' && count === 2 ? 'second' : 'first');
	};
	const wasRaw = input.isRaw ?? false;
	input.setRawMode?.(true);
	input.on('data', tab);
	try {
		render(
			<>
				<Counter id="first" input={input} document={document} />
				{count === 2 && <Counter id="second" input={input} document={document} />}
			</>,
			body,
		);
		focus('first');
		await ui.main();
	} finally {
		input.off('data', tab);
		input.setRawMode?.(wasRaw);
		render(null, body);
	}
}
