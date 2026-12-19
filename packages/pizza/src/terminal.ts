import { stdin, stdout } from 'node:process';
import { emitKeypressEvents, type Key } from 'node:readline';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import {
	createUI,
	HTMLElement,
	HTMLInputElement,
	type HTMLDocument,
	type UIExtension,
} from '@clack/ui';
import stringWidth from 'string-width';

export interface TerminalIO {
	input: Readable & { isRaw?: boolean; setRawMode?(enabled: boolean): unknown };
	output: Writable & { columns?: number; rows?: number };
	signal: AbortSignal;
	extensions?: readonly UIExtension[];
}

export type PizzaView = (document: HTMLDocument) => {
	showCard(open: boolean): void;
	unmount(): void;
};

export const delivery = {
	id: 'delivery',
	title: 'Pizza Delivery',
	fields: ['name', 'address'],
	button: 'add-card',
	action: 'Add card',
} as const;
export const payment = {
	id: 'card-payment',
	title: 'Card Details',
	fields: ['card-number', 'expiry', 'cvc'],
	button: 'submit-card',
	action: 'Submit card',
} as const;
export type Form = typeof delivery | typeof payment;
export const formStyle = {
	flexDirection: 'column',
	borderStyle: 'solid',
	borderColor: '#3178c6',
	paddingLeft: '1px',
	paddingRight: '1px',
} as const;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function edit(field: HTMLInputElement, { text, key }: { text?: string; key: Key }): void {
	const value = field.value;
	const at = field.selectionStart!;
	const segments = graphemes.segment(value);
	const previous = segments.containing(at - 1)?.index ?? 0;
	const next = at + (segments.containing(at)?.segment.length ?? 0);
	switch (key.name) {
		case 'left':
			return field.setSelectionRange(previous, previous);
		case 'right':
			return field.setSelectionRange(next, next);
		case 'home':
			return field.setSelectionRange(0, 0);
		case 'end':
			return field.setSelectionRange(value.length, value.length);
		case 'backspace':
			return field.setRangeText('', previous, at, 'end');
		case 'delete':
			return field.setRangeText('', at, next, 'end');
		default:
			if (text && !key.ctrl && !key.meta && text >= ' ') field.setRangeText(text, at, at, 'end');
	}
}

// Fit a line around the caret without cutting a grapheme or a wide terminal cell.
function paint(field: HTMLInputElement, width: number): number {
	const at = field.selectionStart!;
	const segments = graphemes.segment(field.value);
	let start = at,
		end = at,
		column = 0;
	while (start > 0) {
		const previous = segments.containing(start - 1)!;
		const size = stringWidth(previous.segment);
		if (column + size >= width) break;
		column += size;
		start = previous.index;
	}
	let used = column;
	while (end < field.value.length) {
		const next = segments.containing(end)!;
		const size = stringWidth(next.segment);
		if (used + size > width) break;
		used += size;
		end += next.segment.length;
	}
	field.textContent = '[' + field.value.slice(start, end) + ' '.repeat(width - used) + ']';
	return column + 1;
}

interface Order {
	current: string;
	cardOpen: boolean;
	fields: Map<string, { value: string; at: number }>;
}

interface Controls {
	onKey(text: string | undefined, key: Key): void;
	readonly caret: number;
	save(): void;
}

