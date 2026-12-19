import { createHash } from 'node:crypto';
import { AssetIntegrityError } from '../errors.ts';
import type {
	KittyGraphicsSnapshot,
	KittyImageSnapshot,
	KittyPlacementSnapshot,
} from '../types.ts';
import { freeze, type Exports, type LayoutMap } from './wasm-abi.ts';

interface GraphicsContext {
	exports: Exports;
	layouts: LayoutMap;
	terminal: number;
	alloc(size: number): number;
	release(pointer: number, size: number): void;
}

/** Read Ghostty's graphics storage while the owning terminal is alive. */
export class KittyGraphics {
	// Metadata is immutable and may be structurally shared by retained revisions.
	// Decoded pixel copies deliberately never enter this cache.
	#images = new Map<string, KittyImageSnapshot>();
	#currentImageKeys = new Set<string>();
	#inspectedImageIds = new Set<number>();

	constructor(
		private readonly wasm: GraphicsContext,
		private readonly storageLimitBytes: number,
	) {}
	#view(): DataView<ArrayBuffer> {
		return new DataView(this.wasm.exports.memory.buffer);
	}
	#bytes(): Uint8Array<ArrayBuffer> {
		return new Uint8Array(this.wasm.exports.memory.buffer);
	}
	#kittyImage(graphics: number, id: number): KittyImageSnapshot | undefined {
		const image = this.wasm.exports.ghostty_kitty_graphics_image(graphics, id);
		if (!image) return undefined;
		const output = this.wasm.alloc(8);
		const getU32 = (kind: number): number => {
			if (this.wasm.exports.ghostty_kitty_graphics_image_get(image, kind, output) !== 0) return 0;
			return this.#view().getUint32(output, true);
		};
		try {
			const imageData = this.wasm.layouts.GhosttyKittyGraphicsImageData.values;
			const imageId = getU32(imageData.ID),
				number = getU32(imageData.NUMBER),
				width = getU32(imageData.WIDTH),
				height = getU32(imageData.HEIGHT),
				formatValue = getU32(imageData.FORMAT),
				compression = getU32(imageData.COMPRESSION);
			// PIXELS returns a borrowed GhosttyString. A pending image can have an
			// expected length before Ghostty has the decoded bytes to expose.
			if (
				this.wasm.exports.ghostty_kitty_graphics_image_get(
					image,
					this.wasm.layouts.GhosttyKittyGraphicsImageData.values.PIXELS,
					output,
				) !== 0
			)
				return undefined;
			const dataPointer = this.#view().getUint32(output, true),
				dataLength = this.#view().getUint32(output + 4, true);
			if (compression !== 0 || dataLength > this.storageLimitBytes)
				throw new AssetIntegrityError('Invalid Kitty decoded image storage metadata');
			this.wasm.exports.ghostty_kitty_graphics_image_get(image, imageData.GENERATION, output);
			const generation = this.#view().getBigUint64(output, true).toString(),
				key = `${imageId}:${generation}`,
				cached = this.#images.get(key);
			if (cached) return cached;
			const data = this.#bytes().slice(dataPointer, dataPointer + dataLength),
				format = (['rgb', 'rgba', 'png', 'gray-alpha', 'gray'] as const)[formatValue];
			if (!format || format === 'png')
				throw new AssetIntegrityError('Invalid Kitty decoded image format');
			const snapshot = freeze({
				id: imageId,
				number,
				generation,
				width,
				height,
				format,
				compression: 'none' as const,
				dataLength,
				sha256: createHash('sha256').update(data).digest('hex'),
			});
			this.#images.set(key, snapshot);
			return snapshot;
		} finally {
			this.wasm.release(output, 8);
		}
	}
	#pruneKittyImages(): void {
		for (const key of this.#images.keys())
			if (!this.#currentImageKeys.has(key)) this.#images.delete(key);
	}
	snapshot(): KittyGraphicsSnapshot {
		const graphicsData = this.wasm.layouts.GhosttyKittyGraphicsData.values;
		const fields = this.wasm.layouts.GhosttyKittyGraphicsPlacementData.values;
		const info = this.wasm.layouts.GhosttyKittyGraphicsPlacementRenderInfo;
		const graphicsOutput = this.wasm.alloc(4);
		try {
			if (
				this.wasm.exports.ghostty_terminal_get(
					this.wasm.terminal,
					this.wasm.layouts.GhosttyTerminalData.values.KITTY_GRAPHICS,
					graphicsOutput,
				) !== 0
			)
				throw new AssetIntegrityError('Kitty graphics capability disappeared from the terminal');
			const graphics = this.#view().getUint32(graphicsOutput, true),
				generationOutput = this.wasm.alloc(8);
			try {
				if (
					this.wasm.exports.ghostty_kitty_graphics_get(
						graphics,
						graphicsData.GENERATION,
						generationOutput,
					) !== 0
				)
					throw new AssetIntegrityError('Unable to read Kitty graphics generation');
				const generation = this.#view().getBigUint64(generationOutput, true).toString(),
					iteratorOutput = this.wasm.alloc(4),
					placements: KittyPlacementSnapshot[] = [];
				try {
					if (
						this.wasm.exports.ghostty_kitty_graphics_placement_iterator_new(0, iteratorOutput) !== 0
					)
						throw new AssetIntegrityError('Unable to allocate Kitty placement iterator');
					const iterator = this.#view().getUint32(iteratorOutput, true),
						value = this.wasm.alloc(4),
						render = this.wasm.alloc(info.size);
					try {
						if (
							this.wasm.exports.ghostty_kitty_graphics_get(
								graphics,
								graphicsData.PLACEMENT_ITERATOR,
								iteratorOutput,
							) !== 0
						)
							throw new AssetIntegrityError('Unable to initialize Kitty placement iterator');
						while (this.wasm.exports.ghostty_kitty_graphics_placement_next(iterator)) {
							const get = (kind: number, signed = false): number => {
								if (
									this.wasm.exports.ghostty_kitty_graphics_placement_get(iterator, kind, value) !==
									0
								)
									throw new AssetIntegrityError(`Unable to read Kitty placement field ${kind}`);
								if (kind === fields.IS_VIRTUAL) return this.#view().getUint8(value);
								return signed
									? this.#view().getInt32(value, true)
									: this.#view().getUint32(value, true);
							};
							const imageId = get(fields.IMAGE_ID),
								virtual = get(fields.IS_VIRTUAL) !== 0,
								image = this.#kittyImage(graphics, imageId);
							if (!image) continue;
							const z = get(fields.Z, true),
								requestedSource = {
									x: get(fields.SOURCE_X),
									y: get(fields.SOURCE_Y),
									width: get(fields.SOURCE_WIDTH),
									height: get(fields.SOURCE_HEIGHT),
								},
								imageHandle = this.wasm.exports.ghostty_kitty_graphics_image(graphics, imageId);
							let renderInfoAvailable = false;
							if (!virtual && imageHandle) {
								this.#view().setUint32(render + info.fields.size.offset, info.size, true);
								// Geometry can be unavailable for an individual placement (for
								// example, after an unsupported protocol edge case). It is
								// observational state, not an artifact-integrity failure.
								renderInfoAvailable =
									this.wasm.exports.ghostty_kitty_graphics_placement_render_info(
										iterator,
										imageHandle,
										this.wasm.terminal,
										render,
									) === 0;
							}
							const visible =
									renderInfoAvailable &&
									this.#view().getUint8(render + info.fields.viewport_visible.offset) !== 0,
								placement = freeze({
									imageId,
									placementId: get(fields.PLACEMENT_ID),
									imageGeneration: image.generation,
									image,
									virtual,
									z,
									layer:
										z < -1_073_741_824
											? ('below-background' as const)
											: z < 0
												? ('below-text' as const)
												: ('above-text' as const),
									offset: { xPixels: get(fields.X_OFFSET), yPixels: get(fields.Y_OFFSET) },
									requestedGrid: { columns: get(fields.COLUMNS), rows: get(fields.ROWS) },
									...(renderInfoAvailable
										? {
												renderedGrid: {
													columns: this.#view().getUint32(
														render + info.fields.grid_cols.offset,
														true,
													),
													rows: this.#view().getUint32(render + info.fields.grid_rows.offset, true),
												},
												renderedPixels: {
													width: this.#view().getUint32(
														render + info.fields.pixel_width.offset,
														true,
													),
													height: this.#view().getUint32(
														render + info.fields.pixel_height.offset,
														true,
													),
												},
											}
										: {}),
									viewport: visible
										? {
												column: this.#view().getInt32(
													render + info.fields.viewport_col.offset,
													true,
												),
												row: this.#view().getInt32(render + info.fields.viewport_row.offset, true),
												visible,
											}
										: { visible: false },
									source: renderInfoAvailable
										? {
												x: this.#view().getUint32(render + info.fields.source_x.offset, true),
												y: this.#view().getUint32(render + info.fields.source_y.offset, true),
												width: this.#view().getUint32(
													render + info.fields.source_width.offset,
													true,
												),
												height: this.#view().getUint32(
													render + info.fields.source_height.offset,
													true,
												),
											}
										: requestedSource,
								} satisfies KittyPlacementSnapshot);
							placements.push(placement);
						}
					} finally {
						this.wasm.exports.ghostty_kitty_graphics_placement_iterator_free(iterator);
						this.wasm.release(value, 4);
						this.wasm.release(render, info.size);
					}
				} finally {
					this.wasm.release(iteratorOutput, 4);
				}
				const currentImageKeys = new Set(
					placements.map((placement) => `${placement.imageId}:${placement.imageGeneration}`),
				);
				// Placement iteration cannot enumerate unplaced images. Revalidate
				// explicitly inspected IDs against the active Ghostty storage so they
				// remain cache-visible until deleted or replaced.
				for (const id of this.#inspectedImageIds) {
					const image = this.#kittyImage(graphics, id);
					if (image) currentImageKeys.add(`${image.id}:${image.generation}`);
					else this.#inspectedImageIds.delete(id);
				}
				this.#currentImageKeys = currentImageKeys;
				this.#pruneKittyImages();
				return freeze({
					supported: true,
					generation,
					storageLimitBytes: this.storageLimitBytes,
					placements: Object.freeze(placements),
				});
			} finally {
				this.wasm.release(generationOutput, 8);
			}
		} finally {
			this.wasm.release(graphicsOutput, 4);
		}
	}
	inspectImage(id: number): KittyImageSnapshot | undefined {
		const graphics = this.wasm.alloc(4);
		try {
			if (
				this.wasm.exports.ghostty_terminal_get(
					this.wasm.terminal,
					this.wasm.layouts.GhosttyTerminalData.values.KITTY_GRAPHICS,
					graphics,
				) !== 0
			)
				return undefined;
			const image = this.#kittyImage(this.#view().getUint32(graphics, true), id);
			if (image) {
				this.#inspectedImageIds.add(id);
				this.#currentImageKeys.add(`${image.id}:${image.generation}`);
			}
			this.#pruneKittyImages();
			return image;
		} finally {
			this.wasm.release(graphics, 4);
		}
	}
	copyImageData(id: number): Uint8Array<ArrayBuffer> | undefined {
		const graphics = this.wasm.alloc(4);
		try {
			if (
				this.wasm.exports.ghostty_terminal_get(
					this.wasm.terminal,
					this.wasm.layouts.GhosttyTerminalData.values.KITTY_GRAPHICS,
					graphics,
				) !== 0
			)
				return undefined;
			const image = this.inspectImage(id);
			if (!image) return undefined;
			const handle = this.wasm.exports.ghostty_kitty_graphics_image(
				this.#view().getUint32(graphics, true),
				id,
			);
			if (!handle) return undefined;
			const output = this.wasm.alloc(8);
			try {
				if (
					this.wasm.exports.ghostty_kitty_graphics_image_get(
						handle,
						this.wasm.layouts.GhosttyKittyGraphicsImageData.values.PIXELS,
						output,
					) !== 0
				)
					return undefined;
				const pointer = this.#view().getUint32(output, true),
					length = this.#view().getUint32(output + 4, true);
				return this.#bytes().slice(pointer, pointer + length);
			} finally {
				this.wasm.release(output, 8);
			}
		} finally {
			this.wasm.release(graphics, 4);
		}
	}
	cachedImage(id: number): KittyImageSnapshot | undefined {
		return [...this.#images.entries()].find(
			([key, image]) => image.id === id && this.#currentImageKeys.has(key),
		)?.[1];
	}
}
