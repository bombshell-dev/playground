import { pointerShapes } from './pointer.ts';
import { callbackModule, freeze, type Exports, type LayoutMap } from './wasm-abi.ts';
import type { TerminalEffect, BackendHistoryRow } from '../backend.ts';
import { KittyGraphics } from './wasm-graphics.ts';
import { artifactRoot, PACKAGE_VERSION, readManifest, readVerifiedAsset } from '../assets.ts';
import { FUNCTIONAL_KEYS } from '../keys.ts';
import { validateViewport } from '../profile.ts';
import type {
	CellStyle,
	ScreenCell,
	ScreenLine,
	BackendScreen,
	TerminalModes,
	ResolvedViewport,
	KeyName,
	KeyPress,
	MouseOptions,
	Point,
} from '../types.ts';
import { AssetIntegrityError, GhostwrightError } from '../errors.ts';

const encoder = new TextEncoder(),
	decoder = new TextDecoder();

const defaultStyle: CellStyle = Object.freeze({
	bold: false,
	italic: false,
	faint: false,
	blink: false,
	inverse: false,
	invisible: false,
	strikethrough: false,
	overline: false,
	underline: 0,
	foreground: Object.freeze({ kind: 'default' as const }),
	background: Object.freeze({ kind: 'default' as const }),
});

interface GhosttyBuild {
	layouts?: LayoutMap;
	module: WebAssembly.Module;
	version: string;
	commit: string;
}

async function compileGhostty(): Promise<GhosttyBuild> {
	const lock = await readManifest();
	const version = lock.artifacts['artifacts/ghostty-vt.wasm'].sha256;
	const bytes = await readVerifiedAsset(`${artifactRoot}ghostty-vt.wasm`, version);
	return { module: await WebAssembly.compile(bytes), version, commit: lock.ghostty.commit };
}
let compiled: Promise<GhosttyBuild> | undefined;

// libghostty rounds pixel reports. In a one-pixel cell, the midpoint would round into the next cell.
function cellCenter(index: number, pixels: number): number {
	return pixels === 1 ? index : (index + 0.5) * pixels;
}

