import { createTerminal, pty, streams, type TerminalTransport } from 'ghostwright';
import { chooseTheme } from '../examples/in-process/theme.ts';

const viewport = { columns: 52, rows: 9 };
const selected = { style: { bold: true } };

type Sample = Record<'open' | 'firstKey' | 'close' | 'total', number>;

async function measure(transport: TerminalTransport): Promise<Sample> {
	const start = performance.now();
	await using terminal = await createTerminal({ transport, viewport });
	const opened = performance.now();
	const { appIO, keyboard, screen } = terminal;
	terminal.run(() => chooseTheme(appIO));
	await screen.findByText('Midnight', selected);

	const ready = performance.now();
	await keyboard.press('ArrowDown');
	await screen.findByText('Lagoon', selected);
	const moved = performance.now();
	await keyboard.press('ArrowDown');
	await screen.findByText('Orchid', selected);
	await keyboard.press('Enter');
	await screen.findByText('Applied Orchid');

	const confirmed = performance.now();
	await terminal.close();
	const closed = performance.now();
	return {
		open: opened - start,
		firstKey: moved - ready,
		close: closed - confirmed,
		total: closed - start,
	};
}

const transports = [streams(), pty()];
const samples: Record<TerminalTransport['name'], Sample[]> = { streams: [], pty: [] };
// Alternate order to share the cost of initialization and periodic garbage collection.
for (let round = -4; round < 40; round++) {
	for (const transport of transports) {
		const sample = await measure(transport);
		if (round >= 0) samples[transport.name].push(sample);
	}
	transports.reverse();
}

for (const { name } of transports) {
	const times = samples[name];
	const report: Record<string, { medianMs: number; p95Ms: number }> = {};
	for (const metric of ['open', 'firstKey', 'close', 'total'] as const) {
		const sorted = times.map((sample) => sample[metric]).toSorted((a, b) => a - b);
		const middle = sorted.length / 2;
		const median = (sorted[middle - 1] + sorted[middle]) / 2;
		const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
		report[metric] = { medianMs: median, p95Ms: p95 };
	}
	console.info(JSON.stringify({ name, iterations: times.length, ...report }));
}
