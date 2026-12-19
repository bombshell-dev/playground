import { expect, test } from 'vitest';
import { locator } from '../src/extension.ts';
import { createTerminal, type Observation } from 'ghostwright';
import type { ClackFrame } from '../src/protocol.ts';

const description: ClackFrame = {
	v: 2,
	activeElement: null,
	frame: 1,
	surface: { columns: 80, rows: 24, row: 1 },
	nodes: [
		{ key: 'form', name: 'form', parent: null, order: 0, attributes: { label: 'delivery' } },
		{
			key: 'name',
			name: 'input',
			parent: 'form',
			order: 0,
			attributes: { label: 'name', role: 'textbox', 'data-__proto__': 'contact' },
			geo: {
				layout: { x: 0, y: 0, width: 10, height: 1 },
				term: { column: 0, row: 0, width: 10, height: 1 },
			},
		},
		{
			key: 'address',
			name: 'input',
			parent: 'form',
			order: 1,
			attributes: { label: 'address', role: 'textbox' },
			geo: {
				layout: { x: 10, y: 0, width: 10, height: 1 },
				term: { column: 10, row: 0, width: 10, height: 1 },
			},
		},
	],
};

test('queries are immutable, pure, ordered, and work against historical descriptions', async () => {
	const name = locator('form[label="delivery"] > input[label="name"]');
	expect(Object.isFrozen(name)).toBe(true);
	await using terminal = await createTerminal();
	terminal.appIO.output.write('Ryan      Main St');
	const screen = terminal.screen.current();
	const initial: Observation = {
		kind: 'screen',
		sequence: 0,
		timestamp: 0,
		screen,
		extensions: {},
	};
	const extensionId = 'ghostwright.clack-tty';
	const describe = (frame: ClackFrame): Observation => ({
		...initial,
		kind: 'extension',
		sequence: frame.frame,
		extensionId,
		extensions: {
			[extensionId]: {
				kind: 'extension',
				extensionId,
				protocolFrame: frame.frame,
				description: frame,
			},
		},
	});
	const observation = describe(description);
	expect(name.resolve(observation)[0]?.text().trim()).toBe('Ryan');
	expect(locator('input + input').resolve(observation)[0]?.text().trim()).toBe('Main St');
	expect(locator('input').nth(1).resolve(observation)[0]?.bounds.column).toBe(10);
	expect(locator('input[label="absent"]').resolve(observation)).toEqual([]);
	expect(locator('[data-__proto__="contact"]').resolve(observation)[0]?.text().trim()).toBe('Ryan');
	expect(locator('[data-constructor], [data-toString]').resolve(observation)).toEqual([]);
	expect(() => locator('form').resolve(observation)).toThrow(/no geometry/);
	expect(locator('input:focus').resolve(observation)).toEqual([]);
	const focused: ClackFrame = {
		...description,
		frame: 2,
		activeElement: 'name',
		nodes: description.nodes.map((node) =>
			node.key === 'name'
				? {
						...node,
						attributes: {
							...node.attributes,
							id: 'customer',
							class: 'field primary',
							disabled: '',
							focused: 'authored',
							['__proto__']: 'literal',
						},
					}
				: node,
		),
	};
	const dom = describe(focused);
	expect(
		locator('#customer.field[disabled][focused="authored"][__proto__="literal"]:focus')
			.resolve(dom)[0]
			?.text()
			.trim(),
	).toBe('Ryan');
	expect(locator('#name').resolve(dom)).toEqual([]);
	expect(locator('[constructor], [toString], [value]').resolve(dom)).toEqual([]);
	expect(locator('form:focus-within').locator('input:focus').resolve(dom)[0]?.text().trim()).toBe(
		'Ryan',
	);
	const moved = describe({ ...focused, frame: 3, activeElement: 'address' });
	expect(locator(':focus').resolve(moved)[0]?.text().trim()).toBe('Main St');
	expect(locator(':focus').resolve(dom)[0]?.text().trim()).toBe('Ryan');
	const blurred = describe({ ...focused, frame: 4, activeElement: null });
	expect(locator(':focus-within').resolve(blurred)).toEqual([]);
	expect(name.resolve(initial)).toEqual([]);
});
for (const source of [
	'input:visible',
	'input:empty',
	'input::before',
	'box:contains(x)',
	'box:',
	'input' + ':has(box)'.repeat(600),
]) {
	test(`rejects unsupported or over-limit selector ${source.slice(0, 40)}`, () =>
		expect(() => locator(source)).toThrow());
}
