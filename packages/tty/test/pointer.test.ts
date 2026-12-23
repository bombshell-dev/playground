import { demoRecording } from '@playground/recordings';
import { createTerminal } from 'ghostwright';
import { test } from 'ghostwright/vitest';
import { expect } from 'vitest';
import { createPointerDemo } from '../src/pointer.ts';
import { element } from './element.ts';

test('hovering highlights a box in cyan and clicking turns it green', async () => {
	await using terminal = await createTerminal({
		viewport: { columns: 25, rows: 6 },
		extensions: [demoRecording('pointer')],
	});
	const { appIO, mouse, screen } = terminal;
	const demo = await createPointerDemo(appIO);
	terminal.run(demo.run);
	await screen.findByText('Hovered: None');

	await mouse.hover(element(demo.frame, 'left'));
	expect(await screen.findByText('Hovered: Left')).toBeVisible();

	await mouse.hover(element(demo.frame, 'right'));
	expect(await screen.findByText('Hovered: Right')).toBeVisible();
	expect(screen).toMatchScreenSnapshot('hover right');
	expect(screen.region(element(demo.frame, 'right'))).toHaveEdgeStyle('top', {
		foreground: '#00d7ff',
	});

	await mouse.click(element(demo.frame, 'right'));
	expect(await screen.findByText('Clicked: Right')).toBeVisible();
	expect(screen.region(element(demo.frame, 'right'))).toHaveEdgeStyle('top', {
		foreground: '#5fff87',
	});
});

test('the borders belong to their boxes and the gap belongs to neither', async () => {
	await using terminal = await createTerminal({
		viewport: { columns: 25, rows: 6 },
		extensions: [demoRecording('boundary')],
	});
	const { appIO, mouse, screen } = terminal;
	const demo = await createPointerDemo(appIO);
	terminal.run(demo.run);
	await screen.findByText('Hovered: None');

	await mouse.hover({ column: 11, row: 1 });
	expect(await screen.findByText('Hovered: Left')).toBeVisible();

	await mouse.hover({ column: 12, row: 1 });
	expect(await screen.findByText('Hovered: None')).toBeVisible();

	await mouse.hover({ column: 13, row: 1 });
	expect(await screen.findByText('Hovered: Right')).toBeVisible();
});

test('releasing on a different cell in the same box still counts as a click', async () => {
	await using terminal = await createTerminal();
	const { appIO, mouse, screen } = terminal;
	const demo = await createPointerDemo(appIO);
	terminal.run(demo.run);
	await screen.findByText('Clicked: None');

	await mouse.down(element(demo.frame, 'left'));
	await screen.findByText('Hovered: Left');
	expect(screen.getByText('Clicked: None')).toBeVisible();

	await mouse.up({ column: 11, row: 1 });
	expect(await screen.findByText('Clicked: Left')).toBeVisible();
});

test('pressing one box and releasing over the other clicks neither', async () => {
	await using terminal = await createTerminal();
	const { appIO, mouse, screen } = terminal;
	const demo = await createPointerDemo(appIO);
	const app = terminal.run(demo.run, { manual: true });
	await app.ready;

	await mouse.down(element(demo.frame, 'left'));
	await app.next();
	expect(screen.getByText('Hovered: Left')).toBeVisible();

	await mouse.up(element(demo.frame, 'right'));
	await app.next();
	expect(screen.getByText('Hovered: Right')).toBeVisible();
	expect(screen.getByText('Clicked: None')).toBeVisible();
});

test('a single click highlights the box before activating it', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 25, rows: 6 } });
	const { appIO, mouse, screen } = terminal;
	const demo = await createPointerDemo(appIO);
	const app = terminal.run(demo.run, { manual: true });
	await app.ready;

	const left = element(demo.frame, 'left');
	await mouse.click(left);
	expect(screen.getByText('Hovered: None')).toBeVisible();

	await app.next();
	expect(screen.getByText('Hovered: Left')).toBeVisible();
	expect(screen.getByText('Clicked: None')).toBeVisible();
	expect(screen.region(left)).toHaveEdgeStyle('top', { foreground: '#00d7ff' });

	await app.next();
	expect(screen.getByText('Clicked: Left')).toBeVisible();
	expect(screen.region(left)).toHaveEdgeStyle('top', { foreground: '#5fff87' });
});

test('dragging from one box to the other clicks neither', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 25, rows: 6 } });
	const { appIO, mouse, screen } = terminal;
	const demo = await createPointerDemo(appIO);
	const app = terminal.run(demo.run, { manual: true });
	await app.ready;

	await mouse.drag(element(demo.frame, 'left'), element(demo.frame, 'right'));

	await app.next();
	expect(screen.getByText('Hovered: Left')).toBeVisible();
	await app.next();
	expect(screen.getByText('Hovered: Right')).toBeVisible();
	await app.next();
	expect(screen.getByText('Clicked: None')).toBeVisible();
});
