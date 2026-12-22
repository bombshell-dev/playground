import { close, createTerm, open, text } from '@bomb.sh/tty';
import { createTerminal, textLocator } from 'ghostwright';
import { expect, test } from 'vitest';
import { createCursorDemo } from '../src/cursors.ts';
import { renderLoop } from '../src/render-loop.ts';
import { element } from './element.ts';

test('hovering a link requests the pointer shape', async () => {
	await using terminal = await createTerminal();
	const { appIO, mouse, screen, waitFor } = terminal;
	const tty = await createTerm({ width: appIO.output.columns, height: appIO.output.rows });
	tty.update([{ type: 'capability', key: 'pointer-shape', value: true }]);

	const instructions = [open('link', { cursor: 'pointer' }), text('Click me'), close()];
	terminal.run(() => renderLoop({ tty, appIO, instructions }));
	await screen.findByText('Click me');
	expect(screen.current().pointer.shape).not.toBe('pointer');

	await mouse.hover(textLocator('Click me'));
	await waitFor(() => expect(screen.current().pointer.shape).toBe('pointer'));
});

test('hovering a link, a field and plain text changes the pointer shape', async () => {
	await using terminal = await createTerminal();
	const { appIO, screen, mouse, waitFor } = terminal;
	const demo = await createCursorDemo({ ...appIO, env: { TERM: 'xterm-ghostty' } });
	terminal.run(demo.run);
	await screen.findByText('Link');

	await mouse.hover(element(demo.frame, 'link'));
	await waitFor(() => expect(screen.current().pointer.shape).toBe('pointer'));

	await mouse.hover(element(demo.frame, 'field'));
	await waitFor(() => expect(screen.current().pointer.shape).toBe('text'));

	await mouse.hover(element(demo.frame, 'plain'));
	await waitFor(() => expect(screen.current().pointer.shape).toBe('default'));
});

test('clicking the link opens it even without pointer shape support', async () => {
	await using terminal = await createTerminal();
	const { appIO, screen, mouse } = terminal;
	const demo = await createCursorDemo({ ...appIO, env: { TERM: 'xterm-256color' } });
	terminal.run(demo.run);
	await screen.findByText('Link');

	await mouse.click(element(demo.frame, 'link'));

	await screen.findByText('Opened');
	expect(screen.queryByText('Link')).toBeNull();
	expect(new TextDecoder().decode(screen.rawOutput())).not.toContain('\x1b]22;');
});

test('moving within one target keeps its shape until quitting resets it', async () => {
	await using terminal = await createTerminal();
	const { appIO, screen, mouse, keyboard, waitFor } = terminal;
	const demo = await createCursorDemo({ ...appIO, env: { TERM: 'xterm-ghostty' } });
	terminal.run(demo.run);
	await screen.findByText('Link');

	expect(appIO.input.isRaw).toBe(true);
	const link = element(demo.frame, 'link');
	await mouse.hover(link);
	await waitFor(() => expect(screen.current().pointer.shape).toBe('pointer'));
	const { column, row } = screen.getBy(link).bounds;
	await mouse.hover({ column, row });
	await keyboard.press('q');

	await waitFor(() => expect(screen.current().pointer.shape).toBe('default'));
	expect(appIO.input.isRaw).toBe(false);
	// Only the wire can tell us whether TTY sent a redundant request.
	const output = new TextDecoder().decode(screen.rawOutput());
	const requests = output.split('\x1b]22;').length - 1;
	expect(requests).toBe(2);
});
