import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';

const pagesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'pages');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };
const port = Number(process.env.E2E_PORT) || 5199;

createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    // `/copy-N/a.png` serves a.png, so one file can stand in for many images.
    const rel = pathname === '/' ? '/media.html' : pathname.replace(/^\/copy-\d+/, '');
    const file = normalize(join(pagesDir, rel));
    if (!file.startsWith(pagesDir)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.write(body);
    // `?pad=N` makes a file N bytes larger; image decoders ignore trailing bytes.
    res.end(Buffer.alloc(Number(searchParams.get('pad')) || 0));
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, () => console.log(`e2e fixtures on http://localhost:${port}`));
