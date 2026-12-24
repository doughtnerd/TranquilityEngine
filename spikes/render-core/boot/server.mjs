// Static server for the spike pages (port 3932). web/ plus built wasm under /pkg. Cacheable, so the second load can use the code cache.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { BOOT, OUT } from './build.mjs';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };

export function startServer(port = 3932) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file;
    if (url.pathname.startsWith('/pkg/')) file = path.join(OUT, 'web', url.pathname);
    else file = path.join(BOOT, 'web', url.pathname === '/' ? 'boot.html' : url.pathname);
    if (!file.startsWith(BOOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end('not found');
    }
    const st = fs.statSync(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'content-length': st.size,
      'cache-control': 'public, max-age=3600',
      etag: `"${st.size}-${st.mtimeMs}"`,
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
