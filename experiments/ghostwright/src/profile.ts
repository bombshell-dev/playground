import {
	artifactRoot,
	PACKAGE_VERSION,
	readManifest,
	readVerifiedAsset,
	verifyHostProtocol,
} from './assets.ts';
import { realpath } from 'node:fs/promises';
// oxlint-disable-next-line no-restricted-imports -- path module needed for path resolution
import { resolve, sep } from 'node:path';
import {
	ReservedEnvironmentError,
	CoordinateRangeError,
	InvalidOptionsError,
	UnsupportedPlatformError,
	AssetIntegrityError,
	DenoPermissionError,
	LaunchError,
} from './errors.ts';
import type { ResolvedViewport, TerminalLaunchOptions, Viewport } from './types.ts';

export const RESERVED_ENVIRONMENT = [
	'TERM',
	'TERMINFO',
	'COLORTERM',
	'TERM_PROGRAM',
	'TERM_PROGRAM_VERSION',
] as const;
let testPtyHostPath: string | undefined;

/** Internal contract-test seam; not exported from the package root. */
export function usePtyHostForTesting(path: string | undefined) {
	const previous = testPtyHostPath;
	testPtyHostPath = path;
	return () => {
		testPtyHostPath = previous;
	};
}
function versionAtLeast(actual: string, required: readonly [number, number]): boolean {
	const [major = 0, minor = 0] = actual.replace(/^v/, '').split('.').map(Number);
	return major > required[0] || (major === required[0] && minor >= required[1]);
}
/** Read runtime identity from the Node-compatible API all supported runtimes provide. */
export function currentRuntime(): { name: 'node' | 'bun' | 'deno'; version: string } {
	if (process.versions.deno) return { name: 'deno', version: process.versions.deno };
	if (process.versions.bun) return { name: 'bun', version: process.versions.bun };
	return { name: 'node', version: process.version };
}

/** Assert the current runtime meets Ghostwright minimum version requirements. */
export function assertSupportedRuntime(): void {
	const runtime = currentRuntime();
	if (runtime.name === 'deno' && !versionAtLeast(runtime.version, [2, 2]))
		throw new LaunchError(`Ghostwright requires Deno 2.2 or newer; found ${runtime.version}`);
	if (runtime.name === 'bun' && !versionAtLeast(runtime.version, [1, 2]))
		throw new LaunchError(`Ghostwright requires Bun 1.2 or newer; found ${runtime.version}`);
	if (runtime.name === 'node' && !versionAtLeast(runtime.version, [22, 0]))
		throw new LaunchError(`Ghostwright requires Node 22 or newer; found ${process.versions.node}`);
}

/** Choose a grid or a pixel area. A resize keeps the previous cell metrics. */
export function normalizeViewport(
	input: Viewport = { columns: 80, rows: 24 },
	previous?: Required<ResolvedViewport>,
): Required<ResolvedViewport> {
	const { columns, rows, widthPixels, heightPixels } = input;
	const cellWidth = input.cellWidth ?? previous?.cellWidth ?? 10;
	const cellHeight = input.cellHeight ?? previous?.cellHeight ?? 20;
	if (columns !== undefined || rows !== undefined) {
		if (widthPixels !== undefined || heightPixels !== undefined)
			throw new InvalidOptionsError('Use either columns and rows or widthPixels and heightPixels');
		if (columns === undefined || rows === undefined)
			throw new InvalidOptionsError('A grid requires both columns and rows');
		return validateViewport({
			columns,
			rows,
			cellWidth,
			cellHeight,
			widthPixels: columns * cellWidth,
			heightPixels: rows * cellHeight,
		});
	}
	if (widthPixels === undefined || heightPixels === undefined)
		throw new InvalidOptionsError('A pixel area requires both widthPixels and heightPixels');
	return validateViewport({
		columns: Math.floor(widthPixels / cellWidth),
		rows: Math.floor(heightPixels / cellHeight),
		widthPixels,
		heightPixels,
		cellWidth,
		cellHeight,
	});
}

