import { createHTMLDocument, HTMLInputElement, type RenderFrame } from '@clack/ui';
import { assert, expect, test } from 'vitest';
import { semantic } from '../src/render.ts';
import { decodeFrame, type ClackFrame } from '../src/protocol.ts';

test('captures authored attributes, not live values or synthesized style declarations', () => {
	const document = createHTMLDocument(() => {});
	const input = document.createElement('input');
	expect(input).toBeInstanceOf(HTMLInputElement);
	assert(input instanceof HTMLInputElement);
	input.setAttribute('id', 'customer');
	input.setAttribute('value', 'initial');
	input.setAttribute('aria-label', 'Customer');
	input.style.color = 'red';
	document.body!.appendChild(input);
	input.value = 'live edit';
	input.focus();
	const extension = semantic();
	const frame: RenderFrame = { document, width: 80, height: 24, bounds: () => undefined };
	const read = (): ClackFrame => {
		const encoded = extension.onRender?.(frame);
		assert(encoded instanceof Uint8Array);
		const bytes = Buffer.from(encoded).toString();
		return decodeFrame(Buffer.from(bytes.slice('\x1b]7777;clack.ui;v=2;'.length, -2)));
	};
	const first = read();
	const node = first.nodes.find((candidate) => candidate.attributes.id === 'customer')!;
	expect(node.attributes).toEqual({ id: 'customer', value: 'initial', 'aria-label': 'Customer' });
	expect(first.activeElement).toBe(node.key);
	input.setAttribute('style', 'color: blue');
	input.removeAttribute('aria-label');
	const second = read();
	expect(
		second.nodes.find((candidate) => candidate.key === first.activeElement)?.attributes,
	).toEqual({ id: 'customer', value: 'initial', style: 'color: blue' });
	expect(node.attributes).not.toHaveProperty('style');
});
