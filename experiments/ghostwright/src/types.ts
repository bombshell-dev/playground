import type { RegionInspection } from './inspection.ts';
import type { TerminalTransport } from './terminal/in-process.ts';
import type { RecordingRenderer } from './tracing/recording.ts';
import type { KeyboardMiddleware } from './operations.ts';
import type { pointerShapes } from './terminal/pointer.ts';
import type { BackendIdentity, CreateBackend } from './backend.ts';

interface Grid {
	columns: number;
	rows: number;
}

interface PixelArea {
	widthPixels: number;
	heightPixels: number;
}

interface CellMetrics {
	/** Whole pixels per column. Defaults to 10 and persists across resizes. */
	cellWidth?: number;
	/** Whole pixels per row. Defaults to 20 and persists across resizes. */
	cellHeight?: number;
}

/** Choose a grid or a pixel area. Only complete cells fit in a pixel area. */
export type Viewport = CellMetrics &
	(
		| (Grid & { widthPixels?: never; heightPixels?: never })
		| (PixelArea & { columns?: never; rows?: never })
	);

/** The PTY window and its grid. Older recordings omit cell metrics. */
export interface ResolvedViewport extends Grid, PixelArea, CellMetrics {}

export interface CleanupOptions {
	hangupGraceMs?: number;
	terminateGraceMs?: number;
	postExitDrainMs?: number;
}
export interface HistoryOptions {
	maxRevisions?: number;
	maxRawBytes?: number;
	maxDecodedBytes?: number;
}
/** Per-active-screen Kitty image storage configuration. */
export interface GraphicsOptions {
	/** Decoded-image storage cap in bytes. Defaults to 64 MiB; zero disables storage. */
	storageLimitBytes?: number;
}
export type TracePolicy = 'off' | 'retain-on-failure' | 'on';
/** Automatic display evidence for top-level captures. Omit to keep captures in memory. */
export interface ArtifactOptions {
	/** Defaults to .ghostwright. Each terminal name owns a separate directory. */
	directory?: string;
	/** Save every capture or only failures (the default). */
	retention?: TracePolicy;
	/** Number of retained runs, including the newest. Last failure is pinned separately. */
	history?: 'latest' | number | 'all';
}
export interface TraceOptions {
	policy?: TracePolicy;
	directory?: string;
	redactArgumentIndexes?: readonly number[];
}
export interface RegisteredOscMessage {
	number: number;
	namespace: string;
	parameters: readonly string[];
	payload: Uint8Array;
	terminator: 'ST' | 'BEL';
}

/** A framework-neutral ordered OSC extension registration. */
export interface OscRegistration<TCommit = unknown> {
	number: number;
	namespace: string;
	/** Maximum bytes retained for an incomplete registered sequence. */
	maxBufferedBytes: number;
	decode(message: RegisteredOscMessage): TCommit;
}

export interface ExtensionCommit<T> {
	protocolFrame: number;
	value: T;
}

/** Resolved cell, even when the application hasn't enabled mouse reporting. */
export type PointerInteraction = Point &
	PointerModifiers &
	({ kind: 'move' | 'down' | 'up' } | { kind: 'wheel'; deltaRows: number; deltaColumns: number });

/** Actions are observed at dispatch, before resulting output; they are not delivery receipts. */
export type TerminalInteraction =
	| { kind: 'press'; key: KeyName | KeyPress }
	| { kind: 'type' | 'paste'; text: string }
	| ({ kind: 'resize' } & ResolvedViewport)
	| PointerInteraction
	| { kind: 'write'; bytes: number; base64?: string; redacted: boolean };

export interface TerminalExtensionContext {
	readonly backend: BackendIdentity;
	current(): ScreenSnapshot;
	/** A private copy of each byte segment sent to the emulator, before any resulting frame. */
	onOutput(listener: (bytes: Uint8Array) => void): () => void;
	onFrame(listener: (screen: ScreenSnapshot) => void): () => void;
	onAction(listener: (action: TerminalInteraction) => void): () => void;
}

/** Optional protocol decoding and session-local observation with awaited cleanup. */
export interface TerminalExtensionDefinition<T = unknown> {
	readonly id: string;
	readonly osc?: OscRegistration<ExtensionCommit<T>>;
	/** Install synchronously before app output. Return cleanup awaited on close or failed setup. */
	setup?(context: TerminalExtensionContext): void | (() => void | Promise<void>);
}

