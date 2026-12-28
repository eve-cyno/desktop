// Doctrine file convention, pure text scanning. Was red until src/logic/doctrine.ts existed.
// API pinned here:
//   scanDoctrine(text: string): DoctrineBlock[]        one entry per header line of the real engine's rule (`eftHeader`: `[Hull, Name`, the closing `]` optional; empty-slot lines like `[Empty High slot]` are not headers), in file order
//   DoctrineBlock = { index: number (0-based position among the blocks); header: string (the header line without `[` and a closing `]`);
//                     line: number (1-based line of the header, equals the engine's ParsedFit.line; the importer pairs by it); meta: { doctrine?: string; role?: string; source?: string; author?: string };
//                     comments: string[] (every other `//` line of this block, trimmed, WITH the leading `//`, in file order) }
// Rules: the `//` lines in the run directly above a header (separated from the previous fit only by blank and `//` lines) belong to that header; a `//` line
// after the header's first item line belongs to the same fit. `// doctrine: X` sets meta.doctrine for this and every following block until the next doctrine line;
// role, source and author apply to the next header only. Keys are matched case-insensitively and the value is trimmed. A `//` line that is not one of the
// four keys is kept in `comments`. The meta lines themselves are not repeated in `comments`. The engine parser already skips `//` lines, so the text stays valid EFT.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanDoctrine } from '../src/logic/doctrine.js';
import { createFakeEngine } from '../src/engine/fake.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'eft');   // build/test -> plugin root
const eft = (name: string): string => readFileSync(join(dir, name), 'utf8');

describe('doctrine meta spans (11.2)', () => {
  const text = [
    '// doctrine: Shield Gila', '// role: DPS', '// source: https://example.invalid/a', '// author: Alpha',
    '[Rifter, One]', 'Gyrostabilizer II', '',
    '[Rifter, Two]', 'Gyrostabilizer II', '',
    '// role: Tackle',
    '[Rifter, Three]', 'Gyrostabilizer II', '',
    '// doctrine: Armor Vexor',
    '[Vexor, Four]', 'Heat Sink II', '',
    '[Vexor, Five]', 'Heat Sink II',
  ].join('\n');
  const blocks = scanDoctrine(text);

  test('one block per header, in order, with the header text and its 1-based line', () => {
    assert.deepEqual(blocks.map((b) => b.header), ['Rifter, One', 'Rifter, Two', 'Rifter, Three', 'Vexor, Four', 'Vexor, Five']);
    assert.deepEqual(blocks.map((b) => b.index), [0, 1, 2, 3, 4]);
    assert.equal(blocks[0]!.line, 5);
  });
  test('a doctrine line applies to every following fit until the next doctrine line', () => {
    assert.deepEqual(blocks.map((b) => b.meta.doctrine), ['Shield Gila', 'Shield Gila', 'Shield Gila', 'Armor Vexor', 'Armor Vexor']);
  });
  test('role, source and author apply to the next fit only', () => {
    assert.deepEqual(blocks[0]!.meta, { doctrine: 'Shield Gila', role: 'DPS', source: 'https://example.invalid/a', author: 'Alpha' });
    assert.deepEqual(blocks[1]!.meta, { doctrine: 'Shield Gila' });
    assert.deepEqual(blocks[2]!.meta, { doctrine: 'Shield Gila', role: 'Tackle' });
    assert.deepEqual(blocks[3]!.meta, { doctrine: 'Armor Vexor' });
  });
  test('meta lines are consumed: they do not show up as comments', () => {
    for (const b of blocks) assert.deepEqual(b.comments, []);
  });
  test('a file without any doctrine line has no doctrine on any block', () => {
    const b = scanDoctrine('[Rifter, A]\nGyrostabilizer II\n\n[Rifter, B]\nGyrostabilizer II\n');
    assert.deepEqual(b.map((x) => x.meta), [{}, {}]);
  });
  test('keys are case-insensitive and values are trimmed', () => {
    const b = scanDoctrine('//   Doctrine:   Spaced Out  \n// ROLE:Logi\n[Rifter, A]\nGyrostabilizer II\n');
    assert.deepEqual(b[0]!.meta, { doctrine: 'Spaced Out', role: 'Logi' });
  });
});