function controls({
	document,
	view,
	order,
	width,
}: {
	document: HTMLDocument;
	view: ReturnType<PizzaView>;
	order: Order;
	width: number;
}): Controls {
	// Leave room for the 13-cell caption, form border and padding, and input brackets.
	const fieldWidth = Math.max(1, Math.min(24, width - 19));
	let caret = 0;
	if (order.cardOpen) view.showCard(true);
	for (const [id, { value, at }] of order.fields) {
		const field = document.getElementById(id);
		if (field instanceof HTMLInputElement) {
			field.value = value;
			field.setSelectionRange(at, at);
		}
	}
	order.fields.clear();

	function focus(): void {
		const target = document.getElementById(order.current);
		if (target instanceof HTMLElement) target.focus();
		for (const control of document.querySelectorAll('input, button')) {
			control.style.color = control === target ? '#ffffff' : '#a0a0a0';
			if (control instanceof HTMLInputElement) {
				const offset = paint(control, fieldWidth);
				if (control === target) caret = offset;
			}
		}
	}

	function onKey(text: string | undefined, key: Key): void {
		const active = document.activeElement;
		if (key.name === 'tab') {
			const form = order.cardOpen ? payment : delivery;
			const ids: string[] = [...form.fields, form.button];
			const index = ids.indexOf(order.current) + (key.shift ? -1 : 1);
			order.current = ids[(index + ids.length) % ids.length]!;
			focus();
		} else if (key.name === 'return' || (key.name === 'escape' && order.cardOpen)) {
			order.cardOpen = !order.cardOpen;
			view.showCard(order.cardOpen);
			order.current = order.cardOpen ? 'card-number' : 'add-card';
			focus();
		} else if (active instanceof HTMLInputElement) {
			edit(active, { text, key });
			caret = paint(active, fieldWidth);
		}
	}

	focus();
	return {
		onKey,
		get caret() {
			return caret;
		},
		save() {
			for (const field of document.querySelectorAll('input')) {
				if (field instanceof HTMLInputElement)
					order.fields.set(field.id, { value: field.value, at: field.selectionStart! });
			}
		},
	};
}

/** Run either view against its own terminal streams and document. */
export async function runPizza(io: TerminalIO, mount: PizzaView): Promise<void> {
	const { input, output } = io;
	const quit = new AbortController();
	const signal = AbortSignal.any([io.signal, quit.signal]);
	const stop = (): void => quit.abort();
	const raw = input.isRaw;
	const order: Order = { current: 'name', cardOpen: false, fields: new Map() };
	input.setRawMode?.(true);
	input.once('end', stop);
	try {
		// createUI fixes its viewport at creation. Remount only the view on resize.
		while (!signal.aborted) {
			const resize = new AbortController();
			const resized = (): void => resize.abort();
			const width = output.columns || 80;
			const height = output.rows || 24;
			const cursor: UIExtension = {
				onRender(frame) {
					const active = frame.document.activeElement;
					const box = active instanceof HTMLInputElement && frame.bounds(active);
					if (!box) return Buffer.from('\x1b[?25l');
					const row = Math.trunc(box.y) + 1;
					const column = Math.trunc(box.x) + form.caret + 1;
					return Buffer.from(`\x1b[${row};${column}H\x1b[?25h`);
				},
			};
			const ui = await createUI({
				input,
				output,
				width,
				height,
				signal: AbortSignal.any([signal, resize.signal]),
				extensions: [cursor, ...(io.extensions ?? [])],
			});
			const view = mount(ui.document);
			const form = controls({ document: ui.document, view, order, width });
			// Keep readline's decoder and listeners local to this mount.
			const keys = new PassThrough();
			try {
				emitKeypressEvents(keys);
				keys.on('keypress', (text: string | undefined, key: Key) => {
					if (key.ctrl && key.name === 'c') stop();
					else form.onKey(text, key);
				});
				output.on('resize', resized);
				input.pipe(keys);
				if (width !== (output.columns || 80) || height !== (output.rows || 24)) resized();
				await ui.main();
			} finally {
				input.unpipe(keys);
				keys.destroy();
				output.off('resize', resized);
				if (resize.signal.aborted) form.save();
				view.unmount();
			}
		}
	} finally {
		input.off('end', stop);
		input.setRawMode?.(!!raw);
		input.pause();
	}
}

/** Run the interactive example on the process terminal. */
export async function runCommand(pizza: (io: TerminalIO) => Promise<void>): Promise<void> {
	const extensions =
		process.env.CLACK_UI_SEMANTIC === '1'
			? [(await import('@ghostwright/clack-tty/render')).semantic()]
			: [];
	await pizza({ input: stdin, output: stdout, signal: new AbortController().signal, extensions });
}
