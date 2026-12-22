import { createHash } from 'node:crypto';
import { access, constants, lstat, readdir, readFile } from 'node:fs/promises';
import { pointerShapes } from '../src/terminal/pointer.ts';
import { PROTOCOL_MARKER, PROTOCOL_VERSION } from '../src/pty/protocol.ts';
import { terminfoEntries } from '../src/assets.ts';
import { GhostwrightError } from '../src/errors.ts';

// Packaging can refresh a checksum for a mislabeled binary. Check the executable
// header independently before accepting a host for another platform.
function hostTarget(bytes: Buffer): string | undefined {
	if (bytes.length < 20) return;
	// Little-endian 64-bit ELF. e_machine is EM_X86_64 or EM_AARCH64.
	if (bytes.readUInt32BE(0) === 0x7f454c46 && bytes[4] === 2 && bytes[5] === 1) {
		const machine = bytes.readUInt16LE(18);
		if (machine === 62) return 'linux-x64';
		if (machine === 183) return 'linux-arm64';
	}
	// Thin 64-bit Mach-O executables carry CPU_TYPE_X86_64 or CPU_TYPE_ARM64.
	if (bytes.readUInt32LE(0) === 0xfeedfacf && bytes.readUInt32LE(12) === 2) {
		const cpu = bytes.readUInt32LE(4);
		if (cpu === 0x01000007) return 'darwin-x64';
		if (cpu === 0x0100000c) return 'darwin-arm64';
	}
}

const root = new URL('..', import.meta.url),
	lock = JSON.parse(await readFile(new URL('ghostty.lock.json', root), 'utf8'));
if (lock.protocolVersion !== PROTOCOL_VERSION || lock.bindingVersion !== 3)
	throw new GhostwrightError({
		code: 'GW_VERSION_MISMATCH',
		message: 'protocol or binding version mismatch',
	});
// A local build needs one host. Publication requires every declared target.
const release = process.argv.includes('--release');
const targets: string[] = lock.targets;
const hosts = targets.map((target) => `artifacts/pty-host-${target}`);
const required = new Set([
	'artifacts/ghostty-vt.wasm',
	...terminfoEntries.map((name) => `artifacts/${name}`),
	...(release ? hosts : [`artifacts/pty-host-${process.platform}-${process.arch}`]),
]);
const absent: string[] = [];
const problems: string[] = [];
for (const name of await readdir(new URL('artifacts/', root))) {
	if (name.startsWith('pty-host-') && !hosts.includes(`artifacts/${name}`))
		problems.push(`Unexpected PTY host: ${name}`);
}
let verified = 0;
for (const path of new Set([...required, ...hosts, ...Object.keys(lock.artifacts)])) {
	const url = new URL(path, root);
	let contents: Buffer;
	try {
		contents = await readFile(url);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		if (required.has(path) || release) problems.push(`Missing ${path}`);
		else absent.push(path);
		continue;
	}
	if (!(await lstat(url)).isFile()) problems.push(`${path} must be a regular file for npm pack`);
	const expected = lock.artifacts[path]?.sha256;
	const actual = createHash('sha256').update(contents).digest('hex');
	if (!expected) problems.push(`Missing checksum for ${path}`);
	else if (actual !== expected)
		problems.push(`${path}: checksum mismatch (expected ${expected}, got ${actual})`);
	if (hosts.includes(path)) {
		await access(url, constants.X_OK);
		const target = hostTarget(contents);
		if (path !== `artifacts/pty-host-${target}`)
			problems.push(
				`${path}: expected a matching host, found ${target ?? 'an unknown executable format'}`,
			);
		if (!contents.includes(PROTOCOL_MARKER))
			problems.push(`${path}: protocol marker mismatch. Rebuild the host with bun run setup.`);
	}
	verified++;
}
if (problems.length)
	throw new GhostwrightError({
		code: 'GW_ARTIFACT_VERIFICATION',
		message: problems.join('\n'),
	});
