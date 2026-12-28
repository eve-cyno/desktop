// Compacts the eve-cyno-web hull silhouettes (potrace paths) into plugins/fitmanager/static/hulls/.
// Run by hand, output committed:  node plugins/fitmanager/scripts/gen-hulls.mjs [--src <ships folder>] [--unit <n>] [--min <px>] [--dry] [--check]
// The source is the ships folder of the eve-cyno-web checkout next to this repository (../eve-cyno-web/services/native/static/img/ships), or --src.
// --check writes nothing: it makes every file twice (same bytes both times) and compares them with the committed files; exit 1 on any difference.
// Deterministic: same input, same bytes. Method: keep only the sharp layer (the web file also draws the
// body under a blur filter), drop the filter defs, re-express every path in absolute coordinates of a
// 1/<unit> pixel grid (rounded, then written as relative integers so rounding never drifts), drop
// sub-paths whose box is under --min px, and bake the faction fill/stroke into the file. The glow is a
// CSS drop-shadow in the plugin.
// A file is TWO paths (since 2026-11-13): the body, the whole outline of the ship in a low tone with the
// edge line, then the detail, the bright plates of the hull in the full tone. The web file marks them
// data-part="body" and data-part="detail". The body is what makes the picture a silhouette: before it
// existed the file held the detail alone (about a third of the ship) and a hull looked cut into pieces.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args[i + 1] }
const SRC = path.resolve(opt('--src', path.join(here, '..', '..', '..', '..', 'eve-cyno-web', 'services', 'native', 'static', 'img', 'ships')))
const OUT = path.resolve(here, '..', 'static', 'hulls')
const UNIT = Number(opt('--unit', '2')) // grid steps per source pixel (source canvas is about 500 px)
const MIN = Number(opt('--min', '1.2')) // sub-paths with both box sides under this many px are dropped
const LARGE = Number(opt('--large', '0.015')) // a piece whose box area is at least this share of the largest one's is part of the ship
const EPS = Number(opt('--eps', '0.35')) // simplification tolerance in px
const BODY = '.34' // fill opacity of the body under the detail; the web file uses 0.30 under its glow stack, this file has no glow, so its body needs a little more tone to read the same
const DRY = args.includes('--dry')
const CHECK = args.includes('--check')

// Same table as gen_ship_svgs.py _SCHEMES (fill, stroke); the glow colour is not used.
const SCHEMES = {
  amarr: ['rgba(210,165,75,.85)', 'rgba(250,205,100,.95)'], caldari: ['rgba(55,165,240,.85)', 'rgba(100,210,255,.95)'],
  gallente: ['rgba(90,200,120,.85)', 'rgba(130,240,160,.95)'], minmatar: ['rgba(220,120,70,.85)', 'rgba(255,160,100,.95)'],
  triglavian: ['rgba(225,70,70,.85)', 'rgba(255,110,100,.95)'], edencom: ['rgba(225,200,90,.85)', 'rgba(255,235,140,.95)'],
  pirate: ['rgba(45,200,220,.85)', 'rgba(80,240,230,.95)'], guristas: ['rgba(45,200,220,.85)', 'rgba(80,240,230,.95)'],
  angel: ['rgba(195,95,70,.85)', 'rgba(235,135,100,.95)'], serpentis: ['rgba(150,195,80,.85)', 'rgba(190,230,115,.95)'],
  bloodraider: ['rgba(180,45,55,.85)', 'rgba(225,80,80,.95)'], sansha: ['rgba(200,155,95,.85)', 'rgba(235,195,130,.95)'],
  mordu: ['rgba(85,135,205,.85)', 'rgba(125,175,240,.95)'], sistersofeve: ['rgba(225,232,242,.88)', 'rgba(245,250,255,.97)'],
  special: ['rgba(190,205,225,.82)', 'rgba(225,235,248,.95)'], ore: ['rgba(235,150,60,.85)', 'rgba(255,185,90,.95)'],
  default: ['rgba(55,165,240,.85)', 'rgba(100,210,255,.95)'],
}

