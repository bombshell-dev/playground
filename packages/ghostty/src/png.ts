import { crc32, deflateSync } from 'node:zlib';

function chunk(tag: string, data: Buffer): Buffer {
	const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(tag), data, Buffer.alloc(4)]);
	bytes.writeUInt32BE(data.length);
	bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
	return bytes;
}

/** Encode the original RGBA bytes without scaling or adding overlays. */
export function png(pixels: Buffer, { width, height }: { width: number; height: number }): Buffer {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	header.set([8, 6], 8);
	const stride = width * 4;
	// PNG filter 0 starts each scanline with a zero byte.
	const scanlines = Buffer.alloc(height * (stride + 1));
	for (let row = 0; row < height; row++) {
		pixels.copy(scanlines, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
	}
	return Buffer.concat([
		Buffer.from('89504e470d0a1a0a', 'hex'),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(scanlines)),
		chunk('IEND', Buffer.alloc(0)),
	]);
}
