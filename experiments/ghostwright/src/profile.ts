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
	UnsupportedPlatformError,
	AssetIntegrityError,
	DenoPermissionError,
	LaunchError,
} from './errors.ts';
import type { TerminalLaunchOptions, Viewport } from './types.ts';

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
/** Normalize a partial viewport to required dimensions with defaults. */
export function normalizeViewport(input?: Viewport): Required<Viewport> {
	const columns = input?.columns ?? 80,
		rows = input?.rows ?? 24;
	if (
		!Number.isInteger(columns) ||
		!Number.isInteger(rows) ||
		columns <= 0 ||
		rows <= 0 ||
		columns > 65535 ||
		rows > 65535
	)
		throw new CoordinateRangeError(`Invalid viewport ${columns}x${rows}`);
	const widthPixels = input?.widthPixels ?? columns * 10,
		heightPixels = input?.heightPixels ?? rows * 20;
	if (
		!Number.isInteger(widthPixels) ||
		!Number.isInteger(heightPixels) ||
		widthPixels <= 0 ||
		heightPixels <= 0 ||
		widthPixels > 65535 ||
		heightPixels > 65535
	)
		throw new CoordinateRangeError(`Invalid pixel viewport ${widthPixels}x${heightPixels}`);
	return { columns, rows, widthPixels, heightPixels };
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