const ARGS = { m: 2, l: 2, c: 6, h: 1, v: 1, z: 0 }
// Parse one potrace path into sub-paths of absolute points: [{cmds:[{t:'M'|'L'|'C', p:[x,y,...]}], closed}] in px (y down).
function parse(d, H) {
  const toks = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?/g) || []
  const subs = []
  let cur = null, x = 0, y = 0, sx = 0, sy = 0, i = 0, cmd = ''
  const num = () => Number(toks[i++])
  const X = v => v * 0.1, Y = v => H - v * 0.1
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++]
    const rel = cmd === cmd.toLowerCase(), k = cmd.toLowerCase()
    if (k === 'z') { if (cur) cur.closed = true; x = sx; y = sy; continue }
    if (k === 'm') {
      const a = num(), b = num(); x = rel ? x + a : a; y = rel ? y + b : b; sx = x; sy = y
      cur = { cmds: [{ t: 'M', p: [X(x), Y(y)] }], closed: false }; subs.push(cur)
      cmd = rel ? 'l' : 'L'; continue
    }
    if (k === 'l') { const a = num(), b = num(); x = rel ? x + a : a; y = rel ? y + b : b; cur.cmds.push({ t: 'L', p: [X(x), Y(y)] }) }
    else if (k === 'h') { const a = num(); x = rel ? x + a : a; cur.cmds.push({ t: 'L', p: [X(x), Y(y)] }) }
    else if (k === 'v') { const a = num(); y = rel ? y + a : a; cur.cmds.push({ t: 'L', p: [X(x), Y(y)] }) }
    else if (k === 'c') {
      const v = [num(), num(), num(), num(), num(), num()], p = []
      for (let j = 0; j < 6; j += 2) p.push(X(rel ? x + v[j] : v[j]), Y(rel ? y + v[j + 1] : v[j + 1]))
      x = rel ? x + v[4] : v[4]; y = rel ? y + v[5] : v[5]; cur.cmds.push({ t: 'C', p })
    } else throw new Error('path command ' + cmd)
  }
  return subs
}

function box(sub) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9
  for (const c of sub.cmds) for (let j = 0; j < c.p.length; j += 2) { x0 = Math.min(x0, c.p[j]); x1 = Math.max(x1, c.p[j]); y0 = Math.min(y0, c.p[j + 1]); y1 = Math.max(y1, c.p[j + 1]) }
  return [x0, y0, x1, y1]
}

// Flatten the cubics of a sub-path to a polyline (step count from the control polygon length).
function flatten(sub) {
  const pts = []
  let x = 0, y = 0
  for (const c of sub.cmds) {
    if (c.t === 'C') {
      const [x1, y1, x2, y2, x3, y3] = c.p
      const len = Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2)
      const n = Math.max(2, Math.ceil(len / 1.5))
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t
        pts.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3])
      }
      x = x3; y = y3
    } else { x = c.p[0]; y = c.p[1]; pts.push([x, y]) }
  }
  return pts
}
// Douglas-Peucker on an open polyline (indices kept).
function simplify(pts, eps) {
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1
  const st = [[0, pts.length - 1]]
  while (st.length) {
    const [a, b] = st.pop()
    let md = 0, mi = -1
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / L
      const dd = L < 1e-6 ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay) : d
      if (dd > md) { md = dd; mi = i }
    }
    if (mi >= 0 && md > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]) }
  }
  return pts.filter((_, i) => keep[i])
}
// Emit one closed ring as M + relative l runs on the integer grid (each point rounded in absolute terms, so no drift).
function emit(sub) {
  const q = v => Math.round(v * UNIT)
  const pts = flatten(sub)
  const first = sub.cmds[0].p
  // ring: closed by 'z'; split at the farthest point from the start so DP works on two arcs
  let far = 0, fd = -1
  pts.forEach((p, i) => { const d = Math.hypot(p[0] - first[0], p[1] - first[1]); if (d > fd) { fd = d; far = i } })
  const ring = [first, ...pts]
  const s1 = simplify(ring.slice(0, far + 2), EPS), s2 = simplify(ring.slice(far + 1).concat([first]), EPS)
  const all = s1.concat(s2.slice(1, -1))
  let cx = q(all[0][0]), cy = q(all[0][1]), out = `M${cx} ${cy}l`, lastNeg = true
  let started = false
  for (let i = 1; i < all.length; i++) {
    const ax = q(all[i][0]), ay = q(all[i][1]), dx = ax - cx, dy = ay - cy
    if (dx === 0 && dy === 0) continue
    cx = ax; cy = ay
    out += (started && dx >= 0 ? ' ' : '') + dx + (dy >= 0 ? ' ' : '') + dy
    started = true
  }
  return started ? out + 'z' : ''
}

