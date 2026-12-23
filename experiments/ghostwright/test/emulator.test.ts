import { expect, test } from 'bun:test';
import { CoordinateRangeError } from '../src/errors.ts';
import {
	createEmulator,
	parseRecording,
	replayRecording,
	type EmulatorExecution,
} from '../src/index.ts';

test('a renderer can inspect the styled cell immediately after writing bytes', async () => {
	await using emulator = await createEmulator({ viewport: { columns: 8, rows: 2 } });
	emulator.write('\x1b[1m');
	emulator.write(new TextEncoder().encode('Save'));
	expect(emulator.screen.getByText('Save', { style: { bold: true } }).text()).toBe('Save');
	expect('appIO' in emulator).toBe(false);
	expect('keyboard' in emulator).toBe(false);
});

test('cell and region keep the draw they inspected', async () => {
	await using emulator = await createEmulator({ viewport: { columns: 6, rows: 2 } });
	const { screen, write } = emulator;
	write('Top\r\nSave');
	const bounds = { column: 0, row: 1, width: 4, height: 1 };
	const button = screen.region(bounds);
	const letter = screen.cell(2, 1);
	expect(letter.bounds).toEqual({ column: 2, row: 1, width: 1, height: 1 });
	expect(letter.cells()[0]).toBe(screen.getCell({ column: 2, row: 1 }));
	expect(Object.isFrozen(letter)).toBe(true);
	expect(Object.isFrozen(button)).toBe(true);

	write('\rQuit');
	expect(button.text()).toBe('Save');
	expect(letter.text()).toBe('v');
	expect(screen.region(bounds).text()).toBe('Quit');
	expect(screen.cell(2, 1).text()).toBe('i');
});

test('inspection clips visible cells but preserves the requested bounds', async () => {
	await using emulator = await createEmulator({ viewport: { columns: 4, rows: 2 } });
	const { screen } = emulator;
	emulator.write('ABCD\r\nEFGH');
	const bounds = { column: -1, row: 1, width: 3, height: 2 };
	const corner = screen.region(bounds);
	expect(corner.bounds).toEqual(bounds);
	expect(corner.visibleBounds).toEqual({ column: 0, row: 1, width: 2, height: 1 });
	expect(corner.text()).toBe('EF');
	expect(corner.edge('left').cells()).toEqual([]);

	for (const outside of [screen.cell(4, 0), screen.region({ ...bounds, row: -3 })]) {
		expect(outside.visibleBounds).toBeUndefined();
		expect(outside.cells()).toEqual([]);
		expect(outside.text()).toBe('');
	}
	expect(() => screen.getCell({ column: 4, row: 0 })).toThrow(CoordinateRangeError);
	expect(() => screen.cell(0.5, 0)).toThrow(CoordinateRangeError);
	expect(() => screen.region({ ...bounds, height: -1 })).toThrow(CoordinateRangeError);
});

test('resize and redraw replay without an application to answer VT queries', async () => {
	await using emulator = await createEmulator();
	const clip = await emulator.capture(async ({ frame, resize }) => {
		await frame(0, ({ write }) => write('Ready\x1b[6n'));
		await frame(16, async ({ write }) => {
			await resize({ columns: 12, rows: 2 });
			write('\rSaved');
		});
	});
	const events = await Array.fromAsync(replayRecording(clip.recording));
	expect(events.at(-1)?.screen.lines).toEqual(emulator.screen.current().lines);
	expect(emulator.screen.getByText('Saved').text()).toBe('Saved');
	expect(emulator.screen.current().viewport.columns).toBe(12);
});

