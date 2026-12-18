// A small static server for the production build and the scene files. It sends
// the cross-origin isolation headers, so performance.now() has its finest
// resolution in the page.

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { DIST_DIR, SCENES_DIR } from './paths.ts';

export const DEFAULT_PORT = 5310;

export function serverPort(): number {
  const fromEnvironment = process.env.CANVAS_BENCH_PORT;
  return fromEnvironment ? Number(fromEnvironment) : DEFAULT_PORT;
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
};

function resolveFile(urlPath: string): string | null {
  const decoded = decodeURIComponent(urlPath);
  const [base, relative] = decoded.startsWith('/scenes/') ? [SCENES_DIR, decoded.slice('/scenes/'.length)] : [DIST_DIR, decoded.slice(1) || 'index.html'];
  const file = normalize(join(base, relative));
  if (!file.startsWith(base + sep)) {
    return null;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    return null;
  }
  return file;
}

export async function startServer(port = serverPort()): Promise<{ url: string; close: () => Promise<void> }> {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    throw new Error('No production build found. Run `npm run build` first.');
  }
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const file = resolveFile(path);
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Cache-Control', 'no-store');
    if (!file) {
      response.statusCode = 404;
      response.end('Not found');
      return;
    }
    response.setHeader('Content-Type', contentTypes[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
