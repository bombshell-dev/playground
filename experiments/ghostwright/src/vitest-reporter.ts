// oxlint-disable bombshell-dev/exported-function-async -- Synchronous Vite plugin factory.
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vitest/config';
import { InvalidOptionsError } from './errors.ts';
export { terminalReport, type TerminalReportOptions } from './vitest/report.ts';

// Vitest transforms modules for its test workers. Bundle the browser entry
// separately, including ghostty-web's WASM, without changing that pipeline.
async function viewerScripts(): Promise<Map<string, string>> {
	const { build } = await import('vite');
	const result = await build({
		root: fileURLToPath(new URL('../browser/', import.meta.url)),
		envFile: false,
		publicDir: false,
		configFile: false,
		logLevel: 'error',
		build: {
			write: false,
			lib: {
				entry: fileURLToPath(new URL('../browser/vitest.ts', import.meta.url)),
				formats: ['es'],
			},
			rolldownOptions: { output: { entryFileNames: 'report.js' } },
		},
	});
	const bundle = Array.isArray(result) ? result[0] : result;
	if (!('output' in bundle)) throw new InvalidOptionsError('Expected a browser bundle');
	const files = new Map<string, string>();
	for (const item of bundle.output) {
		if (item.type === 'chunk') files.set(item.fileName, item.code);
	}
	return files;
}

function injectViewer(
	chunk: unknown,
	response: { statusCode: number; getHeader(name: string): unknown },
): unknown {
	if (
		response.statusCode !== 200 ||
		!String(response.getHeader('Content-Type')).startsWith('text/html')
	)
		return chunk;
	const tag = '<script type="module" src="/ghostwright-viewer/report.js"></script></head>';
	if (typeof chunk === 'string') return chunk.replace('</head>', tag);
	if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) {
		const html = Buffer.from(chunk).toString('utf8');
		if (html.includes('</head>')) return Buffer.from(html.replace('</head>', tag), 'utf8');
	}
	return chunk;
}

// @vitest/ui 5 serves its own index outside Vite's transformIndexHtml.
// Decorate only its authenticated HTML response. Vitest still owns the
// token, test selection, reruns and delivery of all recording data.
/** Add an interactive terminal replay to the Vitest 5 UI. */
export function terminalPanel(): Plugin {
	return {
		name: 'ghostwright:terminal-panel',
		configureServer(server) {
			let scripts: ReturnType<typeof viewerScripts> | undefined;
			const uiBase =
				(server.config as { test?: { uiBase?: string } }).test?.uiBase ?? '/__vitest__/';
			server.middlewares.use((request, response, next) => {
				const path = request.url?.split('?')[0];
				if (path?.startsWith('/ghostwright-viewer/')) {
					scripts ??= viewerScripts().catch((error) => {
						scripts = undefined;
						throw error;
					});
					scripts.then((files) => {
						const source = files.get(path.slice('/ghostwright-viewer/'.length));
						if (!source) return next();
						response.setHeader('Content-Type', 'text/javascript');
						response.end(source);
					}, next);
					return;
				}
				if (path === uiBase) {
					const write = response.write.bind(response) as (...args: unknown[]) => boolean;
					const end = response.end.bind(response) as (...args: unknown[]) => typeof response;
					response.write = ((chunk: unknown, ...args: unknown[]) =>
						write(injectViewer(chunk, response), ...args)) as typeof response.write;
					response.end = ((chunk?: unknown, ...args: unknown[]) =>
						end(injectViewer(chunk, response), ...args)) as typeof response.end;
				}
				next();
			});
		},
	};
}
