/* oxlint-disable bombshell-dev/exported-function-async -- Render metadata must be captured synchronously. */
import type { Element, RenderFrame, UIExtension } from '@clack/ui';
import { CLACK_TTY_VERSION, encodeFrame, geometryFor, type ClackNode } from './protocol.ts';

/** Create a semantic extension with independent node IDs and frame numbers for one UI. */
export function semantic(): UIExtension {
	const keys = new WeakMap<Element, string>();
	let next = 0;
	let sequence = 0;
	return { onRender };

	function onRender(frame: RenderFrame): Uint8Array {
		const surface = { columns: frame.width, rows: frame.height, row: 1 };
		const nodes: ClackNode[] = [];
		const root = frame.document.documentElement;
		const stack = root ? [{ element: root, parent: null as string | null, order: 0 }] : [];
		while (stack.length) {
			const { element, parent, order } = stack.pop()!;
			let key = keys.get(element);
			if (key === undefined) {
				key = String(next++);
				keys.set(element, key);
			}
			const bounds = frame.bounds(element);
			nodes.push({
				key,
				name: element.localName,
				parent,
				order,
				attributes: Object.fromEntries(
					Array.from(element.attributes, (attr) => [attr.name, attr.value]),
				),
				...(bounds ? { geo: geometryFor(bounds, surface) } : {}),
			});
			const children = Array.from(element.children);
			for (let index = children.length - 1; index >= 0; index--)
				stack.push({ element: children[index]!, parent: key, order: index });
		}
		const active = frame.document.activeElement;
		const activeElement =
			active && nodes.some((node) => node.key === keys.get(active)) ? keys.get(active)! : null;
		return encodeFrame({ v: CLACK_TTY_VERSION, frame: ++sequence, surface, nodes, activeElement });
	}
}
