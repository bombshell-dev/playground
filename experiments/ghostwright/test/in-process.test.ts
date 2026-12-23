import { expect, test } from 'bun:test';
import {
	createTerminal,
	streams,
	defineScreenLocator,
	launchTerminal,
	textLocator,
	textContains,
	type InProcessExecution,
	type RegionLocator,
	GhostwrightError,
	type TerminalInteraction,
} from '../src/index.ts';

test('isolated streams buffer early input and deliver terminal replies asynchronously', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	await using other = await createTerminal({ transport: streams() });
	expect('process' in terminal).toBe(false);
	const { appIO, keyboard, screen, waitFor } = terminal;
	appIO.input.resume();
	expect((await keyboard.type('a')).bytesWritten).toBe(1);
	const chunks: Buffer[] = [];
	appIO.input.on('data', (chunk: Buffer) => chunks.push(chunk));
	appIO.output.write('Ready\x1b[6n');
	expect(Buffer.concat(chunks).toString()).not.toContain('\x1b');
	await waitFor(() => expect(Buffer.concat(chunks).toString()).toBe('a\x1b[1;6R'));
	expect(screen.getByText('Ready').text()).toBe('Ready');
	expect(other.screen.queryByText('Ready')).toBeNull();
	expect(other.appIO.input.readableLength).toBe(0);
});

test('typing UTF-8 around an arrow key preserves the exact input bytes', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { appIO, keyboard } = terminal;
	await keyboard.type('a2文🌈');
	await keyboard.press('ArrowLeft');
	await keyboard.type('b');
	expect(appIO.input.read()).toEqual(Buffer.from('a2文🌈\x1b[Db'));
});

test('the application sees resize after the emulator and can redraw immediately', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 20, rows: 4 },
	});
	const { appIO, screen } = terminal;
	expect(appIO.output.getWindowSize()).toEqual([20, 4]);
	appIO.output.once('resize', () => {
		expect(screen.current().viewport.columns).toBe(28);
		appIO.output.write(appIO.output.getWindowSize().join('x'));
	});
	await terminal.resize({ columns: 28, rows: 6 });
	expect(screen.getByText('28x6').text()).toBe('28x6');
});

test('a pixel change emits resize once even if the grid stays the same', async () => {
	const area = { widthPixels: 110, heightPixels: 134 };
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { ...area, cellWidth: 9, cellHeight: 19 },
	});
	let changes = 0;
	terminal.appIO.output.on('resize', () => changes++);
	await terminal.resize(area);
	expect(changes).toBe(0);
	await terminal.resize({ ...area, widthPixels: 111 });
	expect(changes).toBe(1);
	expect(terminal.screen.current().viewport.heightPixels).toBe(134);
});

test('capture subscribes before local input, retains intermediate output and releases the child', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { input, output } = terminal.appIO;
	input.on('data', () => {
		output.write('\rSaving');
		output.write('\rSaved ');
	});
	output.write('Ready');
	let child!: InProcessExecution;
	const saved = textLocator('Saved');
	const recording = await terminal.capture(
		{ until: saved.satisfies(textContains('Saved')) },
		async (scope) => {
			child = scope;
			expect('process' in scope).toBe(false);
			await scope.keyboard.press('Enter');
		},
	);
	expect(child.signal.aborted).toBe(true);
	await expect(child.mouse.wheel({ column: 0, row: 0 }, { deltaRows: 1 })).rejects.toThrow();
	expect(recording.baseline.screen.lines[0]!.text.trim()).toBe('Ready');
	expect(recording.observations.map((o) => o.screen.lines[0]!.text.trim())).toEqual([
		'Saving',
		'Saved',
	]);
	expect(terminal.screen.getBy(saved).text()).toBe('Saved');
});