const wasmBytes = await readFile(new URL('artifacts/ghostty-vt.wasm', root)),
	wasm = await WebAssembly.compile(wasmBytes),
	exports = new Set(WebAssembly.Module.exports(wasm).map((x) => x.name));
for (const name of lock.requiredWasmExports)
	if (!exports.has(name))
		throw new GhostwrightError({
			code: 'GW_MISSING_WASM_EXPORT',
			message: `ghostty-vt.wasm: missing export ${name}`,
		});
const instance = await WebAssembly.instantiate(wasm, { env: { log() {} } }),
	wasmExports = instance.exports as Record<string, any>,
	pointer = wasmExports.ghostty_type_json(),
	bytes = new Uint8Array((wasmExports.memory as WebAssembly.Memory).buffer);
let end = pointer;
while (end < bytes.length && bytes[end] !== 0) end++;
const {
	schema,
	abi,
	types: layouts,
} = JSON.parse(new TextDecoder().decode(bytes.subarray(pointer, end)));
if (schema !== 1 || abi?.pointer_size !== 4 || !layouts)
	throw new GhostwrightError({
		code: 'GW_ABI_MISMATCH',
		message: 'Expected the wasm32 ABI manifest',
	});
for (const [type, entries] of Object.entries(lock.abi.enumValues)) {
	for (const [name, value] of Object.entries(entries as Record<string, number>)) {
		if (layouts[type]?.values?.[name] !== value)
			throw new GhostwrightError({
				code: 'GW_ABI_MISMATCH',
				message: `ghostty-vt.wasm: unexpected ${type}.${name}`,
			});
	}
}
const shapes = layouts.GhosttyMouseShape.values;
for (const [name, value] of Object.entries(shapes)) {
	if (name === 'MAX_VALUE') continue;
	if (typeof value !== 'number' || pointerShapes[value] !== name.toLowerCase().replaceAll('_', '-'))
		throw new GhostwrightError({
			code: 'GW_ABI_MISMATCH',
			message: `ghostty-vt.wasm: unexpected mouse pointer shape ${name}`,
		});
}
const version = wasmExports.ghostty_wasm_alloc(8);
try {
	if (wasmExports.ghostty_build_info(layouts.GhosttyBuildInfo.values.VERSION_STRING, version) !== 0)
		throw new GhostwrightError({
			code: 'GW_VERSION_MISMATCH',
			message: 'Cannot read libghostty-vt version',
		});
	const view = new DataView(wasmExports.memory.buffer);
	const start = view.getUint32(version, true);
	const length = view.getUint32(version + 4, true);
	const actual = new TextDecoder().decode(new Uint8Array(view.buffer, start, length));
	if (actual !== lock.ghostty.version)
		throw new GhostwrightError({
			code: 'GW_VERSION_MISMATCH',
			message: `Expected libghostty-vt ${lock.ghostty.version}, got ${actual}`,
		});
} finally {
	wasmExports.ghostty_wasm_free(version, 8);
}
for (const [name, size] of Object.entries(lock.abi.structSizes))
	if (layouts[name]?.size !== size)
		throw new GhostwrightError({
			code: 'GW_ABI_MISMATCH',
			message: `ghostty-vt.wasm: ${name} size mismatch (expected ${size}, got ${layouts[name]?.size})`,
		});
if (lock.graphics?.kittyGraphics) {
	const out = wasmExports.ghostty_wasm_alloc(1);
	try {
		if (
			wasmExports.ghostty_build_info(layouts.GhosttyBuildInfo.values.KITTY_GRAPHICS, out) !== 0 ||
			new Uint8Array(wasmExports.memory.buffer)[out] === 0
		)
			throw new GhostwrightError({
				code: 'GW_KITTY_GRAPHICS',
				message: 'ghostty-vt.wasm: Kitty graphics capability is absent',
			});
	} finally {
		wasmExports.ghostty_wasm_free(out, 1);
	}
}
console.info(
	`verified ${verified} Ghostwright artifacts and ${Object.keys(lock.abi.structSizes).length} ABI layouts${
		absent.length ? `; skipped ${absent.length} not built here (${absent.join(', ')})` : ''
	}`,
);
