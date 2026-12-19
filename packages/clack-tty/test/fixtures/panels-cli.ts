import { stdin, stdout } from 'node:process';
import { panels } from './panels.ts';
import { semantic } from '@ghostwright/clack-tty/render';

const controller = new AbortController();
const stop = (): void => controller.abort();
const wasRaw = stdin.isRaw;
try {
	stdin.setRawMode?.(true);
	stdin.once('end', stop);
	await panels({
		input: stdin,
		output: stdout,
		signal: controller.signal,
		extensions: process.env.CLACK_UI_SEMANTIC === '1' ? [semantic()] : [],
	});
} finally {
	stop();
	stdin.off('end', stop);
	stdin.setRawMode?.(wasRaw);
	stdin.pause();
}