export interface TerminalLaunchOptions {
	/** Optional default for rendering captured clips. Queries always use the terminal backend. */
	renderer?: RecordingRenderer;
	/** Group generated replays and diagnostics by terminal name. */
	artifacts?: ArtifactOptions;
	/** Keyboard operation middleware, outermost first. */
	readonly keyboardMiddleware?: readonly KeyboardMiddleware[];
	/** Fresh scoped emulator; defaults to createGhosttyBackend. */
	backend?: CreateBackend;
	/** Executable to launch directly. Supply a shell explicitly for shell syntax. */
	command: string;
	args?: readonly string[];
	cwd?: string;
	env?: Readonly<Record<string, string>>;
	viewport?: Viewport;
	commandTimeoutMs?: number;
	/** Default deadline for finders and waitFor, in milliseconds (default 4,000). */
	assertionTimeoutMs?: number;
	cleanup?: CleanupOptions;
	history?: HistoryOptions;
	graphics?: GraphicsOptions;
	trace?: TracePolicy | TraceOptions;
	name?: string;
	/** Install session observers or OSC description decoders. */
	extensions?: readonly TerminalExtensionDefinition[];
}
/** Display and recording options for an output-only emulator. */
export type EmulatorOptions = Pick<
	TerminalLaunchOptions,
	| 'viewport'
	| 'backend'
	| 'renderer'
	| 'artifacts'
	| 'name'
	| 'assertionTimeoutMs'
	| 'history'
	| 'graphics'
	| 'extensions'
>;
/** Connect a local application through streams or a private PTY. */
export type TerminalOptions = EmulatorOptions &
	Pick<TerminalLaunchOptions, 'keyboardMiddleware'> & {
		/** Defaults to pty(). Pass streams() to run without a native host. */
		transport?: TerminalTransport;
	};
/** Zero-based terminal coordinates measured in cells. */
export interface Point {
	column: number;
	row: number;
}
export interface Rect extends Point {
	width: number;
	height: number;
}
export interface ActionReceipt {
	actionSequence: number;
	screenSequenceBefore: number;
	acknowledgedAt: number;
	/** Bytes accepted by the terminal connection. This does not prove application processing. */
	bytesWritten: number;
}
/**
 * Default assertion timeout.
 *
 * Deliberately below the 5000 ms default of Bun, Jest, and Vitest: if the two
 * are equal the runner's timeout wins the race and reports a bare "timed out"
 * instead of Ghostwright's screen diagnostic.
 */
export const DEFAULT_ASSERTION_TIMEOUT_MS = 4000;
export type KeyName =
	| 'Enter'
	| 'Tab'
	| 'Escape'
	| 'Backspace'
	| 'Delete'
	| 'ArrowUp'
	| 'ArrowDown'
	| 'ArrowLeft'
	| 'ArrowRight'
	| 'Home'
	| 'End'
	| 'PageUp'
	| 'PageDown'
	| `F${number}`
	// Preserve completions for named keys while accepting characters and chords.
	| (string & Record<never, never>);
export interface KeyPress {
	key: KeyName;
	shift?: boolean;
	control?: boolean;
	alt?: boolean;
	super?: boolean;
}
export interface TraceableInputOptions {
	trace?: 'record' | 'redact';
}
export interface PointerModifiers {
	shift?: boolean;
	control?: boolean;
	alt?: boolean;
	/** Display-only Command/Super hover, available with mouse reporting off. */
	super?: boolean;
}
export interface MouseOptions extends Omit<PointerModifiers, 'super'> {
	button?: 'left' | 'middle' | 'right' | number;
}
export type HoverOptions = PointerModifiers;
export interface ExitOptions {
	timeoutMs?: number;
}
export interface TextLocatorOptions {
	/** Restrict the search to this terminal rectangle. */
	within?: Rect;
	/** Match the whole physical row or search rectangle after trimming right padding. */
	exact?: boolean;
	/**
	 * Only match text whose cells all satisfy this style. Useful for
	 * disambiguating the same string rendered in different states, such as a
	 * focused versus unfocused label.
	 */
	style?: StyleQuery;
}
/**
 * A colour to match against. Accepts the structured {@link TerminalColor} form
 * or the shorthands `'#rrggbb'`, `'rgb(r,g,b)'`, `'default'`, and `'palette:N'`.
 */
