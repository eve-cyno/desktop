// A minimal X11 client for the test modes: the root window's children in stacking order (QueryTree, bottom-most first) and a window's map state (GetWindowAttributes).
// It stands in for `xwininfo -root -children` where xwininfo is not installed; the answers are the same. Little endian, no authority (a private Xvfb accepts local clients).
// Test modes only: nothing here is part of the product.
import net from 'node:net';

type Conn = { request(op: number, data: number, body: number[]): Promise<Buffer>; root: number; close(): void };

function connect(display: string): Promise<Conn> {
  const n = /^[^:]*:(\d+)/.exec(display)?.[1];
  if (n === undefined) return Promise.reject(new Error(`no display number in ${display}`));
  return new Promise((resolve, reject) => {
    const sock = net.connect(`/tmp/.X11-unix/X${n}`);
    let buf = Buffer.alloc(0), phase: 'setup' | 'run' = 'setup', root = 0;
    let waiting: ((b: Buffer) => void) | null = null;
    const take = (): void => {
      for (;;) {
        if (phase === 'setup') {
          if (buf.length < 8) return;
          const total = 8 + buf.readUInt16LE(6) * 4;
          if (buf.length < total) return;
          if (buf[0] !== 1) { reject(new Error('the X server refused the connection')); sock.destroy(); return; }
          const vendorLen = buf.readUInt16LE(24), nFormats = buf[29];
          root = buf.readUInt32LE(40 + ((vendorLen + 3) & ~3) + nFormats * 8);
          buf = buf.subarray(total);
          phase = 'run';
          resolve({
            root,
            close: () => sock.destroy(),
            request: (op, data, body) => new Promise<Buffer>((res, rej) => {
              const req = Buffer.alloc(4 + body.length * 4);
              req[0] = op; req[1] = data; req.writeUInt16LE(1 + body.length, 2);
              body.forEach((w, i) => req.writeUInt32LE(w >>> 0, 4 + 4 * i));
              waiting = res; sock.once('error', rej); sock.write(req);
            }),
          });
        } else {
          if (buf.length < 32) return;
          const extra = buf[0] === 1 ? buf.readUInt32LE(4) * 4 : 0;
          if (buf.length < 32 + extra) return;
          const msg = buf.subarray(0, 32 + extra);
          buf = buf.subarray(32 + extra);
          if (msg[0] === 0) { const w = waiting; waiting = null; w?.(Buffer.from([0, msg[1]])); } // an error reply: [0, code]
          else if (msg[0] === 1) { const w = waiting; waiting = null; w?.(msg); }
        }
      }
    };
    sock.on('data', (d: Buffer) => { buf = Buffer.concat([buf, d]); take(); });
    sock.on('error', reject);
    sock.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  });
}

/** The root's children, bottom-most first. */
export async function rootChildren(display = process.env.DISPLAY ?? ''): Promise<number[]> {
  const c = await connect(display);
  try {
    const r = await c.request(15, 0, [c.root]);
    if (r[0] === 0) throw new Error(`QueryTree failed (${r[1]})`);
    const n = r.readUInt16LE(16);
    return Array.from({ length: n }, (_, i) => r.readUInt32LE(32 + 4 * i));
  } finally { c.close(); }
}

/** Whether the window is viewable (mapped, and so are its ancestors). A window that does not exist is not. */
export async function isViewable(xid: number, display = process.env.DISPLAY ?? ''): Promise<boolean> {
  const c = await connect(display);
  try {
    const r = await c.request(3, 0, [xid]);
    return r[0] === 1 && r[26] === 2;
  } finally { c.close(); }
}
