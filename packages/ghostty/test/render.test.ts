import { expect, test } from 'vitest';
import { png } from '../src/png.ts';
import { inflateSync } from 'node:zlib';

test('encodes RGBA rows without resampling the terminal', () => {
	const pixels = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]);
	const image = png(pixels, { width: 1, height: 2 });
	expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
	expect(image.readUInt32BE(16)).toBe(1);
	expect(image.readUInt32BE(20)).toBe(2);
	const rows = inflateSync(image.subarray(41, 41 + image.readUInt32BE(33)));
	expect([...rows]).toEqual([0, 255, 0, 0, 255, 0, 0, 0, 255, 255]);
});
