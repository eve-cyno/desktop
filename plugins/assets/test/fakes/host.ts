import type { CharactersPort, Clock, DataPort, DbPort, EsiPort, PermissionsPort, SettingsPort } from '../../src/ports.js';
import { FakeCharacters } from './characters.js';
import { FakeClock } from './clock.js';
import { FakeData } from './data.js';
import { FakeDb, type FakeDbOptions } from './db.js';
import { FakeEsi, type FakeEsiOptions } from './esi.js';
import { FakeFiles, type FakeFilesOptions } from './files.js';
import { FakePermissions, type FakePermissionsOptions } from './permissions.js';
import { FakeServices, type FakeServicesOptions } from './services.js';
import { FakeSettings } from './settings.js';
import { FakeTheme } from './theme.js';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { TypesPackOptions } from '../fixtures/packs.js';

// What the plugin codes against. Declared here until src/ports.ts carries it; structurally the same.
export interface HostPort { esi: EsiPort; db: DbPort; data: DataPort; characters: CharactersPort; settings: SettingsPort; clock: Clock; rand: () => number; permissions?: PermissionsPort }
// The ports `files` (saveText and the 1.13.0 stream save) and `services` (the provider side) are fakes of their own, wired below.

// Options only grow: a new field is added here and a default never changes.
export interface FakeHostOptions {
  /** Virtual clock start (ms). Default 0. */
  start?: number;
  timeZone?: string;
  /** Seed of `rand`. Default 1. */
  seed?: number;
  characters?: { id: number; name: string }[];
  settings?: Record<string, unknown>;
  esi?: FakeEsiOptions;
  /** `now` defaults to the virtual clock. */
  db?: FakeDbOptions;
  types?: TypesPackOptions;
  /** The host theme `theme.get()` answers. Default: the dark HOST_DARK. */
  theme?: ThemeInfo;
  /** The stream-save fake (test/fakes/files.ts). */
  files?: FakeFilesOptions;
  /** The services broker fake (test/fakes/services.ts); it reads the manifest of plugin.json. */
  services?: FakeServicesOptions;
  /** The permissions fake (test/fakes/permissions.ts). When given, the fake ESI also checks the plugin-level grant of a scope (before the token); otherwise it does not. */
  permissions?: FakePermissionsOptions;
}

/** `theme` is the host's `eveCyno.theme` (not part of HostPort: the page reads it from the global, src/theme.ts). */
export type FakeHost = HostPort & { clock: FakeClock; esi: FakeEsi; db: FakeDb; data: FakeData; characters: FakeCharacters; settings: FakeSettings; theme: FakeTheme; files: FakeFiles; services: FakeServices; permissions: FakePermissions };

/** mulberry32: small, seeded, uniform in [0, 1). */
export function seededRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fakeHost(o: FakeHostOptions = {}): FakeHost {
  const clock = new FakeClock(o.start ?? 0, o.timeZone);
  const permissions = new FakePermissions(o.permissions);
  const esi = new FakeEsi(clock, o.esi);
  if (o.permissions) esi.pluginScopes = () => permissions.grantedScopes();
  return {
    clock,
    esi,
    permissions,
    db: new FakeDb({ now: () => clock.now(), ...o.db }),
    data: new FakeData(o.types),
    characters: new FakeCharacters(o.characters),
    settings: new FakeSettings(o.settings),
    theme: new FakeTheme(o.theme),
    files: new FakeFiles(o.files),
    services: new FakeServices(o.services),
    rand: seededRand(o.seed ?? 1),
  };
}
