import { expect, test } from 'vitest';
import { clackTtyExtension } from '@ghostwright/clack-tty';
import {
	decodeFrame,
	encodeFrame,
	geometryFor,
	validateFrame,
	type ClackFrame,
	type ClackNode,
} from '../src/protocol.ts';

const input = {
	key: 'name',
	name: 'input',
	parent: null,
	order: 0,
	attributes: { role: 'textbox', label: 'name' },
	geo: {
		layout: { x: 2, y: 5, width: 10, height: 3 },
		term: { column: 2, row: 5, width: 10, height: 3 },
	},
} satisfies ClackNode;

const frame = (): ClackFrame => ({
	v: 2,
	activeElement: null,
	frame: 1,
	surface: { columns: 80, rows: 24, row: 1 },
	nodes: [structuredClone(input)],
});

test('identity and geometry round-trip', () => {
	const encoded = Buffer.from(encodeFrame(frame())).toString();
	expect(encoded.startsWith('\x1b]7777;clack.ui;v=2;')).toBe(true);
	expect(decodeFrame(Buffer.from(encoded.slice('\x1b]7777;clack.ui;v=2;'.length, -2)))).toEqual(
		frame(),
	);
});

test('rejects a v1 envelope even when its payload is valid v2', () => {
	const osc = clackTtyExtension().osc!;
	const payload = Buffer.from(JSON.stringify(frame())).toString('base64url');
	expect(() =>
		osc.decode({
			number: osc.number,
			namespace: osc.namespace,
			parameters: ['v=1'],
			payload: Buffer.from(payload),
			terminator: 'ST',
		}),
	).toThrowError(expect.objectContaining({ code: 'GW_CLACK_VERSION' }));
});

test('DOM attributes and focus round-trip without confusing authored IDs with node keys', () => {
	const attributes = {
		id: 'authored',
		class: 'one two',
		disabled: '',
		style: '',
		['__proto__']: 'literal',
		constructor: 'ordinary',
		focused: 'authored',
	};
	const original = { ...frame(), activeElement: input.key, nodes: [{ ...input, attributes }] };
	const encoded = Buffer.from(encodeFrame(original)).toString();
	const decoded = decodeFrame(Buffer.from(encoded.slice('\x1b]7777;clack.ui;v=2;'.length, -2)));
	expect(decoded).toEqual(original);
	expect(Object.hasOwn(decoded.nodes[0]!.attributes, '__proto__')).toBe(true);
	expect(validateFrame({ ...frame(), activeElement: null }).activeElement).toBeNull();
	expect(decoded.nodes[0]).not.toHaveProperty('attrs');
});

// Malformed wire data is intentionally not a ClackFrame. Construct it as
// input to the validator rather than using `any` to mutate a valid typed frame.
for (const [name, value] of [
	['old version', { ...frame(), v: 1 }],
	['unknown version', { ...frame(), v: 9 }],
	['missing focus', { ...frame(), activeElement: undefined }],
	['missing DOM attributes', { ...frame(), nodes: [{ ...input, attributes: undefined }] }],
	['mixed attribute formats', { ...frame(), nodes: [{ ...input, attrs: {} }] }],
	['dangling focus', { ...frame(), activeElement: 'absent' }],
	['invalid focus', { ...frame(), activeElement: 4 }],
	['invalid attributes', { ...frame(), nodes: [{ ...input, attributes: [] }] }],
	['non-string attribute', { ...frame(), nodes: [{ ...input, attributes: { disabled: true } }] }],
	[
		'oversized DOM attribute',
		{ ...frame(), nodes: [{ ...input, attributes: { title: 'x'.repeat(1025) } }] },
	],
	['empty attribute name', { ...frame(), nodes: [{ ...input, attributes: { '': 'x' } }] }],
	['frame number', { ...frame(), frame: 0 }],
	['non-object surface', { ...frame(), surface: '80x24' }],
	['string surface dimension', { ...frame(), surface: { ...frame().surface, columns: '80' } }],
	['non-string label', { ...frame(), nodes: [{ ...input, attributes: { label: 42 } }] }],
	['numeric input attribute', { ...frame(), nodes: [{ ...input, attributes: { input: 1 } }] }],
	[
		'non-numeric layout',
		{
			...frame(),
			nodes: [{ ...input, geo: { ...input.geo, layout: { ...input.geo.layout, x: '2' } } }],
		},
	],
	[
		'non-finite layout',
		{
			...frame(),
			nodes: [
				{ ...input, geo: { ...input.geo, layout: { ...input.geo.layout, width: Infinity } } },
			],
		},
	],
	['missing parent', { ...frame(), nodes: [{ ...input, parent: 'absent' }] }],
	['parent cycle', { ...frame(), nodes: [{ ...input, parent: 'name' }] }],
	['duplicate key', { ...frame(), nodes: [input, input] }],
	[
		'negative size',
		{
			...frame(),
			nodes: [{ ...input, geo: { ...input.geo, term: { ...input.geo.term, width: -1 } } }],
		},
	],
	[
		'fractional cell',
		{
			...frame(),
			nodes: [{ ...input, geo: { ...input.geo, term: { ...input.geo.term, column: 1.5 } } }],
		},
	],
	[
		'oversized label',
		{
			...frame(),
			nodes: [{ ...input, attributes: { ...input.attributes, label: 'x'.repeat(1025) } }],
		},
	],
] as const) {
	test(`rejects ${name}`, () => {
		expect(() => validateFrame(value)).toThrow();
	});
}

for (const payload of [
	'=',
	'***',
	'a',
	Buffer.from('{').toString('base64url'),
	Buffer.from([0xff]).toString('base64url'),
]) {
	test(`rejects malformed payload ${payload}`, () => {
		expect(() => decodeFrame(Buffer.from(payload))).toThrow();
	});
}

test('geometry keeps original bounds separate from viewport clipping', () => {
	const geometry = geometryFor(
		{ x: -2, y: 5, width: 10, height: 3 },
		{ columns: 80, rows: 24, row: 1 },
	);
	expect(geometry.term).toEqual({ column: -2, row: 5, width: 10, height: 3 });
	expect(geometry.visible).toEqual({ column: 0, row: 5, width: 8, height: 3 });
});
