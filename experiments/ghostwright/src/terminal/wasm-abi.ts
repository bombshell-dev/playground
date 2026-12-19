import type ghosttyLock from '../../ghostty.lock.json';

// This VT ABI passes numeric pointers and scalar values, never JS objects.
type Fn = (...args: (number | bigint)[]) => number;
export type Exports = Record<`ghostty_${string}`, Fn> & {
	memory: WebAssembly.Memory;
	__indirect_function_table: WebAssembly.Table;
};
type AbiEnums = typeof ghosttyLock.abi.enumValues;
export type LayoutMap = { [Name in keyof AbiEnums]: { values: AbiEnums[Name] } } & Record<
	string,
	{
		size: number;
		fields: Record<string, { offset: number; size: number; type: string }>;
	}
>;
const encoder = new TextEncoder();
function unsignedLeb(value: number): number[] {
	const bytes: number[] = [];
	do {
		let byte = value & 0x7f;
		value >>>= 7;
		if (value) byte |= 0x80;
		bytes.push(byte);
	} while (value);
	return bytes;
}
/** Adapt a JS callback to a callable function in the WASM table. */
export function callbackModule(parameterCount: number, returnsInt = false): WebAssembly.Module {
	const section = (id: number, payload: number[]): number[] => [
			id,
			...unsignedLeb(payload.length),
			...payload,
		],
		name = (value: string): number[] => {
			const bytes = [...encoder.encode(value)];
			return [...unsignedLeb(bytes.length), ...bytes];
		},
		type = [
			1,
			0x60,
			...unsignedLeb(parameterCount),
			...Array.from({ length: parameterCount }, () => 0x7f),
			returnsInt ? 1 : 0,
			...(returnsInt ? [0x7f] : []),
		],
		imported = [1, ...name('env'), ...name('callback'), 0, 0],
		exported = [1, ...name('callback'), 0, 0];
	return new WebAssembly.Module(
		Uint8Array.from([
			0x00,
			0x61,
			0x73,
			0x6d,
			0x01,
			0x00,
			0x00,
			0x00,
			...section(1, type),
			...section(2, imported),
			...section(7, exported),
		]),
	);
}

/** Freeze decoded values while leaving detached byte buffers writable. */
export function freeze<T>(value: T): T {
	// Typed arrays are mutable buffers by design and cannot be frozen when nonempty.
	if (ArrayBuffer.isView(value)) return value;
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const v of Object.values(value)) freeze(v);
	}
	return value;
}
