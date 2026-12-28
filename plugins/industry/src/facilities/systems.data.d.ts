// Types of systems.data.js, which scripts/build.mjs writes into the build output from the host's universe pack (scripts/systems-data.mjs).
// The module itself is never in the source tree.
import type { Security } from './model.js';

/** Every solar system of the universe pack as [id, name, security class], ids ascending. The pack has no wormhole systems. */
export declare const SYSTEMS: ReadonlyArray<readonly [id: number, name: string, security: Security]>;
