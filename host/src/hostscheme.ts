// The privileged eve-host:// scheme that serves the host's own pages (dist/renderer/host/, host `app`, default session) and the
// thumbnail slot page (host `thumbs`, the `thumbs` session only), and the one place both custom schemes are registered. Electron keeps
// only the LAST registerSchemesAsPrivileged call, so eve-plugin lives here too.
import { protocol } from 'electron';
import type { Session } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { themesCss } from './themes/css';
import { THUMB_CSP, thumbFileOf } from './thumbgeom';

export const HOST_ORIGIN = 'eve-host://app';

/** The page address for a file below dist/renderer/host/ (`index.html`, ...). */
export const hostPageUrl = (page: string): string => `${HOST_ORIGIN}/${page.replace(/^\/+/, '')}`;

export const HOST_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'", "img-src 'self' data:",
  "font-src 'self'", "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

/** Must run before app is ready, exactly once: it registers every custom scheme of the app. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'eve-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'eve-host', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/**
 * The file a request path names, or null to refuse. Only regular files whose real path (symlinks resolved) lies inside the
 * real root are served; `..`, absolute or `//` paths, backslashes and NUL are refused before the disk is touched.
 */
export function resolveHostPath(root: string, urlPath: string): string | null {
  let p: string;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('\0') || p.includes('\\')) return null;
  const rel = p === '/' ? 'index.html' : p.slice(1);
  if (rel.split('/').some(seg => seg === '..' || seg === '.' || seg === '')) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(path.join(realRoot, rel));
    if (!real.startsWith(realRoot + path.sep)) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch { return null; }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
};

export const DEFAULT_ATTRS: Readonly<Record<string, string>> = Object.freeze({ 'data-theme': 'cyno', 'data-density': 'normal' });
const ATTR_NAME = /^data-[a-z-]+$/;

/**
 * The first `<html …>` start tag gets `attrs` (names must be `data-*`; values escape `&`, `"` and `<`). An attribute of the same name
 * that the tag already holds is replaced, so a page cannot pin its own theme. Nothing else changes.
 */
export function injectHtmlAttrs(html: string, attrs: Record<string, string>): string {
  const names = Object.keys(attrs);
  if (names.some(n => !ATTR_NAME.test(n))) throw new Error('invalid attribute name');
  if (names.length === 0) return html;
  const add = names.map(k => ` ${k}="${attrs[k].replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"`).join('');
  const ATTR = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g;
  return html.replace(/<html(?=[\s>/])((?:"[^"]*"|'[^']*'|[^>"'])*?)(\s*\/?)>/i, (_m, rest: string, close: string) => {
    const kept = rest.replace(ATTR, (a: string, name: string) => (names.includes(name.toLowerCase()) ? '' : a));
    return `<html${kept}${add}${close}>`;
  });
}

/**
 * `attrs` plus `data-rail="open"` while the plugin rail is open, so the first paint has its width; a closed rail has no attribute. `open`
 * answers undefined before the preferences exist. A failing one counts as closed: it must not cost the page its theme (hostBodyOf).
 */
export function withRailAttr(attrs: Record<string, string>, open: () => boolean | undefined): Record<string, string> {
  try { return open() === true ? { ...attrs, 'data-rail': 'open' } : attrs; } catch { return attrs; }
}

export type HostFile = { kind: 'virtual'; type: string; body: () => string } | { kind: 'file'; file: string; type: string };

/** What a request path names: a virtual file (it wins over a file of the same name; its type comes from its extension), a file below `root`, or null (404). */
export function selectHostFile(root: string, urlPath: string, virtual: Record<string, () => string>): HostFile | null {
  if (Object.hasOwn(virtual, urlPath)) {
    const type = MIME[path.extname(urlPath).toLowerCase()];
    return type ? { kind: 'virtual', type, body: virtual[urlPath] } : null;
  }
  const file = resolveHostPath(root, urlPath);
  const type = file ? MIME[path.extname(file).toLowerCase()] : undefined;
  return file && type ? { kind: 'file', file, type } : null;
}

/**
 * The bytes of a response. A getter that throws never blanks the page: the page gets the Cyno attributes and the empty sheet, and one
 * line with a fixed code is logged (never the error text, which could hold values).
 */
