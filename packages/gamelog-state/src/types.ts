export type { GameEvent, GameEventKind, GameEventFamily } from '@eve-cyno/plugin-api';

/** What a status chip shows, from nothing to most urgent. */
export type Level = 'none' | 'info' | 'ok' | 'attention' | 'alert';
