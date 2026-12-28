// The main window's dialog (wizard.ts) takes over a re-authorisation asked for by a hover card or an overview row, so the dialog shows the
// start (the keychain wait) and any failure before the browser opens. Pages without the dialog (the overview window) leave the hook empty
// and ask the host, which opens the dialog in the main window.
import { call } from './bridge.js';

export const reauthHook: { run?: (characterId: number) => void; /** Settings > Characters' Turn on (the main window's dialog only). */ turnOn?: (characterId: number, pluginId: string, group: string) => void } = {};

/** Starts the re-authorisation of one character: in the dialog when this page has one, else through the host. */
export function reauthCharacter(characterId: number): void {
  if (reauthHook.run) reauthHook.run(characterId);
  else void call('round.reauth', { characterId }).catch(() => {});
}

/**
 * Settings > Characters' Turn on: the dialog re-authorises that character and the host adds the plugin's per-character scopes of the
 * line's `group` (a plugin holding both groups has two lines, each Turn on asks its own). Main window only.
 */
export function turnOnCharacter(characterId: number, pluginId: string, group: string): void {
  reauthHook.turnOn?.(characterId, pluginId, group);
}
