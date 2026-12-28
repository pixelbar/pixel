import { createServer, type Server } from "node:http";

/**
 * Liveness and readiness probes for the container platform.
 *   /healthz — the process is up
 *   /readyz  — Azure may retire the previous revision
 *   /servingz — this process is connected and serving
 */
export function startHealthServer(
	port: number,
	isReady: () => boolean,
	isServing = isReady,
): Server {
	const server = createServer((req, res) => {
		let status = 404;
		if (req.url === "/healthz") status = 200;
		if (req.url === "/readyz") status = isReady() ? 200 : 503;
		if (req.url === "/servingz") status = isServing() ? 200 : 503;
		res.writeHead(status, { "content-type": "text/plain" }).end(String(status));
	});
	server.listen(port);
	return server;
}