export function hostBodyOf(hit: HostFile, fileBytes: Buffer | null, htmlAttrs: () => Record<string, string>): Buffer<ArrayBuffer> {
  if (hit.kind === 'virtual') {
    try { return Buffer.from(hit.body(), 'utf8'); } catch { console.error('hostscheme: virtual-failed'); return Buffer.from(themesCss([]), 'utf8'); }
  }
  if (!hit.type.startsWith('text/html') || fileBytes === null) return Buffer.from(fileBytes ?? []);
  let attrs: Record<string, string>;
  try { attrs = htmlAttrs(); } catch { console.error('hostscheme: attrs-failed'); attrs = DEFAULT_ATTRS; }
  let out: string;
  try { out = injectHtmlAttrs(fileBytes.toString('utf8'), attrs); } catch { console.error('hostscheme: attrs-invalid'); out = injectHtmlAttrs(fileBytes.toString('utf8'), DEFAULT_ATTRS); }
  return Buffer.from(out, 'utf8');
}

/**
 * Serves `root` under eve-host://app/ on the default session. Call after app is ready. `htmlAttrs` (read on every request) goes onto the
 * `<html>` of every page, so it paints themed on its first frame; `virtual` maps a path to a file served from memory. Without
 * options the Cyno attributes and an empty `/themes.css` are served. `proto` is Electron's (default-session) protocol; a test passes a fake.
 */
export function serveHostPages(root: string, opts: { htmlAttrs?: () => Record<string, string>; virtual?: Record<string, () => string> } = {},
  proto: { handle(scheme: string, h: (req: Request) => Promise<Response>): void } = protocol): void {
  const htmlAttrs = opts.htmlAttrs ?? ((): Record<string, string> => DEFAULT_ATTRS);
  const virtual: Record<string, () => string> = { '/themes.css': () => themesCss([]), ...opts.virtual };
  const headers = (type: string): Record<string, string> => ({
    'Content-Type': type, 'Content-Security-Policy': HOST_CSP, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  proto.handle('eve-host', async req => {
    const refuse = (status: number) => new Response(null, { status, headers: headers('text/plain') });
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(405);
    let url: URL;
    try { url = new URL(req.url); } catch { return refuse(400); }
    if (url.hostname !== 'app') return refuse(404);
    let hit: HostFile | null;
    try { hit = selectHostFile(root, url.pathname, virtual); } catch { return refuse(404); }
    if (!hit) return refuse(404);
    try {
      const bytes = hit.kind === 'file' ? await fs.promises.readFile(hit.file) : null;
      const body = hostBodyOf(hit, bytes, htmlAttrs);
      return new Response(req.method === 'HEAD' ? null : body, { status: 200, headers: headers(hit.type) });
    } catch { return refuse(404); }
  });
}

const THUMB_MIME: Record<string, string> = { 'thumb.html': 'text/html; charset=utf-8', 'thumb.js': 'text/javascript; charset=utf-8' };

/**
 * The `thumbs` session's eve-host handler: a GET of thumb.html or thumb.js below `root` (dist/renderer/), by exact URL
 * (thumbgeom.thumbFileOf), and nothing else: any other method is 405 and any other URL 404, before the disk is touched.
 */
export function thumbHandler(root: string, read: (file: string) => Promise<Uint8Array<ArrayBuffer>> = f => fs.promises.readFile(f)): (req: Request) => Promise<Response> {
  const headers = (type: string): Record<string, string> => ({
    'Content-Type': type, 'Content-Security-Policy': THUMB_CSP, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  return async req => {
    const file = thumbFileOf(req.method, req.url);
    if (!file) return new Response(null, { status: req.method === 'GET' ? 404 : 405, headers: headers('text/plain') });
    try { return new Response(await read(path.join(root, file)), { status: 200, headers: headers(THUMB_MIME[file]) }); }
    catch { return new Response(null, { status: 404, headers: headers('text/plain') }); }
  };
}

/**
 * Serves the slot page on the `thumbs` session only (`ses` is that session). The default session's eve-host handler (serveHostPages)
 * is a separate registration and refuses the `thumbs` host; a plugin or host page gains nothing from this one.
 */
export function serveThumbPages(ses: { protocol: { handle(scheme: string, h: (req: Request) => Promise<Response>): void } }, root: string): void {
  ses.protocol.handle('eve-host', thumbHandler(root));
}

/** The host pages run in the default session, where Electron grants every permission by default: deny them all, and downloads. */
export function lockHostSession(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', e => e.preventDefault());
}
