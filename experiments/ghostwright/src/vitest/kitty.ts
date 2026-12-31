import { createEmulator, type Emulator } from '../async.ts';
import type { Recording } from '../tracing/recording.ts';
import { validateViewport } from '../profile.ts';
import { presentationFrames } from '../viewer.ts';

/** Read the image bytes at each draw, before later writes replace or delete them. */
export async function kittyLayers(recording: Recording): Promise<(string | null)[]> {
	const { columns, rows, cellWidth, cellHeight } = validateViewport(recording.viewport);
	await using display = await createEmulator({
		viewport: { columns, rows, cellWidth, cellHeight },
	});
	const overlays: (string | null)[] = [];
	let index = 0;
	for (const { eventCount } of presentationFrames(recording)) {
		while (index < eventCount) {
			const event = recording.events[index++];
			if (event.kind === 'output') {
				display.write(Buffer.from(event.base64, 'base64'));
			}
			if (event.kind === 'resize') {
				const next = validateViewport(event.viewport);
				await display.resize({
					columns: next.columns,
					rows: next.rows,
					cellWidth: next.cellWidth,
					cellHeight: next.cellHeight,
				});
			}
		}
		overlays.push(await layerFor(display));
	}
	return overlays;
}

async function layerFor(display: Emulator): Promise<string | null> {
	const { viewport, graphics } = display.screen.current();
	if (!graphics.placements.length) return null;
	const { widthPixels, heightPixels, columns, rows } = viewport;
	const cw = widthPixels / columns;
	const ch = heightPixels / rows;
	const { createCanvas } = await import('@napi-rs/canvas');
	const overlay = createCanvas(widthPixels, heightPixels);
	const layer = overlay.getContext('2d');
	layer.imageSmoothingEnabled = false;
	for (const p of graphics.placements.toSorted((a, b) => a.z - b.z)) {
		const { column, row } = p.viewport;
		if (
			column === undefined ||
			row === undefined ||
			!p.renderedPixels ||
			(p.image?.format !== 'rgb' && p.image?.format !== 'rgba')
		)
			continue;
		const rgb = await display.graphics.copyImageData(p.imageId);
		if (!rgb) continue;
		const bitmap = createCanvas(p.image.width, p.image.height);
		const brush = bitmap.getContext('2d');
		const { width, height } = p.image;
		const pixels = brush.createImageData(width, height);
		const stride = p.image.format === 'rgba' ? 4 : 3;
		for (let i = 0, j = 0; i < rgb.length; i += stride, j += 4) {
			pixels.data[j] = rgb[i];
			pixels.data[j + 1] = rgb[i + 1];
			pixels.data[j + 2] = rgb[i + 2];
			pixels.data[j + 3] = stride === 4 ? rgb[i + 3] : 255;
		}
		brush.putImageData(pixels, 0, 0);
		layer.drawImage(
			bitmap,
			p.source.x,
			p.source.y,
			p.source.width,
			p.source.height,
			column * cw + p.offset.xPixels,
			row * ch + p.offset.yPixels,
			p.renderedPixels.width,
			p.renderedPixels.height,
		);
	}
	return overlay.toBuffer('image/png').toString('base64');
}
