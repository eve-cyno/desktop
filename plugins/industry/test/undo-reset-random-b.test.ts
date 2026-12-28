// Part 2 of 3 of the random Undo and Reset sequences (the seeds with seed % 3 === 1); the code and the story are in fakes/undo-random.ts.
// It also runs six of the 18 sequences that leave the page for Review (seeds 7 to 12; REVIEW_SEED=<n>, REVIEW_RUNS=<n>).
// The parts are three files so that node --test runs them side by side. UNDO_SEED=<n> runs one sequence alone (in the part that holds it; the others run it too).
import { test } from 'node:test';
import { reviewRandom, undoResetRandom, waitingChoices } from './fakes/undo-random.js';

test('random Undo and Reset sequences end with the figures of a new wizard on the stored draft (2/3)', async (t) => { await undoResetRandom(t, 1, 3); });

test('random sequences that leave Build or buy for Review and come back keep the change line, its Undo and its Reset (2/3)', async (t) => { await reviewRandom(t, 1, 3); });

test('choices still waiting behind one that is being planned count when the page is left: Review, the draft and the line have them all', async (t) => { await waitingChoices(t); });
