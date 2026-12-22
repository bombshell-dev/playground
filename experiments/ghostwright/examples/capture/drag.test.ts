import { expect, test } from 'bun:test';
import { createTerminal, streams, textLocator } from 'ghostwright';

test('drag to the new position of Done after narrowing the board', async () => {
	await using terminal = await createTerminal({
		transport: streams(),
		viewport: { columns: 40, rows: 4 },
	});
	const { output } = terminal.appIO;
	const draw = (): void => {
		output.write('\x1b[2J\x1b[HInbox' + 'Done'.padStart(output.columns - 5));
	};
	output.on('resize', draw);
	draw();

	const inbox = textLocator('Inbox');
	const done = textLocator('Done');
	expect(terminal.screen.getBy(done).bounds.column).toBe(36);

	const clip = await terminal.capture(async ({ resize, mouse }) => {
		await resize({ columns: 20, rows: 4 });
		await mouse.drag(inbox, done);
	});

	// The pointer still moves when the board has mouse reporting disabled.
	expect(clip.io).toMatchObject([
		{ kind: 'resize', viewport: { columns: 20 } },
		{ kind: 'output' },
		{ kind: 'down', column: 2, bytes: 0 },
		{ kind: 'move', column: 17, bytes: 0 },
		{ kind: 'up', column: 17, bytes: 0 },
	]);
});
