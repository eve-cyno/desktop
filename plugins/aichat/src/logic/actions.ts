// The hook for actions on an answer (D-C: "Show on map"). Nothing registers in D-A and the board draws no place for one, so the chat view does not
// use it yet. A registered action is offered for an assistant item that has text.
import type { ChatItem } from './history.js';

export type ChatAction = { id: string; label: string; run(item: ChatItem): void };

let registry: ChatAction[] = [];

/** The same `id` replaces the earlier action. */
export function registerAction(a: ChatAction): void {
  registry = [...registry.filter((x) => x.id !== a.id), a];
}

export function actionsFor(item: ChatItem): ChatAction[] {
  return item.role === 'assistant' && item.text !== '' ? [...registry] : [];
}

/** For tests. */
export function resetActions(): void { registry = []; }
