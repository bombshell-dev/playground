import type { PointerInteraction } from '../types.ts';

// Indexed by GhosttyMouseShape. Artifact verification checks every entry
// against the WASM ABI, including multiword names such as "col-resize".
export const pointerShapes = [
	'default',
	'context-menu',
	'help',
	'pointer',
	'progress',
	'wait',
	'cell',
	'crosshair',
	'text',
	'vertical-text',
	'alias',
	'copy',
	'move',
	'no-drop',
	'not-allowed',
	'grab',
	'grabbing',
	'all-scroll',
	'col-resize',
	'row-resize',
	'n-resize',
	'e-resize',
	's-resize',
	'w-resize',
	'ne-resize',
	'nw-resize',
	'se-resize',
	'sw-resize',
	'ew-resize',
	'ns-resize',
	'nesw-resize',
	'nwse-resize',
	'zoom-in',
	'zoom-out',
] as const;

/** Pointer actions keep their identity even without an encoded mouse report. */
export function isPointerInteraction(action: { kind: string }): action is PointerInteraction {
	return (
		action.kind === 'move' ||
		action.kind === 'down' ||
		action.kind === 'up' ||
		action.kind === 'wheel'
	);
}
