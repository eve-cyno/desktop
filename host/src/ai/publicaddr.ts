// What counts as a public address for a private plugin source: an allowlist of global unicast addresses. A product build
// connects to a private source only when every DNS answer of its host passes; fetchbounded.ts (`publicOnly`) looks the host up once,
// checks every answer here and connects only to those addresses. isLocalAddress (localaddr.ts, the AI rule) is a different rule
// and stays as it is.
//
// IPv4: public unless inside one of the blocks below. They are the blocks the IANA IPv4 Special-Purpose Address Space registry
// (https://www.iana.org/assignments/iana-ipv4-special-registry/, last updated 2025-10-09, read 2026-11-18) marks as not globally
// reachable, plus multicast (224.0.0.0/4) and the reserved range. The registry rows, "Globally Reachable" in brackets:
//   0.0.0.0/8 "This network" [False]; 0.0.0.0/32 "This host on this network" [False]; 10.0.0.0/8 Private-Use [False];
//   100.64.0.0/10 Shared Address Space [False]; 127.0.0.0/8 Loopback [False]; 169.254.0.0/16 Link Local [False];
//   172.16.0.0/12 Private-Use [False]; 192.0.0.0/24 IETF Protocol Assignments [False] with 192.0.0.0/29 IPv4 Service Continuity
//   Prefix [False], 192.0.0.8/32 IPv4 dummy address [False], 192.0.0.9/32 Port Control Protocol Anycast [True], 192.0.0.10/32
//   Traversal Using Relays around NAT Anycast [True], 192.0.0.170/32 and 192.0.0.171/32 NAT64/DNS64 Discovery [False];
//   192.0.2.0/24 Documentation (TEST-NET-1) [False]; 192.31.196.0/24 AS112-v4 [True]; 192.52.193.0/24 AMT [True];
//   192.88.99.0/24 Deprecated (6to4 Relay Anycast) [blank] with 192.88.99.2/32 6a44-relay anycast address [False];
//   192.168.0.0/16 Private-Use [False]; 192.175.48.0/24 Direct Delegation AS112 Service [True]; 198.18.0.0/15 Benchmarking [False];
//   198.51.100.0/24 Documentation (TEST-NET-2) [False]; 203.0.113.0/24 Documentation (TEST-NET-3) [False]; 240.0.0.0/4 Reserved
//   [False]; 255.255.255.255/32 Limited Broadcast [False].
// The whole of 192.0.0.0/24 is refused, its two anycast addresses included (no plugin host); the [True] blocks outside it stay public.
//
// IPv6, one rule: public only inside 2000::/3 and outside the blocks below. Everything outside 2000::/3 is refused with no unmapping:
// ::, ::1, ::a.b.c.d, ::ffff:0:0/96 (IPv4-mapped), 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64), 100::/64, 100:0:0:1::/64, 5f00::/16,
// fc00::/7, fe80::/10, fec0::/10 and ff00::/8 all lie there (a host with a public IPv4 address is reached through its A record).
// Inside 2000::/3, from the IANA IPv6 Special-Purpose Address Space registry (https://www.iana.org/assignments/iana-ipv6-special-registry/,
// last updated 2025-10-09, read 2026-11-18). Its rows inside 2000::/3, "Globally Reachable" in brackets:
//   2001::/23 IETF Protocol Assignments [False, unless allowed by a more specific allocation], holding 2001::/32 TEREDO [N/A],
//   2001:1::1/128 PCP Anycast [True], 2001:1::2/128 TURN Anycast [True], 2001:1::3/128 DNS-SD SRP Anycast [True], 2001:2::/48
//   Benchmarking [False], 2001:3::/32 AMT [True], 2001:4:112::/48 AS112-v6 [True], 2001:10::/28 Deprecated (ORCHID) [blank],
//   2001:20::/28 ORCHIDv2 [True], 2001:30::/28 Drone Remote ID DETs [True]; 2001:db8::/32 Documentation [False]; 2002::/16 6to4 [N/A];
//   2620:4f:8000::/48 Direct Delegation AS112 Service [True]; 3fff::/20 Documentation [False].
// Refused: the whole of 2001::/23 (Teredo embeds an IPv4 address; its few globally reachable anycast entries are no plugin host),
// 2001:db8::/32, 2002::/16 (6to4 embeds an IPv4 address) and 3fff::/20. 2620:4f:8000::/48 stays public, as the registry marks it.
import * as net from 'node:net';

type Block = { bytes: number[]; bits: number };

/** The address as bytes (4 or 16), or null. `a` has passed net.isIPv4 or net.isIPv6 and carries no zone id. */
function v4Bytes(a: string): number[] { return a.split('.').map(Number); }
function v6Bytes(a: string): number[] | null {
  let s = a;
  const last = s.slice(s.lastIndexOf(':') + 1);
  if (last.includes('.')) { // a dotted IPv4 tail: two groups
    if (!net.isIPv4(last)) return null;
    const q = v4Bytes(last);
    s = s.slice(0, s.length - last.length) + ((q[0] << 8) | q[1]).toString(16) + ':' + ((q[2] << 8) | q[3]).toString(16);
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const groups = parts.length === 2 ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head;
  if (groups.length !== 8 || !groups.every(g => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.flatMap(g => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
}
const block = (prefix: string, bits: number): Block => ({ bytes: net.isIPv4(prefix) ? v4Bytes(prefix) : v6Bytes(prefix)!, bits });
const inside = (b: number[], k: Block): boolean => {
  for (let i = 0; i < k.bits; i++) {
    const m = 0x80 >> (i & 7);
    if ((b[i >> 3] & m) !== (k.bytes[i >> 3] & m)) return false;
  }
  return true;
};

const V4_REFUSED: Block[] = [
  block('0.0.0.0', 8), block('10.0.0.0', 8), block('100.64.0.0', 10), block('127.0.0.0', 8), block('169.254.0.0', 16),
  block('172.16.0.0', 12), block('192.0.0.0', 24), block('192.0.2.0', 24), block('192.88.99.0', 24), block('192.168.0.0', 16),
  block('198.18.0.0', 15), block('198.51.100.0', 24), block('203.0.113.0', 24), block('224.0.0.0', 4), block('240.0.0.0', 4),
  block('255.255.255.255', 32),
];
const V6_GLOBAL = block('2000::', 3);
const V6_REFUSED: Block[] = [block('2001::', 23), block('2001:db8::', 32), block('2002::', 16), block('3fff::', 20)];

/**
 * True only for a global unicast address by the rules above. An address in brackets is read without them; a zone id, a name, a
 * malformed address or a non-string is never public.
 */
export function isPublicAddress(ip: string): boolean {
  if (typeof ip !== 'string') return false;
  const br = /^\[([^\]]*)\]$/.exec(ip);
  const a = br ? br[1] : ip;
  if (a.includes('%')) return false;
  if (!br && net.isIPv4(a)) { const b = v4Bytes(a); return !V4_REFUSED.some(k => inside(b, k)); }
  if (!net.isIPv6(a)) return false;
  const b = v6Bytes(a);
  return b !== null && inside(b, V6_GLOBAL) && !V6_REFUSED.some(k => inside(b, k));
}
