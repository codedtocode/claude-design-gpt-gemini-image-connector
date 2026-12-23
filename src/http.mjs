// The web side: one secret address that answers MCP requests, nothing else.
import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const MAX_BODY = 256 * 1024;

export function createHttpServer({ secret, makeMcpServer, log }) {
  const instance = randomUUID(); // lets the tunnel check confirm it reaches this very server
  const expected = Buffer.from(`/mcp/${secret}`);
  const allowed = (pathname) => { const got = Buffer.from(pathname); return got.length === expected.length && timingSafeEqual(got, expected); };

  const server = http.createServer(async (req, res) => {
    const end = (status, headers) => { if (!res.headersSent) res.writeHead(status, headers).end(); };
    try {
      const { pathname } = new URL(req.url, 'http://local');
      if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(instance); return; }
      if (!allowed(pathname)) { end(404); return; }
      if (req.method !== 'POST') { end(405, { Allow: 'POST' }); return; }
      const body = await readJson(req);
      if (body === undefined) { end(400); return; }
      for (const m of [body].flat()) if (m?.method === 'tools/call') log(`call ${m.params?.name} ${m.params?.arguments?.name ?? m.params?.arguments?.file ?? ''}`.trim());
      // Stateless, plain JSON answers: Cloudflare quick tunnels do not support event streams.
      const mcp = makeMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); mcp.close(); });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      log(err.stack);
      end(500);
    }
  });
  server.requestTimeout = 0; // a call may wait for an image
  return { server, instance };
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) return undefined;
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}
