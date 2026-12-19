import { stdin, stdout } from 'node:process';
import { semantic } from '@ghostwright/clack-tty/render';
import { helloWorld } from './app.ts';

await helloWorld({
	input: stdin,
	output: stdout,
	extensions: process.env.CLACK_UI_SEMANTIC === '1' ? [semantic()] : [],
});
