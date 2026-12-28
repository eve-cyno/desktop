// Test-only hub table port: reads test/fixtures/market-hubs.json (invented prices, real type ids). Never imported by src/ (hub-basis.test.ts checks).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HubTablePort } from '../../src/ports.js';

// The tests run from build/test; the fixture is data, so it is read from the source tree: build/test/fakes -> plugins/assets/test/fixtures.
const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '..', '..', '..', 'test', 'fixtures', 'market-hubs.json');

export function fixtureHubTable(): unknown { return JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown; }
export const fixtureHubTablePort: HubTablePort = { async get() { return { ok: true, version: 'fixture', body: fixtureHubTable() }; } };
