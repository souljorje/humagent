import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

// Use the WebSocket library installed with Humagent's server.
const { WebSocketServer } = createRequire(import.meta.resolve('@hono/node-ws'))('ws');

const port = Number(process.argv[2] ?? 4170);
const index = readFileSync(new URL('./index.html', import.meta.url));
// The browser script uses only syntax that browsers run directly.
const script = readFileSync(new URL('./app.ts', import.meta.url));
const fragment = '<aside>Fragment: café &amp; tea</aside>\n';
const policy = "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'";

const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  switch (path) {
    case '/':
    case '/review':
    case '/details':
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': policy,
      });
      response.end(index);
      break;
    case '/app.js':
      response.writeHead(200, { 'content-type': 'text/javascript' });
      response.end(script);
      break;
    case '/fragment':
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(fragment);
      break;
    case '/events': {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      let event = 0;
      const heartbeat = setInterval(() => {
        response.write(`data: Event ${++event}\n\n`);
      }, 250);
      response.on('close', () => clearInterval(heartbeat));
      break;
    }
    default:
      response.writeHead(404).end();
  }
});

const sockets = new WebSocketServer({ noServer: true });
server.on('upgrade', (request, socket, head) => {
  if (request.url !== '/socket') return socket.destroy();
  sockets.handleUpgrade(request, socket, head, (client) => {
    client.on('message', (message) => client.send(`Echo: ${message.toString()}`));
  });
});

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object')
    console.log(`http://127.0.0.1:${address.port}`);
});
