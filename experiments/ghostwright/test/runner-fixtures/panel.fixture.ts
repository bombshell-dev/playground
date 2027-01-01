import { createServer } from 'node:http';
import { once } from 'node:events';
import { createServer as createViteServer } from 'vite';
import { expect, it } from 'vitest';
import { terminalPanel } from 'ghostwright/vitest/reporter';

it('adds the player only to successful Vitest UI responses and serves its browser bundle', async () => {
	const vite = await createViteServer({
		configFile: false,
		server: { middlewareMode: true, hmr: false },
		plugins: [
			terminalPanel(),
			{
				name: 'test:vitest-ui',
				configureServer(server) {
					server.middlewares.use((req, res, next) => {
						if (req.url?.startsWith('/ghostwright-viewer/')) return next();
						res.statusCode = req.headers.cookie ? 200 : 403;
						res.setHeader('Content-Type', 'text/html');
						if (req.url?.includes('end=1')) {
							res.end(Buffer.from('<html><head></head></html>'));
							return;
						}
						res.write('<html><head></head></html>');
						res.end();
					});
				},
			},
		],
	});
	const server = createServer((request, response) => {
		vite.middlewares(request, response);
	});
	try {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const address = server.address();
		if (!address || typeof address === 'string') throw new DOMException('Missing server address');
		const origin = `http://127.0.0.1:${address.port}`;
		const denied = await fetch(`${origin}/__vitest__/`);
		const options = { headers: { cookie: 'session=ok' } };
		const other = await fetch(`${origin}/`, options);
		const ui = await fetch(`${origin}/__vitest__/?file=demo`, options);
		const uiEnd = await fetch(`${origin}/__vitest__/?end=1`, options);

		expect(denied.status).toBe(403);
		expect(await denied.text()).not.toContain('report.js');
		expect(await other.text()).not.toContain('report.js');
		expect(await ui.text()).toContain('/ghostwright-viewer/report.js');
		expect(await uiEnd.text()).toContain('/ghostwright-viewer/report.js');
		const script = await fetch(`${origin}/ghostwright-viewer/report.js`);
		expect(script.headers.get('content-type')).toContain('javascript');
		expect(await script.text()).toContain('Open terminal trace');
	} finally {
		server.closeAllConnections();
		server.close();
		await vite.close();
	}
});
