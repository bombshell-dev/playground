import { createEmulator } from 'ghostwright';

/** Exercise text and styled snapshots with the same screen in Jest and Vitest. */
export async function checkScreenSnapshots(expect) {
	await using terminal = await createEmulator({ viewport: { columns: 12, rows: 2 } });
	const { write, screen } = terminal;
	const before = screen.current();
	const color = process.env.GHOSTWRIGHT_NEGATIVE ? 31 : 32;
	write(`\x1b[1;${color}mReady\x1b[0m`);
	expect(before).toMatchScreenSnapshot();
	expect(screen).toMatchTextSnapshot();
	expect(screen).toMatchScreenSnapshot('status');
}
