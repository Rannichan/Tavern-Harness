/**
 * 独立本地服务（server/local-server.mjs）使用的静态文件中间件。
 *
 * 只服务构建产物目录（默认 dist/）：GET/HEAD，防目录穿越，带基础 MIME、
 * Content-Length 与缓存头；非文件路径回退到 index.html（与 Vite 的 SPA
 * 回退一致）。不依赖 Vite 的 preview server。
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME_TYPES = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

export function createStaticMiddleware(serveDir) {
  const root = resolve(serveDir);
  const indexPath = resolve(root, 'index.html');
  let realRootPromise;

  const sendFile = async (req, res, next, filePath, statusCode = 200, cacheControl) => {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      next();
      return;
    }
    if (!info.isFile()) {
      next();
      return;
    }
    // 软链接可能把 dist/ 里的条目指到应用目录之外；只有真实路径仍在 dist/
    // 内才允许读取（目录穿越的最后一层防护）。
    try {
      realRootPromise ??= realpath(root);
      const realRoot = await realRootPromise;
      const realFile = await realpath(filePath);
      if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${sep}`)) {
        next();
        return;
      }
    } catch {
      next();
      return;
    }
    const headers = {
      'Content-Type': MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': cacheControl ?? 'no-cache',
    };
    res.writeHead(statusCode, headers);
    if (req.method === 'HEAD' || info.size === 0) {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) next();
      else res.destroy();
    });
    stream.pipe(res);
  };

  return (req, res, next) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      return next();
    }
    if (pathname.includes('\0')) return next();

    const isAsset = pathname.startsWith('/assets/');
    const relative = pathname.replace(/^\/+/, '');
    const filePath = resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) return next();

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // API 方法错误由各自的路由/边界处理，静态文件只接受读方法。
      if (pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/api-')) return next();
      res.writeHead(405, {
        'Content-Type': 'text/plain; charset=utf-8',
        Allow: 'GET, HEAD',
      });
      res.end('Method Not Allowed');
      return;
    }

    const immutable = isAsset ? 'public, max-age=31536000, immutable' : undefined;
    void (async () => {
      if (pathname === '/' || pathname.endsWith('/')) {
        await sendFile(req, res, next, resolve(filePath, 'index.html'), 200, 'no-cache');
        return;
      }
      try {
        const info = await stat(filePath);
        if (info.isFile()) {
          await sendFile(req, res, next, filePath, 200, immutable);
          return;
        }
        if (info.isDirectory()) {
          await sendFile(req, res, next, resolve(filePath, 'index.html'), 200, 'no-cache');
          return;
        }
      } catch {
        /* 文件不存在，继续尝试 SPA 回退 */
      }
      // 与 Vite preview 的 spa 回退一致：无扩展名的页面路由回退到 index.html。
      if (!extname(pathname) && !pathname.startsWith('/api')) {
        await sendFile(req, res, next, indexPath, 200, 'no-cache');
        return;
      }
      next();
    })().catch(next);
  };
}