/** Backends and saved recordings carry both the grid and the PTY window. */
export function validateViewport(viewport: ResolvedViewport): Required<ResolvedViewport> {
	const { columns, rows, widthPixels, heightPixels } = viewport;
	const cellWidth = viewport.cellWidth ?? Math.floor(widthPixels / columns);
	const cellHeight = viewport.cellHeight ?? Math.floor(heightPixels / rows);
	if (!validDimension(columns) || !validDimension(rows))
		throw new CoordinateRangeError(`Invalid viewport ${columns}x${rows}`);
	if (
		!validDimension(widthPixels) ||
		!validDimension(heightPixels) ||
		!validDimension(cellWidth) ||
		!validDimension(cellHeight) ||
		columns * cellWidth > widthPixels ||
		rows * cellHeight > heightPixels
	)
		throw new CoordinateRangeError(
			`Invalid pixel viewport ${widthPixels}x${heightPixels} for ${cellWidth}x${cellHeight} cells`,
		);
	return { columns, rows, widthPixels, heightPixels, cellWidth, cellHeight };
}

function validDimension(value: number): boolean {
	return Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** Build the environment object with ghostwright terminal profile variables. */
export function profileEnvironment(
	explicit: Readonly<Record<string, string>> | undefined,
	terminfo: string,
): Record<string, string> {
	const bad = RESERVED_ENVIRONMENT.filter((k) => Object.hasOwn(explicit ?? {}, k));
	if (bad.length)
		throw new ReservedEnvironmentError(
			`Terminal profile variables cannot be overridden: ${bad.join(', ')}`,
		);
	const inherited: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) inherited[key] = value;
	}
	return {
		...inherited,
		...explicit,
		TERM: 'xterm-ghostty',
		TERMINFO: terminfo,
		COLORTERM: 'truecolor',
		TERM_PROGRAM: 'ghostwright',
		TERM_PROGRAM_VERSION: PACKAGE_VERSION,
	};
}
/** Return the platform key for the current or specified OS/arch. */
export function target(os = process.platform, arch = process.arch): string {
	const key = `${os}-${arch}`;
	const supported = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
	if (!supported.includes(key))
		throw new UnsupportedPlatformError(
			`Unsupported platform ${key}; supported platforms: ${supported.join(', ')}`,
		);
	return key;
}
/** Resolve and validate all required runtime assets. */
export async function resolveAssets(
	_options?: TerminalLaunchOptions,
): Promise<{ root: string; host: string; terminfo: string; wasm: string }> {
	const terminfoPath =
		process.platform === 'darwin' ? 'terminfo/78/xterm-ghostty' : 'terminfo/x/xterm-ghostty';
	const root = artifactRoot,
		bundledHost = resolve(root, `pty-host-${target()}`),
		host = testPtyHostPath ?? bundledHost,
		terminfo = resolve(root, 'terminfo');
	try {
		const rr = await realpath(root),
			rh = await realpath(host),
			wasm = await realpath(resolve(root, 'ghostty-vt.wasm')),
			terminfoEntry = await realpath(resolve(root, terminfoPath));
		for (const path of [wasm, terminfoEntry, ...(testPtyHostPath ? [] : [rh])])
			if (path !== rr && !path.startsWith(rr + sep))
				throw new AssetIntegrityError(`Runtime asset resolves outside artifact directory: ${path}`);
		const lock = await readManifest();
		for (const { path, key } of [
			...(testPtyHostPath ? [] : [{ path: rh, key: `artifacts/${rh.split(sep).at(-1)}` }]),
			{ path: wasm, key: 'artifacts/ghostty-vt.wasm' },
			{
				path: terminfoEntry,
				key: `artifacts/${terminfoPath}`,
			},
		]) {
			const bytes = await readVerifiedAsset(path, lock.artifacts[key]?.sha256);
			if (path === rh) verifyHostProtocol(bytes);
		}
		return { root: rr, host: rh, terminfo, wasm };
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT')
			throw new AssetIntegrityError(
				`Missing Ghostwright artifact for ${target()}: ${(cause as NodeJS.ErrnoException).path}. Install a package built for this platform or run \`bun run setup\` in a source checkout.`,
				{ cause },
			);
		if ('Deno' in globalThis && !(cause instanceof AssetIntegrityError))
			throw new DenoPermissionError(
				`Deno cannot read Ghostwright artifacts. Retry with --allow-read=${root} --allow-run=${host}`,
				{ cause },
			);
		throw cause;
	}
}