const inside = (pt, poly) => {
  let c = false
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
    const [xa, ya] = poly[a], [xb, yb] = poly[b]
    if ((ya > pt[1]) !== (yb > pt[1]) && pt[0] < (xb - xa) * (pt[1] - ya) / (yb - ya) + xa) c = !c
  }
  return c
}
const segDist = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy
  const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}
/** A small piece belongs to a large piece when one of its points lies inside that outline, or within `reach` of it. */
function belongs(x, big, reach) {
  const pts = flatten(x.sub)
  for (const L of big) {
    if (x.b[0] > L.b[2] + reach || x.b[2] < L.b[0] - reach || x.b[1] > L.b[3] + reach || x.b[3] < L.b[1] - reach) continue
    for (const p of pts) {
      if (inside(p, L.poly)) return true
      for (let a = 0, b = L.poly.length - 1; a < L.poly.length; b = a++) if (segDist(p, L.poly[a], L.poly[b]) <= reach) return true
    }
  }
  return false
}

function convert(svg, faction) {
  // every file has its own canvas: viewBox and the y flip of the potrace transform
  const vbm = svg.match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/)
  const tr = svg.match(/translate\(0\.0+,([\d.]+)\) scale\(0\.10*,-0\.10*\)/)
  if (!vbm || !tr) throw new Error('unexpected canvas in an input file')
  const H = Number(tr[1]), vbox = vbm.slice(1, 5).map(Number)
  const subs = []
  let total = 0, dropped = 0
  for (const part of ['body', 'detail']) {
    const g = svg.match(new RegExp(`<g data-part="${part}"[^>]*>(.*?)</g>`, 's'))
    if (!g) throw new Error(`no ${part} part in an input file (made by an old gen_ship_svgs.py?)`)
    for (const m of g[1].matchAll(/<path d="([^"]+)"/g)) for (const sub of parse(m[1], H)) {
      total++
      const b = box(sub)
      if (b[2] - b[0] < MIN && b[3] - b[1] < MIN) { dropped++; continue }
      subs.push({ part, sub, b, area: (b[2] - b[0]) * (b[3] - b[1]) })
    }
  }
  // Loose specks (tiny pieces away from the ship) are dropped. The ship is made of the LARGE pieces (box area at least LARGE of the largest one's). A small piece stays when it belongs to one of them:
  // it lies inside the outline of a large piece (a hole or a detail), or it comes within 1.5% of the ship's longer side of a large piece's outline (a part that touches it). What lies in the empty
  // space round the large pieces, even inside their boxes, is a speck.
  const maxArea = subs.reduce((m, x) => Math.max(m, x.area), 0)
  const big = subs.filter((x) => x.area >= LARGE * maxArea).map((x) => ({ ...x, poly: flatten(x.sub) }))
  const bodyB = [1e9, 1e9, -1e9, -1e9]
  for (const x of big) { bodyB[0] = Math.min(bodyB[0], x.b[0]); bodyB[1] = Math.min(bodyB[1], x.b[1]); bodyB[2] = Math.max(bodyB[2], x.b[2]); bodyB[3] = Math.max(bodyB[3], x.b[3]) }
  const reach = 0.015 * Math.max(bodyB[2] - bodyB[0], bodyB[3] - bodyB[1])
  const first = subs.filter((x) => x.area >= LARGE * maxArea || belongs(x, big, reach))
  // Second pass: a piece kept by touching the ship (a detached strut or pod) can carry detail plates of its own that lie further than `reach` from the large pieces; they belong to it.
  const keptPieces = new Set(first)
  const firstPolys = first.filter((x) => x.area < LARGE * maxArea).map((x) => ({ ...x, poly: flatten(x.sub) }))
  const live = subs.filter((x) => keptPieces.has(x) || belongs(x, firstPolys, 0))
  dropped += subs.length - live.length
  const kept = { body: '', detail: '' }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9
  for (const x of live) { kept[x.part] += emit(x.sub); x0 = Math.min(x0, x.b[0]); y0 = Math.min(y0, x.b[1]); x1 = Math.max(x1, x.b[2]); y1 = Math.max(y1, x.b[3]) }
  if (kept.body === '' || kept.detail === '') throw new Error('a hull with no body or no detail')
  // the view box is the box of what is drawn (plus a small margin), so the picture sits centred in its frame whatever the source canvas was
  const pad = 2
  const vb = live.length === 0 ? vbox.map(v => Math.round(v * UNIT)) : [Math.floor((x0 - pad) * UNIT), Math.floor((y0 - pad) * UNIT), Math.ceil((x1 - x0 + 2 * pad) * UNIT), Math.ceil((y1 - y0 + 2 * pad) * UNIT)]
  const [fill0, stroke] = SCHEMES[faction] || SCHEMES.default
  // the web file draws the sharp layer under a glow filter, which reads brighter; the detail at full alpha matches it
  const fill = fill0.replace(/^rgba\((\d+),(\d+),(\d+),[^)]*\)$/, 'rgb($1,$2,$3)')
  const sw = Math.round(0.5 * UNIT * 10) / 10
  return { total, dropped, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(' ')}"><path fill="${fill}" fill-opacity="${BODY}" stroke="${stroke}" stroke-width="${sw}" fill-rule="evenodd" d="${kept.body}"/><path fill="${fill}" fill-rule="evenodd" d="${kept.detail}"/></svg>` }
}

