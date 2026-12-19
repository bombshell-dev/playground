import { createTerminal } from 'ghostwright';

export async function checkScreenSnapshots(expect) {
	await using terminal = await createTerminal({ viewport: { columns: 12, rows: 2 } });
	const { appIO, screen } = terminal;
	const before = screen.current();
	const color = process.env.GHOSTWRIGHT_NEGATIVE ? 31 : 32;
	appIO.output.write(`\x1b[1;${color}mReady\x1b[0m`);
	expect(before).toMatchScreenSnapshot();
	expect(screen).toMatchTextSnapshot();
	expect(screen).toMatchScreenSnapshot('status');
}