export type ColorQuery = TerminalColor | string;
/** A partial {@link CellStyle} to match against. Omitted fields are ignored. */
export interface StyleQuery {
	bold?: boolean;
	italic?: boolean;
	faint?: boolean;
	blink?: boolean;
	inverse?: boolean;
	invisible?: boolean;
	strikethrough?: boolean;
	overline?: boolean;
	underline?: number;
	foreground?: ColorQuery;
	background?: ColorQuery;
}
export interface ProcessStatus {
	state: 'starting' | 'running' | 'exited' | 'closed' | 'failed';
	pid?: number;
	processGroupId?: number;
	exitCode?: number | null;
	signal?: string | null;
	ptyEof: boolean;
}
export type TerminalColor =
	| { kind: 'default' }
	| { kind: 'palette'; index: number }
	| { kind: 'rgb'; red: number; green: number; blue: number };
export interface CellStyle {
	bold: boolean;
	italic: boolean;
	faint: boolean;
	blink: boolean;
	inverse: boolean;
	invisible: boolean;
	strikethrough: boolean;
	overline: boolean;
	underline: number;
	foreground: TerminalColor;
	background: TerminalColor;
	underlineColor?: TerminalColor;
}
export interface ScreenCell {
	column: number;
	text: string;
	width: 0 | 1 | 2;
	continuation: boolean;
	style: CellStyle;
	selected: boolean;
	hyperlink?: string;
}
export interface ScreenLine {
	row: number;
	cells: readonly ScreenCell[];
	wrapped: boolean;
	text: string;
}
export type PointerShape = (typeof pointerShapes)[number];
export interface PointerSnapshot {
	/** Current terminal mouse shape. Ghostty starts at 'text' before any OSC 22 request. */
	readonly shape: PointerShape;
}
export interface CursorSnapshot extends Point {
	visible: boolean;
	shape: 'block' | 'bar' | 'underline';
	blinking: boolean;
}
export interface TerminalModes {
	applicationCursorKeys: boolean;
	backarrowSendsBackspace: boolean;
	bracketedPaste: boolean;
	focusReporting: boolean;
	mouseTracking: 'none' | 'x10' | 'normal' | 'button' | 'any';
	mouseFormat: 'x10' | 'utf8' | 'sgr' | 'urxvt' | 'sgr-pixels';
	kittyKeyboardFlags: number;
	alternateScreen: boolean;
	privateModes: Readonly<Record<number, boolean>>;
}
export interface KittyImageSnapshot {
	id: number;
	number: number;
	generation: string;
	width: number;
	height: number;
	format: 'rgb' | 'rgba' | 'gray' | 'gray-alpha';
	compression: 'none';
	dataLength: number;
	sha256: string;
}
export interface KittyPlacementSnapshot {
	imageId: number;
	placementId: number;
	imageGeneration: string;
	image?: KittyImageSnapshot;
	virtual: boolean;
	z: number;
	layer: 'below-background' | 'below-text' | 'above-text';
	offset: { xPixels: number; yPixels: number };
	requestedGrid: { columns: number; rows: number };
	renderedGrid?: { columns: number; rows: number };
	renderedPixels?: { width: number; height: number };
	viewport: { column?: number; row?: number; visible: boolean };
	source: { x: number; y: number; width: number; height: number };
}
export interface KittyGraphicsSnapshot {
	supported: boolean;
	generation: string;
	storageLimitBytes: number;
	placements: readonly KittyPlacementSnapshot[];
}
export interface ScreenSnapshot extends BackendScreen {
	sequence: number;
	timestamp: number;
	lastVisualChangeAt: number;
}
/** Terminal state before the owning session or replay assigns revision timing. */
export interface BackendScreen {
	viewport: ResolvedViewport;
	activeBuffer: 'primary' | 'alternate';
	/** Renderer-ready Kitty state for the active screen only. */
	graphics: KittyGraphicsSnapshot;
	cursor: CursorSnapshot;
	pointer: PointerSnapshot;
	lines: readonly ScreenLine[];
	modes: TerminalModes;
	title: string;
	workingDirectory?: string;
}
export interface ScreenRevision {
	sequence: number;
	timestamp: number;
	cause: 'pty-output' | 'resize' | 'reset';
	sourceFrameSequence?: number;
	changedRows: readonly number[];
	visualChange: boolean;
	snapshot: ScreenSnapshot;
}
export interface RevisionRangeQuery {
	/** Exclusive action/revision baseline. */
	since: ActionReceipt | ScreenRevision | number;
	/** Inclusive revision endpoint. */
	until?: ScreenRevision | number;
	limit?: number;
}
export interface RevisionCollectionOptions {
	since: ActionReceipt | ScreenRevision | number;
	until(snapshot: ScreenSnapshot, revision: ScreenRevision): boolean;
	timeoutMs?: number;
	maxRevisions?: number;
}
export interface RevisionCollection {
	baselineSequence: number;
	startedAt: number;
	completedAt: number;
	revisions: readonly ScreenRevision[];
}
export interface HistoryQuery {
	direction?: 'oldest-first' | 'newest-first';
	/** Zero-based index from the oldest currently retained scrollback row. */
	start?: number;
	count?: number;
	expectedGeneration?: string;
}
export interface HistoryLine extends Omit<ScreenLine, 'row'> {
	/** Zero-based index from the oldest currently retained scrollback row. */
	index: number;
	wrapContinuation: boolean;
	kittyVirtualPlaceholder: boolean;
}
export interface HistoryRange {
	generation: string;
	totalRows: number;
	start: number;
	direction: 'oldest-first' | 'newest-first';
	lines: readonly HistoryLine[];
}
export interface HistorySearchOptions {
	direction?: 'oldest-first' | 'newest-first';
	start?: number;
	maxRows?: number;
	limit?: number;
	expectedGeneration?: string;
}
export interface HistoryMatch {
	lineIndex: number;
	text: string;
	range: Rect;
	line: HistoryLine;
}
export interface CellChange {
	point: Point;
	before: ScreenCell;
	after: ScreenCell;
}
export interface ScreenReader {
	current(): ScreenSnapshot;
	/** Inspect one zero-based cell in the current snapshot, even off screen. */
	cell(column: number, row: number): RegionInspection;
	/** Keep the requested bounds and inspect only the cells inside the viewport. */
	region(bounds: Rect): RegionInspection;
	/** Read a raw cell. Throws if the point is outside the viewport. */
	getCell(point: Point): ScreenCell;
	/** Every cell inside `rect`, row-major, for style and border inspection. */
	getCells(rect: Rect): readonly ScreenCell[];
	getText(rect?: Rect): string;
	changedCells(since: ScreenSnapshot | number): readonly CellChange[];
	rawOutput(): Uint8Array;
	/** Retained revision query. `since` is exclusive and `until` is inclusive. */
	revisions(query: RevisionRangeQuery): readonly ScreenRevision[];
	/** Cache-only image lookup; it never dereferences a live WASM graphics handle. */
	getKittyImage(id: number): KittyImageSnapshot | undefined;
	clipboard(): string;
}
export interface AsyncRevisionObserver {
	collect(options: RevisionCollectionOptions): Promise<RevisionCollection>;
}
export interface AsyncHistoryReader {
	read(query?: HistoryQuery): Promise<HistoryRange>;
	findText(text: string, options?: HistorySearchOptions): Promise<readonly HistoryMatch[]>;
}
export interface AsyncGraphicsReader {
	inspectImage(id: number): Promise<KittyImageSnapshot | undefined>;
	copyImageData(id: number): Promise<Uint8Array | undefined>;
}

export interface AsyncKeyboard {
	/** Send one key or chord, such as 'Enter', 'Shift+Tab', or 'Ctrl+c'. */
	press(key: KeyName | KeyPress): Promise<ActionReceipt>;
	/** Type characters using the current terminal keyboard modes. */
	type(text: string, options?: TraceableInputOptions): Promise<ActionReceipt>;
	/** Paste a block of text, honoring bracketed paste when enabled. */
	paste(text: string, options?: TraceableInputOptions): Promise<ActionReceipt>;
	focus(state: 'in' | 'out'): Promise<ActionReceipt>;
	/** Send raw bytes without key or paste encoding. */
	write(data: Uint8Array): Promise<ActionReceipt>;
}
export interface AsyncProcess {
	status(): ProcessStatus;
	signal(signal: string, target?: 'child' | 'process-group'): Promise<ActionReceipt>;
	waitForExit(options?: ExitOptions): Promise<ProcessStatus>;
}