test('wheel and click resolve the target again and respect application mouse reporting', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { appIO, mouse, waitFor } = terminal;
	const chunks: Buffer[] = [];
	appIO.input.on('data', (bytes: Buffer) => chunks.push(bytes));
	const list = textLocator('List');
	appIO.output.write('List');
	expect((await mouse.wheel(list, { deltaRows: 1 })).bytesWritten).toBe(0);
	appIO.output.write('\x1b[?1000h\x1b[?1006h');
	await mouse.wheel(list, { deltaRows: -2 });
	appIO.output.write('\x1b[2J\x1b[3;5HList');
	await mouse.wheel(list, { deltaColumns: 1 });
	await mouse.wheel({ column: 0, row: 1 }, { deltaRows: 1 });
	await mouse.click(list);
	await waitFor(() =>
		expect(Buffer.concat(chunks).toString()).toBe(
			'\x1b[<64;2;1M\x1b[<64;2;1M\x1b[<67;6;3M\x1b[<65;1;2M\x1b[<0;6;3M\x1b[<0;6;3m',
		),
	);
});

test('mouse targets the center of visible cells, keeping explicit points exact', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 8, rows: 4 },
	});
	const { appIO, mouse } = terminal;
	appIO.output.write('\x1b[?1002h\x1b[?1006h');
	const box = { column: 1, row: 0, width: 4, height: 3 };
	await mouse.click(box);
	expect(appIO.input.read().toString()).toBe('\x1b[<0;3;2M\x1b[<0;3;2m');
	await mouse.click({ column: box.column, row: box.row });
	expect(appIO.input.read().toString()).toBe('\x1b[<0;2;1M\x1b[<0;2;1m');

	const edge = { column: 5, row: -1, width: 8, height: 5 };
	await mouse.drag(box, edge);
	expect(appIO.input.read().toString()).toBe('\x1b[<0;3;2M\x1b[<32;7;2M\x1b[<0;7;2m');
	await mouse.wheel(edge, { deltaRows: 1 });
	expect(appIO.input.read().toString()).toBe('\x1b[<65;7;2M');
});

test('a rectangle can become visible after resize, without moving the requested bounds', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 4, rows: 2 },
	});
	const { appIO, mouse } = terminal;
	appIO.output.write('\x1b[?1000h\x1b[?1006h');
	const bounds = { column: 4, row: 0, width: 5, height: 1 };
	const click = mouse.click(bounds);
	bounds.column = 0;
	await terminal.resize({ columns: 7, rows: 2 });
	await click;
	expect(appIO.input.read().toString()).toBe('\x1b[<0;6;1M\x1b[<0;6;1m');
});

test('empty and invalid rectangles fail before drag sends button-down', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { appIO, mouse } = terminal;
	appIO.output.write('\x1b[?1002h\x1b[?1006h');
	const start = { column: 0, row: 0 };
	for (const width of [0, -1, 1.5]) {
		await expect(mouse.drag(start, { ...start, width, height: 1 })).rejects.toMatchObject({
			code: 'GW_COORDINATE_RANGE',
		});
	}
	expect(appIO.input.readableLength).toBe(0);
});

test('size replies exclude spare pixels outside the text grid', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { widthPixels: 110, heightPixels: 134, cellWidth: 9, cellHeight: 19 },
	});
	const { input, output } = terminal.appIO;
	let replies = '';
	input.on('data', (bytes) => (replies += bytes.toString()));
	output.write('\x1b[16t\x1b[14t');
	await terminal.waitFor(() => expect(replies).toBe('\x1b[6;19;9t\x1b[4;133;108t'));
});

test('pixel mouse reports follow the center of the target cell across resizes', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 12, rows: 7, cellWidth: 9, cellHeight: 19 },
	});
	const { input, output } = terminal.appIO;
	const point = { column: 2, row: 1 };
	output.write('\x1b[?1000h\x1b[?1016h');
	await terminal.mouse.down(point);
	expect(input.read().toString()).toBe('\x1b[<0;23;29M');

	await terminal.resize({ columns: 12, rows: 7, cellWidth: 12, cellHeight: 18 });
	await terminal.mouse.up(point);
	expect(input.read().toString()).toBe('\x1b[<0;30;27m');

	output.write('\x1b[?1006h');
	await terminal.mouse.down(point);
	expect(input.read().toString()).toBe('\x1b[<0;3;2M');
});

test('a one-pixel cell targets its only pixel, including the last cell', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { widthPixels: 4, heightPixels: 2, cellWidth: 1, cellHeight: 1 },
	});
	const { input, output } = terminal.appIO;
	output.write('\x1b[?1000h\x1b[?1016h');
	await terminal.mouse.down({ column: 0, row: 0 });
	await terminal.mouse.up({ column: 3, row: 1 });
	expect(input.read().toString()).toBe('\x1b[<0;0;0M\x1b[<0;3;1m');
});