/** One isolated terminal instance backed by the package’s verified Ghostty build. */
export class GhosttyWasmTerminal {
	#e!: Exports;
	#terminal = 0;
	#renderState = 0;
	#rowIterator = 0;
	#rowIteratorHolder = 0;
	#rowCells = 0;
	#rowCellsHolder = 0;
	#keyEncoder = 0;
	#keyEvent = 0;
	#mouseEncoder = 0;
	#mouseEvent = 0;
	#viewport: Required<ResolvedViewport>;
	#layouts!: LayoutMap;
	#allocations: Array<{ pointer: number; size: number }> = [];
	#opaqueAllocations: number[] = [];
	#callbackInstances: WebAssembly.Instance[] = [];
	#effects: TerminalEffect[] = [];
	#clipboard = '';
	graphics!: KittyGraphics;
	private constructor(
		viewport: ResolvedViewport,
		private readonly build: GhosttyBuild,
	) {
		this.#viewport = validateViewport(viewport);
	}
	get version(): string {
		return this.build.version;
	}
	static async create(
		viewport: ResolvedViewport,
		storageLimitBytes = 64 * 1024 * 1024,
	): Promise<GhosttyWasmTerminal> {
		const loading = (compiled ??= compileGhostty());
		let build: GhosttyBuild;
		try {
			build = await loading;
		} catch (cause) {
			if (compiled === loading) compiled = undefined;
			if (cause instanceof AssetIntegrityError) throw cause;
			throw new AssetIntegrityError(`Unable to load ${artifactRoot}ghostty-vt.wasm`, { cause });
		}
		const self = new GhosttyWasmTerminal(viewport, build);
		const instance = await WebAssembly.instantiate(build.module, { env: { log() {} } });
		// The pinned, hash-checked module supplies this C ABI. WebAssembly's
		// standard typings do not describe individual exported signatures.
		self.#e = instance.exports as Exports;
		try {
			self.#initialize(storageLimitBytes);
			return self;
		} catch (error) {
			self.free();
			throw error;
		}
	}
	#view(): DataView<ArrayBuffer> {
		return new DataView(this.#e.memory.buffer);
	}
	#bytes(): Uint8Array<ArrayBuffer> {
		return new Uint8Array(this.#e.memory.buffer);
	}
	#opaque(): number {
		const p = this.#e.ghostty_wasm_alloc_opaque();
		if (!p) throw new AssetIntegrityError('WASM allocation failed');
		this.#opaqueAllocations.push(p);
		return p;
	}
	#alloc(n: number): number {
		const p = this.#e.ghostty_wasm_alloc(n);
		if (!p) throw new AssetIntegrityError('WASM allocation failed');
		this.#allocations.push({ pointer: p, size: n });
		return p;
	}
	#release(pointer: number, size: number): void {
		this.#e.ghostty_wasm_free(pointer, size);
		const index = this.#allocations.findIndex((item) => item.pointer === pointer);
		if (index >= 0) this.#allocations.splice(index, 1);
	}
	#readTypeLayouts(): LayoutMap {
		const pointer = this.#e.ghostty_type_json();
		const bytes = this.#bytes();
		let end = pointer;
		while (end < bytes.length && bytes[end] !== 0) end++;
		try {
			const metadata = JSON.parse(decoder.decode(bytes.subarray(pointer, end)));
			if (metadata.schema !== 1 || metadata.abi?.pointer_size !== 4 || !metadata.types)
				throw new AssetIntegrityError('Expected the wasm32 ABI manifest');
			return metadata.types as LayoutMap;
		} catch (cause) {
			throw new AssetIntegrityError('Unable to decode libghostty-vt ABI metadata', { cause });
		}
	}
	#initialize(storageLimitBytes: number): void {
		this.#layouts = this.build.layouts ??= this.#readTypeLayouts();
		const out = this.#opaque();
		if (this.#e.ghostty_terminal_new(0, out, this.#viewport.columns, this.#viewport.rows) !== 0)
			throw new AssetIntegrityError('ghostty_terminal_new failed');
		this.#terminal = this.#view().getUint32(out, true);
		const capability = this.#alloc(1);
		let supported: boolean;
		try {
			supported =
				this.#e.ghostty_build_info(
					this.#layouts.GhosttyBuildInfo.values.KITTY_GRAPHICS,
					capability,
				) === 0 && this.#view().getUint8(capability) !== 0;
		} finally {
			this.#release(capability, 1);
		}
		if (!supported)
			throw new AssetIntegrityError(
				'ghostty-vt.wasm was built without the required Kitty graphics capability',
			);
		{
			if (!Number.isSafeInteger(storageLimitBytes) || storageLimitBytes < 0)
				throw new GhostwrightError({
					code: 'GW_INVALID_STORAGE_LIMIT',
					message: 'graphics.storageLimitBytes must be a nonnegative safe integer',
				});
			const limit = this.#alloc(8);
			try {
				this.#view().setBigUint64(limit, BigInt(storageLimitBytes), true);
				if (
					this.#e.ghostty_terminal_set(
						this.#terminal,
						this.#layouts.GhosttyTerminalOption.values.KITTY_IMAGE_STORAGE_LIMIT,
						limit,
					) !== 0
				)
					throw new AssetIntegrityError('Unable to configure Kitty image storage limit');
				this.graphics = new KittyGraphics(
					{
						exports: this.#e,
						layouts: this.#layouts,
						terminal: this.#terminal,
						alloc: (size) => this.#alloc(size),
						release: (ptr, size) => this.#release(ptr, size),
					},
					storageLimitBytes,
				);
			} finally {
				this.#release(limit, 8);
			}
		}
		if (!this.#applyViewport(this.#viewport))
			throw new AssetIntegrityError('Unable to initialize Ghostty cell pixel geometry');
		const renderStateOut = this.#opaque();
		if (this.#e.ghostty_render_state_new(0, renderStateOut) !== 0)
			throw new AssetIntegrityError('ghostty_render_state_new failed');
		this.#renderState = this.#view().getUint32(renderStateOut, true);
		this.#rowIteratorHolder = this.#opaque();
		if (this.#e.ghostty_render_state_row_iterator_new(0, this.#rowIteratorHolder) !== 0)
			throw new AssetIntegrityError('ghostty_render_state_row_iterator_new failed');
		this.#rowIterator = this.#view().getUint32(this.#rowIteratorHolder, true);
		this.#rowCellsHolder = this.#opaque();
		if (this.#e.ghostty_render_state_row_cells_new(0, this.#rowCellsHolder) !== 0)
			throw new AssetIntegrityError('ghostty_render_state_row_cells_new failed');
		this.#rowCells = this.#view().getUint32(this.#rowCellsHolder, true);

		const keyEncoderOut = this.#opaque();
		if (this.#e.ghostty_key_encoder_new(0, keyEncoderOut) !== 0)
			throw new AssetIntegrityError('ghostty_key_encoder_new failed');
		this.#keyEncoder = this.#view().getUint32(keyEncoderOut, true);
		const keyEventOut = this.#opaque();
		if (this.#e.ghostty_key_event_new(0, keyEventOut) !== 0)
			throw new AssetIntegrityError('ghostty_key_event_new failed');
		this.#keyEvent = this.#view().getUint32(keyEventOut, true);

		const mouseEncoderOut = this.#opaque();
		if (this.#e.ghostty_mouse_encoder_new(0, mouseEncoderOut) !== 0)
			throw new AssetIntegrityError('ghostty_mouse_encoder_new failed');
		this.#mouseEncoder = this.#view().getUint32(mouseEncoderOut, true);
		const mouseEventOut = this.#opaque();
		if (this.#e.ghostty_mouse_event_new(0, mouseEventOut) !== 0)
			throw new AssetIntegrityError('ghostty_mouse_event_new failed');
		this.#mouseEvent = this.#view().getUint32(mouseEventOut, true);
		this.#configureMouseSize();
		this.#configureEffects();
	}
	write(data: Uint8Array): void {
		if (!data.length) return;
		const p = this.#alloc(data.length);
		try {
			this.#bytes().set(data, p);
			this.#e.ghostty_terminal_vt_write(this.#terminal, p, data.length);
		} finally {
			this.#release(p, data.length);
		}
	}
	#applyViewport(viewport: Required<ResolvedViewport>): boolean {
		const { columns, rows, cellWidth, cellHeight } = viewport;
		if (this.#e.ghostty_terminal_resize(this.#terminal, columns, rows, cellWidth, cellHeight) !== 0)
			return false;
		this.#viewport = viewport;
		return true;
	}
	resize(viewport: ResolvedViewport): void {
		if (!this.#applyViewport(validateViewport(viewport)))
			throw new GhostwrightError({
				code: 'GW_WASM_RESIZE_FAILED',
				message: 'Ghostty resize failed',
			});
		this.#configureMouseSize();
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- installCallback wraps ghostty_terminal_set callback API
	#installCallback(
		option: number,
		parameterCount: number,
		callback: (...args: number[]) => number | void,
		returnsInt = false,
	): void {
		const instance = new WebAssembly.Instance(callbackModule(parameterCount, returnsInt), {
				env: { callback },
			}),
			fn = instance.exports.callback as CallableFunction,
			table = this.#e.__indirect_function_table,
			index = table.length;
		table.grow(1);
		table.set(index, fn);
		this.#callbackInstances.push(instance);
		if (this.#e.ghostty_terminal_set(this.#terminal, option, index) !== 0)
			throw new AssetIntegrityError(`Unable to configure Ghostty terminal effect ${option}`);
	}
	#configureEffects(): void {
		const options = this.#layouts.GhosttyTerminalOption.values;
		// oxlint-disable-next-line bombshell-dev/max-params -- ghostty write-pty callback API
		this.#installCallback(options.WRITE_PTY, 4, (_terminal, _userdata, data, length) => {
			this.#effects.push({ type: 'write-pty', data: this.#bytes().slice(data, data + length) });
		});
		this.#installCallback(options.BELL, 2, () => this.#effects.push({ type: 'bell' }));
		for (const [option, response] of [
			[options.ENQUIRY, 'ghostwright'],
			[
				options.XTVERSION,
				`ghostwright/${PACKAGE_VERSION} libghostty-vt/${this.build.commit.slice(0, 12)}`,
			],
		] as const) {
			const bytes = encoder.encode(response),
				data = this.#alloc(bytes.length),
				stringLayout = this.#layouts.GhosttyString;
			this.#bytes().set(bytes, data);
			this.#installCallback(option, 3, (output) => {
				const view = this.#view();
				view.setUint32(output + stringLayout.fields.ptr.offset, data, true);
				view.setUint32(output + stringLayout.fields.len.offset, bytes.length, true);
			});
		}
		this.#installCallback(options.TITLE_CHANGED, 2, () => this.#effects.push({ type: 'title' }));
		this.#installCallback(options.PWD_CHANGED, 2, () =>
			this.#effects.push({ type: 'working-directory' }),
		);
		this.#installCallback(
			options.SIZE,
			3,
			// oxlint-disable-next-line bombshell-dev/max-params -- ghostty size report callback API
			(_terminal, _userdata, output) => {
				const layout = this.#layouts.GhosttySizeReportSize,
					field = (name: string): number => layout.fields[name].offset,
					view = this.#view();
				view.setUint16(output + field('rows'), this.#viewport.rows, true);
				view.setUint16(output + field('columns'), this.#viewport.columns, true);
				view.setUint32(output + field('cell_width'), this.#viewport.cellWidth, true);
				view.setUint32(output + field('cell_height'), this.#viewport.cellHeight, true);
				return 1;
			},
			true,
		);
		this.#installCallback(
			options.COLOR_SCHEME,
			3,
			// oxlint-disable-next-line bombshell-dev/max-params -- ghostty color scheme callback API
			(_terminal, _userdata, output) => {
				this.#view().setInt32(output, 1, true); // GHOSTTY_COLOR_SCHEME_DARK
				return 1;
			},
			true,
		);
		this.#installCallback(
			options.DEVICE_ATTRIBUTES,
			3,
			// oxlint-disable-next-line bombshell-dev/max-params -- ghostty device attributes callback API
			(_terminal, _userdata, output) => {
				const all = this.#layouts.GhosttyDeviceAttributes,
					primary = this.#layouts.GhosttyDeviceAttributesPrimary,
					secondary = this.#layouts.GhosttyDeviceAttributesSecondary,
					tertiary = this.#layouts.GhosttyDeviceAttributesTertiary,
					p = output + all.fields.primary.offset,
					s = output + all.fields.secondary.offset,
					t = output + all.fields.tertiary.offset,
					view = this.#view();
				view.setUint16(p + primary.fields.conformance_level.offset, 62, true);
				view.setUint16(p + primary.fields.features.offset, 22, true);
				view.setUint32(p + primary.fields.num_features.offset, 1, true);
				view.setUint16(s + secondary.fields.device_type.offset, 1, true);
				view.setUint16(s + secondary.fields.firmware_version.offset, 0, true);
				view.setUint16(s + secondary.fields.rom_cartridge.offset, 0, true);
				view.setUint32(t + tertiary.fields.unit_id.offset, 0, true);
				return 1;
			},
			true,
		);
		// The reply is borrowed by Ghostty only for the duration of the callback.
		const replyLayout = this.#layouts.GhosttyClipboardWriteReply;
		const reply = this.#alloc(replyLayout.size);
		this.#bytes().fill(0, reply, reply + replyLayout.size);
		this.#view().setUint32(reply + replyLayout.fields.size.offset, replyLayout.size, true);
		this.#view().setInt32(
			reply + replyLayout.fields.result.offset,
			this.#layouts.GhosttyClipboardWriteResult.values.SUCCESS,
			true,
		);
		this.#installCallback(
			options.CLIPBOARD_WRITE,
			3,
			// oxlint-disable-next-line bombshell-dev/max-params -- ghostty clipboard write callback API
			(_terminal, _userdata, write) => {
				const writeLayout = this.#layouts.GhosttyClipboardWrite,
					contentLayout = this.#layouts.GhosttyClipboardContent,
					stringLayout = this.#layouts.GhosttyString,
					view = this.#view(),
					count = view.getUint32(write + writeLayout.fields.contents_len.offset, true),
					contents = view.getUint32(write + writeLayout.fields.contents.offset, true);
				this.#clipboard = '';
				if (count > 0 && contents) {
					const dataString = contents + contentLayout.fields.data.offset,
						pointer = view.getUint32(dataString + stringLayout.fields.ptr.offset, true),
						length = view.getUint32(dataString + stringLayout.fields.len.offset, true);
					this.#clipboard = decoder.decode(this.#bytes().subarray(pointer, pointer + length));
				}
				this.#effects.push({ type: 'clipboard-write', data: this.#clipboard });
				const index = view.getUint32(write + writeLayout.fields.reply.offset, true);
				this.#e.__indirect_function_table.get(index)(write, reply);
			},
		);
	}
	takeEffects(): TerminalEffect[] {
		return this.#effects.splice(0);
	}
	clipboard(): string {
		return this.#clipboard;
	}
	#configureMouseSize(): void {
		if (!this.#mouseEncoder) return;
		const layout = this.#layouts.GhosttyMouseEncoderSize;
		if (!layout) throw new AssetIntegrityError('Missing GhosttyMouseEncoderSize ABI metadata');
		const pointer = this.#alloc(layout.size),
			view = this.#view(),
			field = (name: string): number => layout.fields[name].offset;
		view.setUint32(pointer + field('size'), layout.size, true);
		const { widthPixels, heightPixels, columns, rows } = this.#viewport;
		view.setUint32(pointer + field('screen_width'), widthPixels, true);
		view.setUint32(pointer + field('screen_height'), heightPixels, true);
		view.setUint32(pointer + field('cell_width'), this.#viewport.cellWidth, true);
		view.setUint32(pointer + field('cell_height'), this.#viewport.cellHeight, true);
		view.setUint32(pointer + field('padding_top'), 0, true);
		view.setUint32(pointer + field('padding_left'), 0, true);
		view.setUint32(
			pointer + field('padding_right'),
			widthPixels - columns * this.#viewport.cellWidth,
			true,
		);
		view.setUint32(
			pointer + field('padding_bottom'),
			heightPixels - rows * this.#viewport.cellHeight,
			true,
		);
		this.#e.ghostty_mouse_encoder_set(
			this.#mouseEncoder,
			this.#layouts.GhosttyMouseEncoderOption.values.SIZE,
			pointer,
		);
		this.#release(pointer, layout.size);
	}
	#get(kind: number, size = 4): number {
		const p = this.#alloc(size);
		try {
			this.#e.ghostty_terminal_get(this.#terminal, kind, p);
			return size === 1
				? this.#view().getUint8(p)
				: size === 2
					? this.#view().getUint16(p, true)
					: this.#view().getUint32(p, true);
		} finally {
			this.#release(p, size);
		}
	}
	mode(n: number): boolean {
		const layout = this.#layouts.GhosttyTerminalModeConfig;
		const p = this.#alloc(layout.size);
		try {
			this.#view().setUint16(p + layout.fields.mode.offset, n, true);
			return (
				this.#e.ghostty_terminal_get(
					this.#terminal,
					this.#layouts.GhosttyTerminalData.values.MODE,
					p,
				) === 0 && this.#view().getUint8(p + layout.fields.value.offset) !== 0
			);
		} finally {
			this.#release(p, layout.size);
		}
	}
	#activeBuffer(): BackendScreen['activeBuffer'] {
		return this.#get(this.#layouts.GhosttyTerminalData.values.ACTIVE_SCREEN) ===
			this.#layouts.GhosttyTerminalScreen.values.ALTERNATE
			? 'alternate'
			: 'primary';
	}
	modes(): TerminalModes {
		const tracking = this.mode(1003)
			? 'any'
			: this.mode(1002)
				? 'button'
				: this.mode(1000)
					? 'normal'
					: this.mode(9)
						? 'x10'
						: 'none';
		const format = this.mode(1016)
			? 'sgr-pixels'
			: this.mode(1006)
				? 'sgr'
				: this.mode(1015)
					? 'urxvt'
					: this.mode(1005)
						? 'utf8'
						: 'x10';
		const privateModeNumbers = [
				1, 9, 25, 47, 66, 67, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 1047, 1049, 2004,
			],
			privateModes = Object.freeze(
				Object.fromEntries(privateModeNumbers.map((mode) => [mode, this.mode(mode)])),
			);
		return {
			applicationCursorKeys: this.mode(1),
			backarrowSendsBackspace: this.mode(67),
			bracketedPaste: this.mode(2004),
			focusReporting: this.mode(1004),
			mouseTracking: tracking,
			mouseFormat: format,
			kittyKeyboardFlags: this.#get(
				this.#layouts.GhosttyTerminalData.values.KITTY_KEYBOARD_FLAGS,
				1,
			),
			alternateScreen: this.#activeBuffer() === 'alternate',
			privateModes,
		};
	}
	#renderGet(kind: number, size = 4): number {
		const pointer = this.#alloc(size);
		try {
			if (this.#e.ghostty_render_state_get(this.#renderState, kind, pointer) !== 0) return 0;
			return size === 1
				? this.#view().getUint8(pointer)
				: size === 2
					? this.#view().getUint16(pointer, true)
					: this.#view().getUint32(pointer, true);
		} finally {
			this.#release(pointer, size);
		}
	}
	#styleFromPointer(stylePointer: number): CellStyle {
		// GhosttyStyleFlags packs eight booleans and a three-bit underline style.
		const flags = this.#view().getUint16(
			stylePointer + this.#layouts.GhosttyStyle.fields.flags.offset,
			true,
		);
		return Object.freeze({
			bold: (flags & 1) !== 0,
			italic: (flags & 2) !== 0,
			faint: (flags & 4) !== 0,
			blink: (flags & 8) !== 0,
			inverse: (flags & 16) !== 0,
			invisible: (flags & 32) !== 0,
			strikethrough: (flags & 64) !== 0,
			overline: (flags & 128) !== 0,
			underline: (flags >> 8) & 7,
			foreground: this.#color(stylePointer, 'fg_color'),
			background: this.#color(stylePointer, 'bg_color'),
			underlineColor: this.#color(stylePointer, 'underline_color'),
		});
	}
	#terminalString(kind: number): string {
		const layout = this.#layouts.GhosttyString,
			pointer = this.#alloc(layout.size);
		try {
			if (this.#e.ghostty_terminal_get(this.#terminal, kind, pointer) !== 0) return '';
			const view = this.#view(),
				data = view.getUint32(pointer + layout.fields.ptr.offset, true),
				length = view.getUint32(pointer + layout.fields.len.offset, true);
			return length ? decoder.decode(this.#bytes().subarray(data, data + length)) : '';
		} finally {
			this.#release(pointer, layout.size);
		}
	}
	#color(
		stylePointer: number,
		fieldName: 'fg_color' | 'bg_color' | 'underline_color',
	): CellStyle['foreground'] {
		const style = this.#layouts.GhosttyStyle,
			color = this.#layouts.GhosttyStyleColor,
			base = stylePointer + style.fields[fieldName].offset,
			tag = this.#view().getUint8(base + color.fields.tag.offset),
			value = base + color.fields.value.offset;
		if (tag === this.#layouts.GhosttyStyleColorTag.values.PALETTE)
			return { kind: 'palette' as const, index: this.#view().getUint8(value) };
		if (tag === this.#layouts.GhosttyStyleColorTag.values.RGB)
			return {
				kind: 'rgb' as const,
				red: this.#view().getUint8(value),
				green: this.#view().getUint8(value + 1),
				blue: this.#view().getUint8(value + 2),
			};
		return { kind: 'default' as const };
	}
	#cellWidth(value: number): 0 | 1 | 2 {
		const wide = this.#layouts.GhosttyCellWide.values;
		if (value === wide.SPACER_TAIL || value === wide.SPACER_HEAD) return 0;
		return value === wide.WIDE ? 2 : 1;
	}
	#hyperlink(ref: number, length: number): string | undefined {
		this.#view().setUint32(length, 0, true);
		this.#e.ghostty_grid_ref_hyperlink_uri(ref, 0, 0, length);
		const size = this.#view().getUint32(length, true);
		if (!size) return;
		const buffer = this.#alloc(size);
		try {
			if (this.#e.ghostty_grid_ref_hyperlink_uri(ref, buffer, size, length) === 0)
				return decoder.decode(this.#bytes().subarray(buffer, buffer + size));
		} finally {
			this.#release(buffer, size);
		}
	}
	scrollbackRows(): number {
		return this.#get(this.#layouts.GhosttyTerminalData.values.SCROLLBACK_ROWS);
	}
	/** Copies a bounded oldest-based scrollback range without moving Ghostty's viewport. */
	history(start: number, count: number): readonly BackendHistoryRow[] {
		const available = this.scrollbackRows(),
			end = Math.min(available, start + count),
			pointLayout = this.#layouts.GhosttyPoint,
			coordinate = this.#layouts.GhosttyPointCoordinate,
			refLayout = this.#layouts.GhosttyGridRef,
			styleLayout = this.#layouts.GhosttyStyle,
			point = this.#alloc(pointLayout.size),
			ref = this.#alloc(refLayout.size),
			rawCell = this.#alloc(8),
			rawRow = this.#alloc(8),
			value = this.#alloc(8),
			style = this.#alloc(styleLayout.size),
			graphemes = this.#alloc(256),
			length = this.#alloc(4),
			result: BackendHistoryRow[] = [];
		try {
			const view = this.#view(),
				pointValue = point + pointLayout.fields.value.offset;
			view.setInt32(
				point + pointLayout.fields.tag.offset,
				this.#layouts.GhosttyPointTag.values.HISTORY,
				true,
			);
			for (let row = start; row < end; row++) {
				const cells: ScreenCell[] = [];
				view.setUint32(pointValue + coordinate.fields.y.offset, row, true);
				view.setUint16(pointValue + coordinate.fields.x.offset, 0, true);
				let wrapped = false,
					kittyVirtualPlaceholder = false;
				if (this.#e.ghostty_terminal_grid_ref(this.#terminal, point, ref) === 0) {
					this.#e.ghostty_grid_ref_row(ref, rawRow);
					const rowValue = view.getBigUint64(rawRow, true);
					this.#e.ghostty_row_get(rowValue, this.#layouts.GhosttyRowData.values.WRAP, value);
					wrapped = view.getUint8(value) !== 0;
					this.#e.ghostty_row_get(
						rowValue,
						this.#layouts.GhosttyRowData.values.KITTY_VIRTUAL_PLACEHOLDER,
						value,
					);
					kittyVirtualPlaceholder = view.getUint8(value) !== 0;
				}
				for (let column = 0; column < this.#viewport.columns; column++) {
					view.setUint16(pointValue + coordinate.fields.x.offset, column, true);
					let text = '',
						width: 0 | 1 | 2 = 1,
						continuation = false,
						cellStyle = defaultStyle,
						hyperlink: string | undefined;
					if (this.#e.ghostty_terminal_grid_ref(this.#terminal, point, ref) === 0) {
						this.#e.ghostty_grid_ref_cell(ref, rawCell);
						const cell = view.getBigUint64(rawCell, true);
						this.#e.ghostty_cell_get(cell, this.#layouts.GhosttyCellData.values.WIDE, value);
						const wide = view.getInt32(value, true);
						width = this.#cellWidth(wide);
						continuation = width === 0;
						view.setUint32(length, 0, true);
						if (this.#e.ghostty_grid_ref_graphemes(ref, graphemes, 64, length) === 0) {
							text = Array.from({ length: view.getUint32(length, true) }, (_, index) =>
								String.fromCodePoint(view.getUint32(graphemes + index * 4, true)),
							).join('');
						}
						if (this.#e.ghostty_grid_ref_style(ref, style) === 0)
							cellStyle = this.#styleFromPointer(style);
						hyperlink = this.#hyperlink(ref, length);
					}
					cells.push(
						Object.freeze({
							column,
							text,
							width,
							continuation,
							style: cellStyle,
							selected: false,
							...(hyperlink ? { hyperlink } : {}),
						}),
					);
				}
				const text = cells
					.map((cell) => (cell.continuation ? '' : cell.style.invisible ? ' ' : cell.text || ' '))
					.join('');
				result.push(
					Object.freeze({
						line: Object.freeze({ row, cells: Object.freeze(cells), wrapped, text }),
						kittyVirtualPlaceholder,
					}),
				);
			}
			return Object.freeze(result);
		} finally {
			for (const [pointer, size] of [
				[point, pointLayout.size],
				[ref, refLayout.size],
				[rawCell, 8],
				[rawRow, 8],
				[value, 8],
				[style, styleLayout.size],
				[graphemes, 256],
				[length, 4],
			] as const)
				this.#release(pointer, size);
		}
	}
	snapshot(): BackendScreen {
		const pointLayout = this.#layouts.GhosttyPoint,
			coordinateLayout = this.#layouts.GhosttyPointCoordinate,
			refLayout = this.#layouts.GhosttyGridRef,
			styleLayout = this.#layouts.GhosttyStyle,
			bufferLayout = this.#layouts.GhosttyBuffer,
			point = this.#alloc(pointLayout.size),
			ref = this.#alloc(refLayout.size),
			rawCell = this.#alloc(8),
			rawRow = this.#alloc(8),
			style = this.#alloc(styleLayout.size),
			value = this.#alloc(8),
			textBuffer = this.#alloc(4096),
			buffer = this.#alloc(bufferLayout.size),
			length = this.#alloc(4),
			rowKeys = this.#alloc(16),
			rowValues = this.#alloc(16),
			cellKeys = this.#alloc(12),
			cellValues = this.#alloc(12),
			contentTagValue = this.#alloc(4),
			wideValuePointer = this.#alloc(4),
			hyperlinkValue = this.#alloc(4),
			lines: ScreenLine[] = [];
		this.#e.ghostty_render_state_update(this.#renderState, this.#terminal);
		try {
			const view = this.#view(),
				pointValueOffset = pointLayout.fields.value.offset;
			view.setInt32(
				point + pointLayout.fields.tag.offset,
				this.#layouts.GhosttyPointTag.values.VIEWPORT,
				true,
			);
			const rowFields = this.#layouts.GhosttyRenderStateRowCellsData.values;
			const cellFields = this.#layouts.GhosttyCellData.values;
			const rowData = this.#layouts.GhosttyRenderStateRowData.values;
			const tags = this.#layouts.GhosttyCellContentTag.values;
			for (const [index, key] of [
				rowFields.RAW,
				rowFields.STYLE,
				rowFields.SELECTED,
				rowFields.GRAPHEMES_UTF8,
			].entries())
				view.setInt32(rowKeys + index * 4, key, true);
			for (const [index, pointer] of [rawCell, style, value, buffer].entries())
				view.setUint32(rowValues + index * 4, pointer, true);
			for (const [index, key] of [
				cellFields.CONTENT_TAG,
				cellFields.WIDE,
				cellFields.HAS_HYPERLINK,
			].entries())
				view.setInt32(cellKeys + index * 4, key, true);
			for (const [index, pointer] of [contentTagValue, wideValuePointer, hyperlinkValue].entries())
				view.setUint32(cellValues + index * 4, pointer, true);
			if (
				this.#e.ghostty_render_state_get(
					this.#renderState,
					this.#layouts.GhosttyRenderStateData.values.ROW_ITERATOR,
					this.#rowIteratorHolder,
				) !== 0
			)
				throw new GhostwrightError({
					code: 'GW_RENDER_INIT_FAILED',
					message: 'Unable to initialize Ghostty render row iterator',
				});
			for (let row = 0; row < this.#viewport.rows; row++) {
				const cells: ScreenCell[] = [];
				if (!this.#e.ghostty_render_state_row_iterator_next(this.#rowIterator)) break;
				if (
					this.#e.ghostty_render_state_row_get(
						this.#rowIterator,
						rowData.CELLS,
						this.#rowCellsHolder,
					) !== 0
				)
					throw new GhostwrightError({
						code: 'GW_RENDER_ROW_FAILED',
						message: `Unable to read Ghostty render row ${row}`,
					});
				this.#e.ghostty_render_state_row_get(this.#rowIterator, rowData.RAW, rawRow);
				const rowValue = view.getBigUint64(rawRow, true);
				this.#e.ghostty_row_get(rowValue, this.#layouts.GhosttyRowData.values.WRAP, value);
				const wrapped = view.getUint8(value) !== 0;
				for (let column = 0; column < this.#viewport.columns; column++) {
					if (!this.#e.ghostty_render_state_row_cells_next(this.#rowCells)) break;
					view.setUint32(buffer + bufferLayout.fields.ptr.offset, textBuffer, true);
					view.setUint32(buffer + bufferLayout.fields.cap.offset, 4096, true);
					view.setUint32(buffer + bufferLayout.fields.len.offset, 0, true);
					if (
						this.#e.ghostty_render_state_row_cells_get_multi(
							this.#rowCells,
							4,
							rowKeys,
							rowValues,
							length,
						) !== 0
					)
						throw new GhostwrightError({
							code: 'GW_RENDER_CELL_FAILED',
							message: `Unable to read Ghostty render cell ${column},${row}`,
						});
					const cellValue = view.getBigUint64(rawCell, true);
					if (this.#e.ghostty_cell_get_multi(cellValue, 3, cellKeys, cellValues, length) !== 0)
						throw new GhostwrightError({
							code: 'GW_RENDER_DECODE_FAILED',
							message: `Unable to decode Ghostty cell ${column},${row}`,
						});
					const wideValue = view.getInt32(wideValuePointer, true),
						width = this.#cellWidth(wideValue),
						continuation = width === 0,
						textLength = view.getUint32(buffer + bufferLayout.fields.len.offset, true),
						text =
							textLength > 0
								? decoder.decode(this.#bytes().subarray(textBuffer, textBuffer + textLength))
								: '';

					const selected = view.getUint8(value) !== 0;
					let cellStyle = this.#styleFromPointer(style);
					const contentTag = view.getInt32(contentTagValue, true);
					if (contentTag === tags.BG_COLOR_PALETTE) {
						this.#e.ghostty_cell_get(cellValue, cellFields.COLOR_PALETTE, value);
						cellStyle = Object.freeze({
							...cellStyle,
							background: { kind: 'palette' as const, index: view.getUint8(value) },
						});
					} else if (contentTag === tags.BG_COLOR_RGB) {
						this.#e.ghostty_cell_get(cellValue, cellFields.COLOR_RGB, value);
						cellStyle = Object.freeze({
							...cellStyle,
							background: {
								kind: 'rgb' as const,
								red: view.getUint8(value),
								green: view.getUint8(value + 1),
								blue: view.getUint8(value + 2),
							},
						});
					}
					let hyperlink: string | undefined;
					if (view.getUint8(hyperlinkValue) !== 0) {
						view.setUint16(
							point + pointValueOffset + coordinateLayout.fields.x.offset,
							column,
							true,
						);
						view.setUint32(point + pointValueOffset + coordinateLayout.fields.y.offset, row, true);
						if (this.#e.ghostty_terminal_grid_ref(this.#terminal, point, ref) === 0) {
							hyperlink = this.#hyperlink(ref, length);
						}
					}
					cells.push(
						Object.freeze({
							column,
							text,
							width,
							continuation,
							style: cellStyle,
							selected,
							...(hyperlink ? { hyperlink } : {}),
						}),
					);
				}
				while (cells.length < this.#viewport.columns)
					cells.push(
						Object.freeze({
							column: cells.length,
							text: '',
							width: 1,
							continuation: false,
							style: defaultStyle,
							selected: false,
						}),
					);
				const rowText = cells
					.map((entry) =>
						entry.continuation ? '' : entry.style.invisible ? ' ' : entry.text || ' ',
					)
					.join('');
				lines.push(Object.freeze({ row, cells: Object.freeze(cells), wrapped, text: rowText }));
			}
			while (lines.length < this.#viewport.rows) {
				const row = lines.length,
					cells = Array.from({ length: this.#viewport.columns }, (_, column) =>
						Object.freeze({
							column,
							text: '',
							width: 1 as const,
							continuation: false,
							style: defaultStyle,
							selected: false,
						}),
					);
				lines.push(
					Object.freeze({
						row,
						cells: Object.freeze(cells),
						wrapped: false,
						text: ' '.repeat(this.#viewport.columns),
					}),
				);
			}
		} finally {
			for (const [pointer, size] of [
				[point, pointLayout.size],
				[ref, refLayout.size],
				[rawCell, 8],
				[rawRow, 8],
				[style, styleLayout.size],
				[value, 8],
				[textBuffer, 4096],
				[buffer, bufferLayout.size],
				[length, 4],
				[rowKeys, 16],
				[rowValues, 16],
				[cellKeys, 12],
				[cellValues, 12],
				[contentTagValue, 4],
				[wideValuePointer, 4],
				[hyperlinkValue, 4],
			] as const)
				this.#release(pointer, size);
		}
		const data = this.#layouts.GhosttyTerminalData.values;
		const render = this.#layouts.GhosttyRenderStateData.values;
		const styles = this.#layouts.GhosttyCursorStyle.values;
		const pointerShape = pointerShapes[this.#get(data.MOUSE_SHAPE)];
		if (!pointerShape) throw new AssetIntegrityError('Unknown Ghostty mouse pointer shape');
		const shape = this.#renderGet(render.CURSOR_VISUAL_STYLE);
		const cursor = {
			column: this.#renderGet(render.CURSOR_VIEWPORT_X, 2),
			row: this.#renderGet(render.CURSOR_VIEWPORT_Y, 2),
			visible:
				this.#renderGet(render.CURSOR_VISIBLE, 1) !== 0 &&
				this.#renderGet(render.CURSOR_VIEWPORT_HAS_VALUE, 1) !== 0,
			shape:
				shape === styles.BAR
					? ('bar' as const)
					: shape === styles.UNDERLINE
						? ('underline' as const)
						: ('block' as const),
			blinking: this.#renderGet(render.CURSOR_BLINKING, 1) !== 0,
		};
		const activeBuffer = this.#activeBuffer();
		const workingDirectory = this.#terminalString(data.PWD);
		return freeze({
			viewport: this.#viewport,
			activeBuffer,
			graphics: this.graphics.snapshot(),
			pointer: { shape: pointerShape },
			cursor,
			lines,
			modes: this.modes(),
			title: this.#terminalString(data.TITLE),
			...(workingDirectory ? { workingDirectory } : {}),
		} satisfies BackendScreen);
	}
	encodeKey(input: KeyName | KeyPress): Uint8Array<ArrayBuffer> {
		const event = typeof input === 'string' ? { key: input } : input,
			name = event.key,
			functional: Record<string, number> = FUNCTIONAL_KEYS;
		let key = functional[name] ?? 0,
			text = '';
		const functionMatch = /^F(\d+)$/.exec(name);
		if (functionMatch) {
			const number = Number(functionMatch[1]);
			if (number >= 1 && number <= 25) key = 120 + number;
		} else if ([...name].length === 1) {
			if (/[a-z]/i.test(name)) key = 20 + name.toLowerCase().charCodeAt(0) - 97;
			else if (/\d/.test(name)) key = 6 + Number(name);
			text = event.shift ? name.toUpperCase() : name;
		}
		this.#e.ghostty_key_event_set_unshifted_codepoint(
			this.#keyEvent,
			text ? name.toLowerCase().codePointAt(0)! : 0,
		);
		let modifiers = 0;
		if (event.shift) modifiers |= 1;
		if (event.control) modifiers |= 2;
		if (event.alt) modifiers |= 4;
		if (event.super) modifiers |= 8;
		this.#e.ghostty_key_event_set_action(
			this.#keyEvent,
			this.#layouts.GhosttyKeyAction.values.PRESS,
		);
		this.#e.ghostty_key_event_set_key(this.#keyEvent, key);
		this.#e.ghostty_key_event_set_mods(this.#keyEvent, modifiers);
		// wasm32 passes GhosttyString by address. The event borrows its bytes until encoded.
		const utf8 = encoder.encode(text),
			layout = this.#layouts.GhosttyString,
			string = this.#alloc(layout.size + utf8.length),
			data = string + layout.size;
		this.#bytes().set(utf8, data);
		this.#view().setUint32(string + layout.fields.ptr.offset, utf8.length ? data : 0, true);
		this.#view().setUint32(string + layout.fields.len.offset, utf8.length, true);
		this.#e.ghostty_key_event_set_utf8(this.#keyEvent, string);
		this.#e.ghostty_key_encoder_set_from_terminal(this.#keyEncoder, this.#terminal);
		const output = this.#alloc(256),
			length = this.#alloc(4);
		try {
			if (
				this.#e.ghostty_key_encoder_encode(
					this.#keyEncoder,
					this.#keyEvent,
					output,
					256,
					length,
				) !== 0
			)
				throw new GhostwrightError({
					code: 'GW_KEY_ENCODE_FAILED',
					message: `Ghostty could not encode key ${JSON.stringify(name)}`,
				});
			return this.#bytes().slice(output, output + this.#view().getUint32(length, true));
		} finally {
			this.#bytes().fill(0, string, data);
			this.#e.ghostty_key_event_set_utf8(this.#keyEvent, string);
			this.#release(string, layout.size + utf8.length);
			this.#release(output, 256);
			this.#release(length, 4);
		}
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- encodeMouse wraps ghostty mouse encoder API
	encodeMouse(
		action: 'move' | 'down' | 'up',
		point: Point,
		options: MouseOptions = {},
		anyButtonPressed = false,
	): Uint8Array<ArrayBuffer> {
		this.#e.ghostty_mouse_encoder_set_from_terminal(this.#mouseEncoder, this.#terminal);
		const actions = this.#layouts.GhosttyMouseAction.values;
		this.#e.ghostty_mouse_event_set_action(
			this.#mouseEvent,
			action === 'down' ? actions.PRESS : action === 'up' ? actions.RELEASE : actions.MOTION,
		);
		if (action === 'move' && !anyButtonPressed)
			this.#e.ghostty_mouse_event_clear_button(this.#mouseEvent);
		else {
			const buttons = this.#layouts.GhosttyMouseButton.values;
			const button =
				typeof options.button === 'number'
					? options.button
					: options.button === 'middle'
						? buttons.MIDDLE
						: options.button === 'right'
							? buttons.RIGHT
							: buttons.LEFT;
			this.#e.ghostty_mouse_event_set_button(this.#mouseEvent, button);
		}
		let modifiers = 0;
		if (options.shift) modifiers |= 1;
		if (options.control) modifiers |= 2;
		if (options.alt) modifiers |= 4;
		this.#e.ghostty_mouse_event_set_mods(this.#mouseEvent, modifiers);
		const positionLayout = this.#layouts.GhosttyMousePosition,
			position = this.#alloc(positionLayout.size),
			view = this.#view();
		view.setFloat32(
			position + positionLayout.fields.x.offset,
			cellCenter(point.column, this.#viewport.cellWidth),
			true,
		);
		view.setFloat32(
			position + positionLayout.fields.y.offset,
			cellCenter(point.row, this.#viewport.cellHeight),
			true,
		);
		this.#e.ghostty_mouse_event_set_position(this.#mouseEvent, position);
		const pressed = this.#alloc(1),
			output = this.#alloc(256),
			length = this.#alloc(4);
		this.#view().setUint8(pressed, anyButtonPressed ? 1 : 0);
		this.#e.ghostty_mouse_encoder_set(
			this.#mouseEncoder,
			this.#layouts.GhosttyMouseEncoderOption.values.ANY_BUTTON_PRESSED,
			pressed,
		);
		try {
			if (
				this.#e.ghostty_mouse_encoder_encode(
					this.#mouseEncoder,
					this.#mouseEvent,
					output,
					256,
					length,
				) !== 0
			)
				throw new GhostwrightError({
					code: 'GW_MOUSE_ENCODE_FAILED',
					message: 'Ghostty mouse encoding failed',
				});
			return this.#bytes().slice(output, output + this.#view().getUint32(length, true));
		} finally {
			this.#release(position, positionLayout.size);
			this.#release(pressed, 1);
			this.#release(output, 256);
			this.#release(length, 4);
		}
	}
	encodePaste(text: string): Uint8Array<ArrayBuffer> {
		const data = encoder.encode(text),
			p = this.#alloc(data.length || 1),
			lp = this.#alloc(4);
		this.#bytes().set(data, p);
		const bracketed = this.mode(2004);
		this.#e.ghostty_paste_encode(p, data.length, bracketed ? 1 : 0, 0, 0, lp);
		const n = this.#view().getUint32(lp, true),
			out = this.#alloc(n || 1);
		try {
			if (this.#e.ghostty_paste_encode(p, data.length, bracketed ? 1 : 0, out, n, lp) !== 0)
				throw new GhostwrightError({
					code: 'GW_PASTE_ENCODE_FAILED',
					message: 'Ghostty paste encoding failed',
				});
			return this.#bytes().slice(out, out + n);
		} finally {
			this.#release(p, data.length || 1);
			this.#release(lp, 4);
			this.#release(out, n || 1);
		}
	}
	encodeFocus(state: 'in' | 'out'): Uint8Array<ArrayBuffer> {
		if (!this.mode(1004)) return new Uint8Array();
		const out = this.#alloc(8),
			lp = this.#alloc(4);
		try {
			if (this.#e.ghostty_focus_encode(state === 'in' ? 0 : 1, out, 8, lp) !== 0)
				return new Uint8Array();
			return this.#bytes().slice(out, out + this.#view().getUint32(lp, true));
		} finally {
			this.#release(out, 8);
			this.#release(lp, 4);
		}
	}
	free(): void {
		if (this.#mouseEvent) this.#e.ghostty_mouse_event_free(this.#mouseEvent);
		if (this.#mouseEncoder) this.#e.ghostty_mouse_encoder_free(this.#mouseEncoder);
		if (this.#keyEvent) this.#e.ghostty_key_event_free(this.#keyEvent);
		if (this.#keyEncoder) this.#e.ghostty_key_encoder_free(this.#keyEncoder);
		if (this.#rowCells) this.#e.ghostty_render_state_row_cells_free(this.#rowCells);
		if (this.#rowIterator) this.#e.ghostty_render_state_row_iterator_free(this.#rowIterator);
		if (this.#renderState) this.#e.ghostty_render_state_free(this.#renderState);
		if (this.#terminal) this.#e.ghostty_terminal_free(this.#terminal);
		for (const { pointer, size } of this.#allocations.splice(0))
			this.#e.ghostty_wasm_free(pointer, size);
		for (const pointer of this.#opaqueAllocations.splice(0))
			this.#e.ghostty_wasm_free_opaque(pointer);
		this.#mouseEvent = this.#mouseEncoder = this.#keyEvent = this.#keyEncoder = 0;
		this.#rowCells = this.#rowIterator = this.#renderState = this.#terminal = 0;
	}
}