test('a three-by-two Kitty placement scales with the cell size', async () => {
	// Kitty 0.41.1 with 11.5 pt DejaVu Sans Mono at 96 and 144 DPI on Linux.
	const grid = { columns: 12, rows: 7 };
	await using emulator = await createEmulator({
		viewport: { ...grid, cellWidth: 9, cellHeight: 19 },
	});
	const { screen } = emulator;
	emulator.write('\x1b_Ga=T,f=24,s=1,v=1,i=1,c=3,r=2;/wAA\x1b\\');
	expect(screen.current().graphics.placements[0]?.renderedPixels).toEqual({
		width: 27,
		height: 38,
	});

	await emulator.resize({ ...grid, cellWidth: 14, cellHeight: 28 });
	expect(screen.current().graphics.placements[0]?.renderedPixels).toEqual({
		width: 42,
		height: 56,
	});

	await emulator.resize({ columns: 20, rows: 10 });
	expect(screen.current().graphics.placements[0]?.renderedPixels).toEqual({
		width: 42,
		height: 56,
	});
});

test('queued resizes inherit each omitted cell dimension from the preceding resize', async () => {
	await using emulator = await createEmulator();
	const clip = await emulator.capture(async ({ resize }) => {
		const first = resize({ columns: 12, rows: 7, cellWidth: 9, cellHeight: 19 });
		const second = resize({ widthPixels: 180, heightPixels: 210, cellHeight: 21 });
		await Promise.all([first, second]);
	});
	const expected = {
		columns: 20,
		rows: 10,
		widthPixels: 180,
		heightPixels: 210,
		cellWidth: 9,
		cellHeight: 21,
	};
	expect(emulator.screen.current().viewport).toEqual(expected);
	const events = await Array.fromAsync(replayRecording(clip.recording));
	expect(events.at(-1)?.screen.viewport).toEqual(expected);
});

test('a pixel viewport fits only whole cells, including after replay', async () => {
	await using emulator = await createEmulator({
		viewport: { widthPixels: 29, heightPixels: 39 },
	});
	const clip = await emulator.capture(({ write }) => write('ok'));
	const expected = {
		columns: 2,
		rows: 1,
		widthPixels: 29,
		heightPixels: 39,
		cellWidth: 10,
		cellHeight: 20,
	};
	expect(emulator.screen.current().viewport).toEqual(expected);
	const saved = parseRecording(JSON.stringify(clip.recording));
	const frames = await Array.fromAsync(replayRecording(saved));
	expect(frames.at(-1)?.screen.viewport).toEqual(expected);

	await emulator.resize({ columns: 3, rows: 2 });
	expect(emulator.screen.current().viewport).toMatchObject({ widthPixels: 30, heightPixels: 40 });
});

test('cell dimensions must be whole pixels and fit in a PTY window', async () => {
	const grid = { columns: 12, rows: 7 };
	await expect(createEmulator({ viewport: { ...grid, cellWidth: 9.5 } })).rejects.toMatchObject({
		code: 'GW_COORDINATE_RANGE',
	});
	await using emulator = await createEmulator();
	await expect(emulator.resize({ ...grid, cellHeight: 0 })).rejects.toMatchObject({
		code: 'GW_COORDINATE_RANGE',
	});
	await expect(emulator.resize({ ...grid, cellWidth: 6000 })).rejects.toMatchObject({
		code: 'GW_COORDINATE_RANGE',
	});
});

test('a pixel viewport must fit at least one complete cell', async () => {
	await expect(
		createEmulator({ viewport: { widthPixels: 9, heightPixels: 40 } }),
	).rejects.toMatchObject({ code: 'GW_COORDINATE_RANGE' });
	await using emulator = await createEmulator();
	await expect(emulator.resize({ widthPixels: 40, heightPixels: 19 })).rejects.toMatchObject({
		code: 'GW_COORDINATE_RANGE',
	});
});

test('a scoped writer expires when its capture finishes', async () => {
	await using emulator = await createEmulator();
	const clip = await emulator.capture(({ write }: EmulatorExecution) => write);
	expect(() => clip.value('Late')).toThrow();
	emulator.write('Still open');
	await emulator.close();
	expect(() => emulator.write('Closed')).toThrow();
});