function generate() {
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'ships_manifest.json'), 'utf8'))
  const ids = Object.keys(manifest).sort((a, b) => Number(a) - Number(b))
  const files = new Map(), index = {}
  let raw = 0, gz = 0, srcBytes = 0
  for (const id of ids) {
    const f = path.join(SRC, manifest[id].svgPath)
    if (!fs.existsSync(f)) continue
    const s = fs.readFileSync(f, 'utf8'); srcBytes += s.length
    const buf = Buffer.from(convert(s, manifest[id].faction).svg)
    raw += buf.length; gz += zlib.gzipSync(buf).length
    index[id] = manifest[id].faction
    files.set(id + '.svg', buf)
  }
  files.set('index.json', Buffer.from(JSON.stringify(index) + '\n'))
  return { files, raw, gz, srcBytes, n: Object.keys(index).length }
}
const a = generate()
if (CHECK) {
  const b = generate()
  const bad = []
  for (const [name, buf] of a.files) {
    if (!b.files.has(name) || !b.files.get(name).equals(buf)) bad.push(name + ' (not the same twice)')
    const f = path.join(OUT, name)
    if (!fs.existsSync(f) || !fs.readFileSync(f).equals(buf)) bad.push(name + ' (differs from the committed file)')
  }
  const have = fs.existsSync(OUT) ? fs.readdirSync(OUT) : []
  for (const name of have) if (!a.files.has(name)) bad.push(name + ' (committed, not made)')
  console.log(JSON.stringify({ files: a.n, raw: a.raw, gz: a.gz, check: bad.length === 0 ? 'ok' : 'FAILED' }))
  if (bad.length > 0) { console.error(bad.slice(0, 20).join('\n')); process.exit(1) }
} else {
  if (!DRY) { fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true }); for (const [name, buf] of a.files) fs.writeFileSync(path.join(OUT, name), buf) }
  console.log(JSON.stringify({ files: a.n, srcBytes: a.srcBytes, raw: a.raw, gz: a.gz, unit: UNIT, min: MIN }))
}