test('in-band size reports use the same whole cells when the grid grows', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { widthPixels: 110, heightPixels: 134, cellWidth: 9, cellHeight: 19 },
	});
	const { input, output } = terminal.appIO;
	let replies = '';
	input.on('data', (bytes) => (replies += bytes.toString()));
	output.write('\x1b[?2048h');
	await terminal.resize({ columns: 20, rows: 10 });
	await terminal.waitFor(() => expect(replies).toBe('\x1b[48;7;12;133;108t\x1b[48;10;20;190;180t'));
});

test('drag fixes both visible endpoints before the application redraws on button-down', async () => {
	const events: string[] = [];
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'redraw',
				setup(context) {
					context.onAction((event) => {
						events.push(event.kind);
						if (event.kind === 'down') terminal.appIO.output.write('\x1b[2J');
					});
				},
			},
		],
	});
	const cell = (label: string): RegionLocator =>
		defineScreenLocator(label, (screen) => {
			events.push(label);
			const column = screen.lines[0]!.text.indexOf(label);
			return column < 0 ? [] : [{ column, row: 0, width: label.length, height: 1 }];
		});
	terminal.appIO.output.write('\x1b[?1002h\x1b[?1006hstart   end');
	await terminal.mouse.drag(cell('start'), cell('end'));
	expect(events).toEqual(['start', 'end', 'down', 'move', 'up']);
	expect(terminal.appIO.input.read().toString()).toBe('\x1b[<0;3;1M\x1b[<32;10;1M\x1b[<0;10;1m');
});

test('ambiguous drag destinations and zero wheel deltas leave the mouse untouched', async () => {
	const events: string[] = [];
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'events',
				setup(context) {
					context.onAction((event) => events.push(event.kind));
				},
			},
		],
	});
	terminal.appIO.output.write('start end end');
	await expect(terminal.mouse.drag(textLocator('start'), textLocator('end'))).rejects.toThrow();
	await expect(
		terminal.mouse.wheel({ column: 0, row: 0 }, { deltaColumns: 0, deltaRows: 0 }),
	).rejects.toMatchObject({ code: 'GW_COORDINATE_RANGE' });
	expect(events).toEqual([]);
	await terminal.close();
	await expect(terminal.mouse.wheel({ column: 0, row: 0 }, { deltaRows: 1 })).rejects.toThrow();
});

test('a failed button-down does not turn subsequent hover into drag motion', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'reject-down',
				setup(context) {
					context.onAction((event) => {
						if (event.kind === 'down')
							throw new GhostwrightError({ code: 'TEST_DOWN', message: 'rejected down' });
					});
				},
			},
		],
	});
	terminal.appIO.output.write('\x1b[?1002h\x1b[?1006h');
	await expect(terminal.mouse.down({ column: 1, row: 1 })).rejects.toThrow('rejected down');
	expect((await terminal.mouse.hover({ column: 2, row: 1 })).bytesWritten).toBe(0);
	expect(terminal.appIO.input.read()).toBeNull();
});

test('a drag releases the button after a rejected move and preserves the original error', async () => {
	const events: string[] = [];
	await using terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'reject-move',
				setup(context) {
					context.onAction((event) => {
						events.push(event.kind);
						if (event.kind === 'move')
							throw new GhostwrightError({ code: 'TEST_MOVE', message: 'rejected move' });
					});
				},
			},
		],
	});
	terminal.appIO.output.write('\x1b[?1002h\x1b[?1006h');
	await expect(terminal.mouse.drag({ column: 0, row: 0 }, { column: 1, row: 1 })).rejects.toThrow(
		'rejected move',
	);
	expect(events).toEqual(['down', 'move', 'up']);
	expect(terminal.appIO.input.read().toString()).toBe('\x1b[<0;1;1M\x1b[<0;1;1m');
});

