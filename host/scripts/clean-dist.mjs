// Removes the whole dist/ before a build, so a deleted source file (a retired preload, a renderer page) cannot ship from an old build.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

fs.rmSync(path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'dist'), { recursive: true, force: true });