describe('unknown // lines are kept (11.2)', () => {
  test('an unknown line above a header is kept on that fit, with its //, and does not end the doctrine span', () => {
    const b = scanDoctrine('// doctrine: D\n// note: keep an eye on cap\n[Rifter, A]\nGyrostabilizer II\n\n[Rifter, B]\nGyrostabilizer II\n');
    assert.deepEqual(b[0]!.comments, ['// note: keep an eye on cap']);
    assert.deepEqual(b[1]!.comments, []);
    assert.equal(b[1]!.meta.doctrine, 'D');
  });
  test('a // line inside a fit body belongs to that fit', () => {
    const b = scanDoctrine('[Rifter, A]\nGyrostabilizer II\n// swap for a web when solo\nHeat Sink II\n\n[Rifter, B]\nHeat Sink II\n');
    assert.deepEqual(b[0]!.comments, ['// swap for a web when solo']);
    assert.deepEqual(b[1]!.comments, []);
  });
  test('comments above the first header belong to the first fit; comments after the last item line of the last fit belong to it', () => {
    const b = scanDoctrine('// just a remark\n[Rifter, A]\nGyrostabilizer II\n// trailing\n');
    assert.deepEqual(b[0]!.comments, ['// just a remark', '// trailing']);
  });
  test('an Empty slot line is not a header', () => {
    const b = scanDoctrine('[Rifter, A]\n[Empty High slot]\nGyrostabilizer II\n');
    assert.equal(b.length, 1);
  });
  test('no header at all gives no blocks', () => {
    assert.deepEqual(scanDoctrine(eft('broken.txt')), []);
    assert.deepEqual(scanDoctrine(''), []);
  });
  test('CRLF text scans the same as LF text', () => {
    const lf = '// doctrine: D\n[Rifter, A]\nGyrostabilizer II\n';
    assert.deepEqual(scanDoctrine(lf.replace(/\n/g, '\r\n')), scanDoctrine(lf));
  });
});

describe('the doctrine fixtures', () => {
  test('doctrine-40.eft: 40 blocks in 4 doctrines of 10, and the same count as the engine parser sees', async () => {
    const text = eft('doctrine-40.eft');
    const blocks = scanDoctrine(text);
    assert.equal(blocks.length, 40);
    const per = new Map<string, number>();
    for (const b of blocks) per.set(b.meta.doctrine!, (per.get(b.meta.doctrine!) ?? 0) + 1);
    assert.deepEqual([...per], [['Shield Caracal', 10], ['Armor Thorax', 10], ['Kite Stabber', 10], ['Drone Vexor', 10]]);
    const parsed = await createFakeEngine().parse(text);
    assert.equal(parsed.fits.length, blocks.length);
    assert.deepEqual(parsed.fits.map((f) => f.name), blocks.map((b) => b.header.slice(b.header.indexOf(',') + 1).trim()));
  });
  test('doctrine-40.eft: the meta lines of the fixture land on the intended fits only', () => {
    const b = scanDoctrine(eft('doctrine-40.eft'));
    assert.deepEqual(b[0]!.meta, { doctrine: 'Shield Caracal', role: 'DPS', source: 'https://example.invalid/doctrine/shield-caracal', author: 'Fixture Fleet Author' });
    assert.equal(b[1]!.meta.role, undefined);
    assert.equal(b[12]!.meta.author, 'Second Fixture Author');
    assert.equal(b[13]!.meta.author, undefined);
    assert.equal(b[34]!.meta.role, 'Logi');
    assert.deepEqual(b[21]!.comments, ['// note: keep an eye on cap']);
    assert.equal(b.filter((x) => x.comments.length).length, 1);
  });
});

describe('the engine header rule (FM-I2)', () => {
  const text = '[Title]\n// author: A\n[Rifter, X]\n1MN Afterburner II\n// author: B\n[Hawk, Y\nHeat Sink II\n';
  test('a title line without a comma is no header: the author above each fit lands on that fit, by the lines the engine reports', async () => {
    const blocks = scanDoctrine(text);
    assert.deepEqual(blocks.map((b) => [b.line, b.meta.author]), [[3, 'A'], [6, 'B']]);
    const parsed = (await createFakeEngine().parse(text)).fits;
    assert.deepEqual(parsed.map((f) => f.line), blocks.map((b) => b.line), 'the fake engine and the scanner agree on the header lines');
  });
  test('a header without its closing bracket, and one with text after it, keep their meta', () => {
    const b = scanDoctrine('// role: Tackle\n[Rifter, A\nGyrostabilizer II\n// role: Logi\n[Rifter, B] trailing words\nGyrostabilizer II\n');
    assert.deepEqual(b.map((x) => [x.line, x.meta.role]), [[2, 'Tackle'], [5, 'Logi']]);
  });
  test('a Markdown fence line is skipped and does not flush the comments above the next header', () => {
    const b = scanDoctrine('// author: A\n```\n[Rifter, A]\nGyrostabilizer II\n```\n');
    assert.deepEqual(b.map((x) => x.meta.author), ['A']);
  });
});
