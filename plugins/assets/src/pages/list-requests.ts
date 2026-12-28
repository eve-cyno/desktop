// Request and answer over the list client for the views that wait on a promise: the tree and the details. One counter makes the gens
// (the loader uses it too); an answer settles every request of its channel up to its gen, because the client drops the answers of older gens.
//   tree: the newest answer stands in for the older requests (the view drops what is not its newest itself)
//   detail: an older request gets null; only the newest gets the fields
// A Worker that is lost (fallback after it was ready) settles what was in flight with an error, so no view waits for an answer that cannot come.
import type { Channel, ListClient } from './worker-client.js';
import type { Msg, TreeContentsReply, TreeRowsMsg, WorkerMsg } from '../worker/protocol.js';
import type { TreeClient, TreePage } from '../view/tree.js';
import type { DetailData, DetailsClient } from '../view/details.js';

/** A Worker `error` as a rejection: `message` is the code; `text` is the sentence for the user where the Worker sent one (`This pattern is not valid: ...`). */
export class WorkerError extends Error {
  constructor(readonly code: string, readonly text?: string) { super(code); }
}

interface Waiter { gen: number; settle(m: WorkerMsg, own: boolean): void; fail(e: Error): void }

export class Requests {
  private gen = 0;
  private readonly waiting = new Map<Channel, Waiter[]>();

  constructor(readonly client: ListClient) {
    client.onMessage((m) => this.answer(m));
  }

  /** A new gen, greater than any before. */
  readonly nextGen = (): number => ++this.gen;

  private ask(channel: Channel, build: (gen: number) => Msg, settle: Waiter['settle']): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const gen = this.nextGen();
      const list = this.waiting.get(channel) ?? [];
      list.push({ gen, settle: (m, own) => { settle(m, own); resolve(); }, fail: reject });
      this.waiting.set(channel, list);
      this.client.send(build(gen));
    });
  }

  private answer(m: WorkerMsg): void {
    if (m.type === 'tree-rows') this.settleUpTo('tree', m.gen, m);
    else if (m.type === 'detail') this.settleUpTo('detail', m.gen, m);
    else if (m.type === 'tree-contents') this.settleUpTo('contents', m.gen, m);
    else if (m.type === 'error' && m.of !== 'worth') { // a Worth error belongs to the Worth page; it settles no tree or detail request, whatever its gen
      for (const [ch, list] of this.waiting) {
        const rest = list.filter((w) => w.gen > m.gen);
        for (const w of list) if (w.gen <= m.gen) w.fail(new WorkerError(m.code, m.text));
        this.waiting.set(ch, rest);
      }
    }
  }
  private settleUpTo(channel: Channel, gen: number, m: WorkerMsg): void {
    const list = this.waiting.get(channel) ?? [];
    this.waiting.set(channel, list.filter((w) => w.gen > gen));
    for (const w of list) if (w.gen <= gen) w.settle(m, w.gen === gen);
  }

  /** The Worker was lost: nobody waits for an answer any more. */
  abortAll(): void {
    for (const list of this.waiting.values()) for (const w of list) w.fail(new Error('worker lost'));
    this.waiting.clear();
  }

  /** The tree view's side of `tree-mode`, `tree-toggle`, `tree-expand` and `tree-window`. */
  tree(): TreeClient {
    const rows = (build: (gen: number) => Msg): Promise<TreePage> => {
      let page: TreePage | null = null;
      return this.ask('tree', build, (m) => { const t = m as TreeRowsMsg; page = { start: t.start, total: t.total, rows: t.rows }; })
        .then(() => page!);
    };
    return {
      setMode: (mode) => rows((gen) => ({ type: 'tree-mode', gen, mode })),
      toggle: (key, open, all) => rows((gen) => ({ type: 'tree-toggle', gen, key, open, ...(all === undefined ? {} : { all }) })),
      expandAll: () => rows((gen) => ({ type: 'tree-expand', gen, all: true })),
      collapseAll: () => rows((gen) => ({ type: 'tree-expand', gen, all: false })),
      window: (start, count) => rows((gen) => ({ type: 'tree-window', gen, start, count })),
    };
  }

  /** everything inside the tree node `key`, as [type id, quantity] stacks and the number of rows; null when the node is gone or a newer request replaced this one. */
  treeContents(key: string): Promise<{ items: number; stacks: Array<[number, number]> } | null> {
    let out: { items: number; stacks: Array<[number, number]> } | null = null;
    return this.ask('contents', (gen) => ({ type: 'tree-contents', gen, key }), (m, own) => { const t = m as TreeContentsReply; out = own && t.found ? { items: t.items, stacks: t.stacks } : null; }).then(() => out);
  }

  /** The details panel's side of `detail`: by row index (open) or by identity (follow the open item; an item that is gone is null). */
  details(): DetailsClient {
    const detail = (build: (gen: number) => Msg): Promise<DetailData | null> => {
      let out: DetailData | null = null;
      return this.ask('detail', build, (m, own) => { out = own ? ((m as { fields: DetailData }).fields) : null; }).then(() => out, () => null);
    };
    return {
      detail: (row) => detail((gen) => ({ type: 'detail', gen, row })),
      find: (holder, itemId) => detail((gen) => ({ type: 'detail', gen, holder, itemId })),
    };
  }
}
