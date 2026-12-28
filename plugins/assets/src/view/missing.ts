// Missing host feature. Ported from frames 7.1-7.4 of design/board-sync-2026-11-03.html: the whole page is the message, `.as` holding one
// `.as-empty` (alert icon, title, one paragraph): no toolbar, status line or tabs, because nothing below them can work. No button: the fix is outside the plugin.
import { el, type DocLike } from './dom.js';
import { emptyBlock } from './empty.js';
import { S42 } from '../strings.js';
import type { HostFeature } from '../host.js';

export function createMissing<D extends DocLike>(doc: D, feature: HostFeature): { root: ReturnType<D['createElement']> } {
  return { root: el(doc, 'div', { class: 'as' }, [emptyBlock(doc, 'alert', S42.title, S42.body(feature))]) };
}
