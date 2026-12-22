export type { Application, ApplicationIO } from './terminal/application.ts';
export { streams, pty, type TerminalTransport } from './terminal/in-process.ts';
export { openPty, type Pty } from './pty/local.ts';
export { animate, type AnimationOptions, type AnimationFrame } from './animation.ts';
export {
	createEmulator,
	type Emulator,
	type EmulatorExecution,
	createTerminal,
	type InProcessTerminal,
	type InProcessExecution,
	type AppIO,
	launchTerminal,
	type Terminal,
	withTerminal,
} from './async.ts';
export type { IOEvent } from './tracing/io.ts';
export type { EffectionTerminal } from './effection/index.ts';
export { replayTrace, type ReplayResult, type ReplayOptions } from './tracing/replay.ts';
export {
	createRecorder,
	failedRecording,
	failedCapture,
	type CaptureEvidence,
	recordingFor,
	parseRecording,
	replayRecording,
	type Recording,
	type Recorder,
	type RecordingEvent,
	type RecordingRenderer,
	type FrameMark,
	type RecordingFrame,
} from './tracing/recording.ts';

export {
	defineLocator,
	defineScreenLocator,
	regionLocator,
	type RegionLocator,
} from './locators.ts';
export type { Edge, RegionInspection } from './inspection.ts';
export { elapsed, sequence, settled, type Condition, type ConditionState } from './conditions.ts';
export {
	all,
	cursorInside,
	defineMatchers,
	edgeHasStyle,
	textContains,
	textHasStyle,
	type Matcher,
	type MatcherDefinitions,
	type MatchResult,
} from './matchers.ts';
export { textLocator, type ScreenQueries, type TextQueryOptions } from './queries.ts';
export type { WaitFor, WaitForOptions } from './wait-for.ts';
export type { LocatedMouse, MouseTarget, DragOffset, WheelDelta } from './mouse.ts';
export type { AsyncExecution, Capture, CaptureOptions, Frame } from './execution.ts';
export { GhostwrightError } from './errors.ts';
export { isValidKeyName, parseKey } from './keys.ts';
export { styleMatches, cellsMatchStyle, describeColor } from './styles.ts';

export { createGhosttyBackend } from './terminal/ghostty-backend.ts';
export { captureProgram } from './operations.ts';
export type { Observation, ScreenObservation, ExtensionSnapshot } from './observations.ts';
export type {
	ExecutionOperations,
	KeyboardMiddleware,
	KeyboardOperations,
	OperationMiddleware,
	TerminalProgram,
	RecordingProgram,
} from './operations.ts';
export type {
	BackendHistoryRow,
	BackendIdentity,
	BackendOptions,
	BackendUpdate,
	CreateBackend,
	TerminalBackend,
	TerminalEffect,
} from './backend.ts';
export type {
	ActionReceipt,
	ArtifactOptions,
	AsyncGraphicsReader,
	AsyncHistoryReader,
	AsyncKeyboard,
	AsyncProcess,
	AsyncRevisionObserver,
	BackendScreen,
	CellChange,
	CellStyle,
	CleanupOptions,
	ColorQuery,
	CursorSnapshot,
	ExitOptions,
	ExtensionCommit,
	GraphicsOptions,
	HistoryLine,
	HistoryMatch,
	HistoryOptions,
	HistoryQuery,
	HistoryRange,
	HistorySearchOptions,
	HoverOptions,
	KeyName,
	KeyPress,
	KittyGraphicsSnapshot,
	KittyImageSnapshot,
	KittyPlacementSnapshot,
	MouseOptions,
	OscRegistration,
	Point,
	PointerInteraction,
	PointerModifiers,
	PointerShape,
	PointerSnapshot,
	ProcessStatus,
	Rect,
	RegisteredOscMessage,
	RevisionCollection,
	RevisionCollectionOptions,
	RevisionRangeQuery,
	ScreenCell,
	ScreenLine,
	ScreenReader,
	ScreenRevision,
	ScreenSnapshot,
	StyleQuery,
	TerminalColor,
	TerminalExtensionContext,
	TerminalExtensionDefinition,
	TerminalInteraction,
	TerminalLaunchOptions,
	TerminalModes,
	EmulatorOptions,
	TerminalOptions,
	TextLocatorOptions,
	TraceOptions,
	TracePolicy,
	TraceableInputOptions,
	Viewport,
} from './types.ts';