test('PTY wheel resolves a locator before sending a scroll report', async () => {
	await using terminal = await launchTerminal({
		command: process.execPath,
		args: [
			'-e',
			String.raw`
			process.stdin.setRawMode(true);
			process.stdin.on('data', bytes => process.stdout.write(Buffer.from(bytes).toString('hex')));
			process.stdout.write('\x1b[?1000h\x1b[?1006hList');
		`,
		],
		trace: 'off',
	});
	await terminal.mouse.wheel(textLocator('List'), { deltaRows: 1 });
	await terminal.screen.findByText(Buffer.from('\x1b[<65;2;1M').toString('hex'));
});

test('disposal cancels waits, joins the application and records restoration before cleanup', async () => {
	const frames: string[] = [];
	const actions: TerminalInteraction[] = [];
	const terminal = await createTerminal({
		transport: streams(),
		extensions: [
			{
				id: 'recorder',
				setup(context) {
					context.onFrame((screen) => frames.push(screen.lines[0]!.text.trim()));
					context.onAction((action) => actions.push(action));
					return () => {
						frames.push('closed');
					};
				},
			},
		],
	});
	const { appIO, keyboard } = terminal;
	terminal.run(async () => {
		appIO.output.write('Ready');
		await new Promise<void>((resolve) =>
			appIO.signal.addEventListener('abort', () => resolve(), { once: true }),
		);
		appIO.output.write('\rRestored');
	});
	await terminal.screen.findByText('Ready');
	await keyboard.type('abc');
	await keyboard.paste('private', { trace: 'redact' });
	const pending = terminal.screen.findByText('Never').catch((cause) => cause);
	await Promise.all([terminal.close(), terminal[Symbol.asyncDispose]()]);
	expect(await pending).toMatchObject({ code: 'GW_SESSION_CLOSED' });
	expect(frames).toEqual(['Ready', 'Restored', 'closed']);
	expect(actions).toEqual([
		{ kind: 'type', text: 'abc' },
		{ kind: 'write', bytes: 7, redacted: true },
	]);
	expect(appIO.input.destroyed).toBe(true);
	expect(appIO.output.destroyed).toBe(true);
	await expect(keyboard.type('late')).rejects.toThrow('closed');
});

test('app rejection reaches pending queries and disposal without an unhandled rejection', async () => {
	const terminal = await createTerminal({ transport: streams() });
	const failure = new Error('application failed');
	const pending = terminal.screen.findByText('Never').catch((cause) => cause);
	terminal.run(async () => {
		throw failure;
	});
	expect(await pending).toBe(failure);
	await expect(terminal.close()).rejects.toThrow('application failed');
	expect(terminal.appIO.output.destroyed).toBe(true);
});

test('closing an unread input stream interrupts backpressure', async () => {
	const terminal = await createTerminal({ transport: streams() });
	const { input } = terminal.appIO;
	const pending = terminal.keyboard
		.write(new Uint8Array(input.readableHighWaterMark + 65536))
		.catch((cause) => cause);
	await terminal.waitFor(() =>
		expect(input.readableLength).toBeGreaterThanOrEqual(input.readableHighWaterMark),
	);
	await terminal.close();
	expect(await pending).toBeInstanceOf(Error);
});

test('reading resumes a blocked input write and the application can finish on EOF', async () => {
	const terminal = await createTerminal({ transport: streams() });
	const { input } = terminal.appIO;
	const size = input.readableHighWaterMark + 65536;
	const pending = terminal.keyboard.write(new Uint8Array(size));
	await terminal.waitFor(() =>
		expect(input.readableLength).toBeGreaterThanOrEqual(input.readableHighWaterMark),
	);
	let received = 0;
	let finished = false;
	terminal.run(async () => {
		for await (const chunk of input) received += chunk.length;
		finished = true;
	});
	expect((await pending).bytesWritten).toBe(size);
	await terminal.close();
	expect(received).toBe(size);
	expect(finished).toBe(true);
});

test('execute runs the same keyboard program against injected streams', async () => {
	await using terminal = await createTerminal({ transport: streams() });
	const { appIO, execute, screen } = terminal;
	appIO.input.on('data', (bytes) => appIO.output.write(bytes));
	const receipt = await execute(function* ({ keyboard }) {
		return yield* keyboard.type('Hello');
	});
	expect(receipt.bytesWritten).toBe(5);
	expect((await screen.findByText('Hello')).text()).toBe('Hello');
});
