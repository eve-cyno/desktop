// Part 3 of 3 of the random Undo and Reset sequences (the seeds with seed % 3 === 2); the code and the story are in fakes/undo-random.ts.
// It also runs six of the 18 sequences that leave the page for Review (seeds 13 to 18; REVIEW_SEED=<n>, REVIEW_RUNS=<n>).
// The parts are three files so that node --test runs them side by side. UNDO_SEED=<n> runs one sequence alone (in the part that holds it; the others run it too).
import { test } from 'node:test';
import { reviewRandom, undoResetRandom } from './fakes/undo-random.js';

test('random Undo and Reset sequences end with the figures of a new wizard on the stored draft (3/3)', async (t) => { await undoResetRandom(t, 2, 3); });

test('random sequences that leave Build or buy for Review and come back keep the change line, its Undo and its Reset (3/3)', async (t) => { await reviewRandom(t, 2, 3); });
