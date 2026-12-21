import { fail } from 'node:assert/strict';
import { expect, test } from 'bun:test';
import { createTerminal, failedCapture, GhostwrightError } from 'ghostwright';
import { renderRecordingHtml } from 'ghostwright/viewer';
import { chooseTheme } from '../in-process/theme.ts';

test('a missing Enter key leaves a replay of the unconfirmed selection', async () => {
	await using terminal = await createTerminal({ viewport: { columns: 36, rows: 9 } });
	terminal.run(() => chooseTheme(terminal.appIO));
	await terminal.screen.findByText('Midnight', { style: { bold: true } });

	try {
		await terminal.capture(async ({ keyboard, screen }) => {
			await keyboard.press('ArrowDown');
			await screen.findByText('Lagoon', { style: { bold: true } });
			// We deliberately skipped Enter. The confirmation should be missing.
			screen.getByText('Applied Lagoon');
		});
	} catch (error) {
		if (!(error instanceof GhostwrightError) || error.code !== 'GW_QUERY_MISSING') throw error;
		const clip = failedCapture(error);
		if (!clip) throw error;

		expect(clip.io[0]).toMatchObject({ kind: 'press', key: 'ArrowDown' });
		const html = await renderRecordingHtml(clip.recording, { failure: error.message });
		await Bun.write('.ghostwright/examples/missing-enter.html', html);
		return;
	}

	fail('The picker applied Lagoon without confirmation');
});
