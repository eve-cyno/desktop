// The window of failed ESI answers shared by every Industry reader of the structure routes and the corporation import: the corporation
// import (corp.ts), the used-structures reader (used.ts), the structure-market reader (prices/structure.ts: one slot per page, at most
// STRUCTURE_FAILED_SHARE held at once, requests out and failed answers together, so the others always find the rest) and the single
// structure reads, the editor's (ui/facilities.ts readStructure) and the market picker's name read (ui/market.ts name), each through
// its own slottedEsi port below: one slot per read; with none free it sends nothing and says when to try again.
// The broker (cynod internal/broker budget.go, broker.go recordBudget) pauses the whole plugin for 60 s at its 30th non-2xx answer in 60 s
// (ErrorBudget; a 304 does not count, nor an answer served from its cache without a request) and at its 20th 403 on the structure routes
// (StructureDenyBudget), /universe/structures and /markets/structures together. Every reader takes a slot before each
// request; at most FAILED_MAX slots are held in FAILED_WINDOW_MS, so the sum over the slot-taking readers stays well under both budgets
// (test/budget-share.test.ts). A slot is open while its request is out; a 2xx or 304
// answer gives it back, any other answer or a thrown error closes it (kept until it leaves the window). A throw keeps the slot even when
// the host threw before sending (the reader cannot tell the two apart; the structure-market reader gives it back for a character the host
// refuses without asking ESI): the window errs on the side of the broker's budget. With no slot
// free a reader sends nothing more and is told how long until one frees. The window runs on a monotonic clock (performance.now) by
// default; an entry ahead of an injected clock that jumped back is held one full window from now. It is kept in memory for the life of
// the plugin.
import type { EsiResult } from '@eve-cyno/plugin-api';
import type { StructureEsi } from './prefill.js';

/** The most failed answers (and requests still out) in one window, over every reader: under 20 and well under 30. */
export const FAILED_MAX = 15;
/** The broker's 60 s window plus a margin. */
export const FAILED_WINDOW_MS = 65_000;

/** A slot: `at` is when it was taken (while `open`, its request is out) or when its answer failed. */
export type Slot = { at: number; open: boolean };
const slots: Slot[] = [];

/** The default clock: monotonic, so a wall-clock jump never frees the window. */
export const monotonic = (): number => performance.now();

/** Drops the closed slots past the window; holds any slot ahead of `now` (a clock that jumped back) one full window from `now`. */
function prune(now: number): void {
  for (let i = slots.length - 1; i >= 0; i--) {
    const s = slots[i]!;
    if (s.at > now) s.at = now;
    else if (!s.open && s.at <= now - FAILED_WINDOW_MS) slots.splice(i, 1);
  }
}

/** The ms until the next slot frees: the oldest closed slot's end; an open one frees no sooner than a full window from now. */
function waitOf(now: number): number {
  let end = Infinity;
  for (const s of slots) end = Math.min(end, (s.open ? now : s.at) + FAILED_WINDOW_MS);
  return Math.max(0, Math.ceil(end - now));
}

/** Takes a slot for one request, or answers the ms to wait when none is free (nothing may be sent then). */
export function takeSlot(now: number): Slot | { waitMs: number } {
  prune(now);
  if (slots.length >= FAILED_MAX) return { waitMs: waitOf(now) };
  const s: Slot = { at: now, open: true };
  slots.push(s);
  return s;
}

/** The ms until the window has a free slot, 0 when it has one now; takes nothing. */
export function windowWait(now: number): number {
  prune(now);
  return slots.length >= FAILED_MAX ? waitOf(now) : 0;
}

/** Gives a slot back: its request answered 2xx or 304, or was never sent. */
export function freeSlot(s: Slot): void {
  const i = slots.indexOf(s);
  if (i >= 0) slots.splice(i, 1);
}

/** Closes a slot: its answer failed (another status, or a thrown error). It stays until it leaves the window. */
export function closeSlot(s: Slot, now: number): void {
  s.open = false;
  s.at = now;
}

/** Settles a slot by its answer's status. */
export function settleSlot(s: Slot, status: number, now: number): void {
  if ((status >= 200 && status < 300) || status === 304) freeSlot(s); else closeSlot(s, now);
}

/**
 * A structure port whose every request takes a slot first and settles it by its answer (a throw closes it). With no slot free it sends
 * nothing and throws; `waitMs` then tells the ms until one frees (0 while every request found a slot). One per read, so one read's
 * refusal never shows on another's answer.
 */
export function slottedEsi(port: StructureEsi, now: () => number = monotonic): { esi: StructureEsi; waitMs(): number } {
  let wait = 0;
  return {
    waitMs: () => wait,
    esi: {
      granted: () => port.granted(),
      async get(path) {
        const slot = takeSlot(now());
        if (!('open' in slot)) { wait = slot.waitMs; throw new Error('industry: no slot free in the window of failed ESI answers'); }
        let r: EsiResult;
        try { r = await port.get(path); } catch (e) { closeSlot(slot, now()); throw e; }
        settleSlot(slot, r.status, now());
        return r;
      },
    },
  };
}

/** Tests only: empties the window. */
export function resetBudgetForTests(): void {
  slots.length = 0;
}
