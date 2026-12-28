import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatItem } from '../src/logic/history.js';
import { answerMarkdown, copiedNote, exportMarkdown } from '../src/logic/exportmd.js';

const DATE = '2026-11-12';
const FOOT = '\n---\nExported from EVE-Cyno · https://eve-cyno.dev · 2026-11-12\nEVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const SDE = { name: 'EVE Static Data Export (via Fuzzwork)', url: 'https://www.fuzzwork.co.uk/dump/', license: 'Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises' };

const user = (text: string): ChatItem => ({ role: 'user', text, tools: [], state: 'done', notices: [] });
const asst = (text: string, tools: ChatItem['tools'] = [], extra: Partial<ChatItem> = {}): ChatItem => ({ role: 'assistant', text, tools, state: 'done', notices: [], ...extra });

const Q1 = "Can you fit a Rifter for solo PvP in lowsec? I'm an Alpha with about 2M SP.";
const A1 = 'A Rifter fits three 150mm autocannons and a rocket launcher on Alpha skills. Use an afterburner, a scrambler and a web in the mid slots.';
const rifter = (): ChatItem[] => [user(Q1), asst(A1, [
  { tool: 'get_hull_facts', ok: true, attribution: [SDE] },
  { tool: 'get_required_skills', ok: true, attribution: [SDE] },
  { tool: 'get_market_price', ok: false, reason: 'not_found', attribution: [] },
])];

test("exports the desktop sample's steps with the live attribution text (the board still shows the older text)", () => {
  const md = exportMarkdown({ title: 'Rifter fit for an Alpha pilot', items: rifter(), steps: true, date: DATE });
  assert.equal(md, [
    '# Rifter fit for an Alpha pilot', '',
    `> ${Q1}`, '', A1, '',
    '## Steps', '',
    '1. `get_hull_facts` · Done',
    '   - Source: EVE Static Data Export (via Fuzzwork) (Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises) https://www.fuzzwork.co.uk/dump/',
    '2. `get_required_skills` · Done',
    '   - Source: EVE Static Data Export (via Fuzzwork) (Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises) https://www.fuzzwork.co.uk/dump/',
    '3. `get_market_price` · No result',
    '   - Reason: The data API has no such tool.',
  ].join('\n') + '\n' + FOOT);
});

test('answers only has no steps section', () => {
  const md = exportMarkdown({ title: 'T', items: rifter(), steps: false, date: DATE });
  assert.equal(md, `# T\n\n> ${Q1}\n\n${A1}\n${FOOT}`);
  assert.ok(!md.includes('## Steps') && !md.includes('get_hull_facts'));
});

test('a step-less answer writes no steps heading even with steps on', () => {
  const md = exportMarkdown({ title: 'T', items: [user('q'), asst('a')], steps: true, date: DATE });
  assert.ok(!md.includes('## Steps'));
});

test('conversation of three pairs', () => {
  const items = [user('q1'), asst('a1'), user('q2'), asst('a2'), user('q3'), asst('a3')];
  const md = exportMarkdown({ title: 'Three', items, steps: false, date: DATE });
  assert.equal(md, `# Three\n\n> q1\n\na1\n\n---\n\n> q2\n\na2\n\n---\n\n> q3\n\na3\n${FOOT}`);
  assert.equal(md.split('\n\n---\n\n').length, 3);
  assert.equal(md.split('Exported from EVE-Cyno').length, 2);
});

test('answerMarkdown writes the pair at the index only', () => {
  const items = [user('q1'), asst('a1'), user('q2'), asst('a2')];
  const md = answerMarkdown({ title: 'T', items, index: 3, steps: false, date: DATE });
  assert.equal(md, `# T\n\n> q2\n\na2\n${FOOT}`);
  const withSteps = answerMarkdown({ title: 'T', items: rifter(), index: 1, steps: true, date: DATE });
  assert.ok(withSteps.includes('## Steps') && withSteps.includes('1. `get_hull_facts` · Done'));
});

test('empty title becomes Conversation', () => {
  assert.ok(exportMarkdown({ title: '  ', items: [user('q'), asst('a')], steps: false, date: DATE }).startsWith('# Conversation\n'));
});

test('multi-line question is quoted line by line, pasted text kept', () => {
  const q = '# heading\n| a | b |\n```\ncode\n```\n---';
  const md = exportMarkdown({ title: 'T', items: [user(q), asst('a')], steps: false, date: DATE });
  for (const l of q.split('\n')) assert.ok(md.includes(`\n> ${l}\n`) || md.includes(`> ${l}\n\n`), l);
  assert.ok(md.includes('> # heading\n> | a | b |\n> ```\n> code\n> ```\n> ---\n'));
});

test('answer text is kept as stored, a trailing [aborted]-like text is not touched', () => {
  const a = 'text\n\n---\n\n```\nx\n```\n\n[aborted]';
  const md = exportMarkdown({ title: 'T', items: [user('q'), asst(a)], steps: false, date: DATE });
  assert.ok(md.includes(`\n\n${a}\n${FOOT}`));
});

test('stopped and error items', () => {
  const items = [
    user('q1'), asst('partial', [], { state: 'stopped' }),
    user('q2'), asst('half', [], { state: 'error', error: { code: 'provider_unreachable', message: 'The   connection\nfailed_now' } }),
    user('q3'), asst('', [], { state: 'stopped' }),
  ];
  const md = exportMarkdown({ title: 'T', items, steps: false, date: DATE });
  assert.ok(md.includes('> q1\n\npartial\n\n_The answer stopped before it finished._\n\n---\n\n'));
  assert.ok(md.includes('> q2\n\nhalf\n\n_The connection failed\\_now_\n\n---\n\n'));
  assert.ok(md.includes('> q3\n\n_The answer stopped before it finished._\n'));
});

test('a user message with no reply is written alone', () => {
  const md = exportMarkdown({ title: 'T', items: [user('q1'), asst('a1'), user('q2')], steps: false, date: DATE });
  assert.ok(md.endsWith(`> q2\n${FOOT}`));
});

test('not-run step and step without attribution', () => {
  const items = [user('q'), asst('a', [{ tool: 'x_tool', ok: false, notRun: true, attribution: [] }])];
  const md = exportMarkdown({ title: 'T', items, steps: true, date: DATE });
  assert.ok(md.includes('## Steps\n\n1. `x_tool` · Not run\n'));
  assert.ok(!md.includes('Source:') && !md.includes('Reason:'));
});

test('attribution: license and url only when set, url only when https', () => {
  const items = [user('q'), asst('a', [{ tool: 't', ok: true, attribution: [
    { name: 'A', url: 'https://a.example/x', license: '' },
    { name: 'B', url: 'javascript:alert(1)', license: 'MIT' },
    { name: 'C', url: 'http://c.example', license: '' },
  ] }])];
  const md = exportMarkdown({ title: 'T', items, steps: true, date: DATE });
  assert.ok(md.includes('   - Source: A https://a.example/x\n   - Source: B (MIT)\n   - Source: C\n'));
});

test('escapes tool name, reason and attribution', () => {
  const evil = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) a|b *b* _i_ `c`\nline2';
  const items = [user('q'), asst('a', [{
    tool: 'na`me`\n# x', ok: true,
    attribution: [{ name: evil, url: 'https://e.example/a_b?q=<x>', license: '- lic' }],
  }])];
  const md = exportMarkdown({ title: '# T', items, steps: true, date: DATE });
  const steps = md.slice(md.indexOf('## Steps'));
  assert.ok(steps.includes('1. `name # x` · Done'));
  assert.ok(steps.includes('Source: \\<img src=x onerror=alert(1)\\> \\[x\\](javascript:alert(1)) a\\|b \\*b\\* \\_i\\_ \\`c\\` line2 (\\- lic) https://e.example/a_b?q=%3Cx%3E'));
  assert.ok(md.startsWith('# \\# T\n'));
  assert.ok(!/(^|[^\\])</.test(steps.replace(/`[^`]*`/g, '')));
  const r = exportMarkdown({ title: 'T', items: [user('q'), asst('a', [{ tool: 't', ok: false, reason: 'key_required', attribution: [] }])], steps: true, date: DATE });
  assert.ok(r.includes('   - Reason: This tool needs a data key. Add a free data key in Settings \\> AI.'));
});

test('one-line fields are cut at 300 characters and lose hidden characters', () => {
  const items = [user('q'), asst('a', [{ tool: 't', ok: true, attribution: [{ name: 'n‮' + 'x'.repeat(400), url: '', license: '' }] }])];
  const md = exportMarkdown({ title: 'T', items, steps: true, date: DATE });
  const line = md.split('\n').find((l: string) => l.startsWith('   - Source: '))!;
  assert.equal(line, `   - Source: n${'x'.repeat(299)}`);
});

test('leading digits-dot is escaped', () => {
  const items = [user('q'), asst('a', [{ tool: 't', ok: true, attribution: [{ name: '1. first', url: '', license: '' }] }])];
  assert.ok(exportMarkdown({ title: 'T', items, steps: true, date: DATE }).includes('Source: 1\\. first'));
});

// ---- privacy ---------------------------------------------------------------------------------------------------------------------------------------------
const ALLOWED = new Set(['role', 'text', 'tools', 'state', 'error', 'tool', 'ok', 'reason', 'notRun', 'attribution', 'name', 'url', 'license', 'code', 'message', 'length']);

/** An item whose every read is recorded; stray fields carry secrets (reasoning, ids, provider, model, tool results and arguments). */
function spy(item: ChatItem, reads: Set<string>): ChatItem {
  const rich: Record<string, unknown> = {
    ...item,
    reasoning: 'SECRET-REASONING', thinking: 'SECRET-THINKING', id: 'SECRET-ID', provider: 'SECRET-PROVIDER', model: 'SECRET-MODEL',
    messages: [{ role: 'tool', content: 'SECRET-RESULT' }], args: 'SECRET-ARGS', result: 'SECRET-RESULT',
    tools: item.tools.map((t) => ({ ...t, arguments: 'SECRET-ARGS', args: 'SECRET-ARGS', result: 'SECRET-RESULT', thinking: 'SECRET-THINKING' })),
  };
  const wrap = (o: object): object => new Proxy(o, {
    get(t, k, r) {
      if (typeof k === 'string') reads.add(k);
      const v = Reflect.get(t, k, r);
      return v && typeof v === 'object' && !Array.isArray(v) && k !== 'attribution' ? wrap(v) : v;
    },
  });
  const out = wrap(rich) as { tools: object[] };
  out.tools = (rich.tools as object[]).map(wrap);
  return out as unknown as ChatItem;
}

for (const steps of [false, true]) {
  test(`never reads messages, ids, provider, model or reasoning (steps=${steps})`, () => {
    const reads = new Set<string>();
    const items = [...rifter(), user('q2'), asst('half', [], { state: 'error', error: { code: 'provider_unreachable', message: 'boom' } })].map((i) => spy(i, reads));
    const md = exportMarkdown({ title: 'T', items, steps, date: DATE });
    const one = answerMarkdown({ title: 'T', items, index: 1, steps, date: DATE });
    for (const out of [md, one]) assert.ok(!/SECRET/.test(out), out);
    const bad = [...reads].filter((k) => !ALLOWED.has(k));
    assert.deepEqual(bad, []);
  });
}

test('a conversation object is never needed: stray top-level fields do not leak', () => {
  const conv = { id: 'SECRET-ID', provider: 'SECRET-PROVIDER', model: 'SECRET-MODEL', title: 'T', items: rifter(), messages: [{ content: 'SECRET-MSG' }] };
  const md = exportMarkdown({ title: conv.title, items: conv.items, steps: true, date: DATE });
  assert.ok(!/SECRET/.test(md));
});

// ---- copied note -----------------------------------------------------------------------------------------------------------------------------------------
test('copied note counts and rounds', () => {
  assert.equal(copiedNote('a'.repeat(800), 3), 'Copied 3 messages, 0.8 kB.');
  assert.equal(copiedNote('a'.repeat(800), 1), 'Copied 1 message, 0.8 kB.');
  assert.equal(copiedNote('a'.repeat(9949), 2), 'Copied 2 messages, 9.9 kB.');
  assert.equal(copiedNote('a'.repeat(9960), 2), 'Copied 2 messages, 10 kB.');
  assert.equal(copiedNote('a'.repeat(96400), 8), 'Copied 8 messages, 96 kB.');
  assert.equal(copiedNote('a'.repeat(96600), 8), 'Copied 8 messages, 97 kB.');
});

test('copied note counts UTF-8 bytes', () => {
  assert.equal(copiedNote('é'.repeat(500), 2), 'Copied 2 messages, 1.0 kB.');
});

// ---- hostile answers -------------------------------------------------------------------------------------------------------------------------------------
const srcLine = (md: string): string => md.split('\n').find((l) => l.startsWith('   - Source: ')) ?? '';
const withSource = (name: string, url = '', license = ''): string =>
  exportMarkdown({ title: 'T', items: [user('q'), asst('a', [{ tool: 't', ok: true, attribution: [{ name, url, license }] }])], steps: true, date: DATE });

test('review 1: the 300-character cut never splits a surrogate pair', () => {
  const line = srcLine(withSource('x'.repeat(299) + '\u{1F680}'));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(line), JSON.stringify(line.slice(-6)));
});

test('review 1: the cut leaves no trailing space', () => {
  const md = exportMarkdown({ title: 'T', items: [user('q'), asst('', [], { state: 'error', error: { code: 'provider_unreachable', message: 'y'.repeat(299) + ' tail' } })], steps: false, date: DATE });
  assert.ok(md.includes(`_${'y'.repeat(299)}_`));
});

test('review 2: an https URL keeps its underscores', () => {
  const url = 'https://wiki.eveuniversity.org/Small_Projectile_Turret';
  assert.ok(srcLine(withSource('Wiki', url, 'CC BY-SA')).endsWith(` ${url}`));
});

test('review 2: Markdown characters in a URL are percent-encoded and a non-https URL is dropped', () => {
  assert.equal(srcLine(withSource('W', 'https://x.org/a(b)`c')), '   - Source: W https://x.org/a%28b%29%60c');
  assert.equal(srcLine(withSource('W', 'https://x.org/_a_/b_c')), '   - Source: W https://x.org/%5Fa%5F/b_c');
  assert.equal(srcLine(withSource('W', 'http://x.org/a')), '   - Source: W');
  assert.equal(srcLine(withSource('W', 'https://')), '   - Source: W');
});

test('review 3: a stopped answer inside an open code fence is closed', () => {
  const items = [user('q1'), asst('Fit:\n\n```\n[Rifter, x]', [], { state: 'stopped' }), user('q2'), asst('a2')];
  const md = exportMarkdown({ title: 'T', items, steps: false, date: DATE });
  assert.ok(md.includes('```\n[Rifter, x]\n```\n\n_The answer stopped before it finished._'), md);
});

test('review 3: a closed fence and a longer fence are handled', () => {
  const closed = exportMarkdown({ title: 'T', items: [user('q'), asst('```\nx\n```')], steps: false, date: DATE });
  assert.ok(closed.includes('```\nx\n```\n' + FOOT.slice(0, 5)) && !closed.includes('```\n```'));
  const open4 = exportMarkdown({ title: 'T', items: [user('q'), asst('````ts\nx\n```', [], { state: 'stopped' })], steps: false, date: DATE });
  assert.ok(open4.includes('````ts\nx\n```\n````\n\n_The answer stopped'), open4);
});

test('review 4: a not-run step writes no Reason line; an unknown reason does not throw', () => {
  const notRun = exportMarkdown({ title: 'T', items: [user('q'), asst('a', [{ tool: 't', ok: false, notRun: true, reason: 'unavailable', attribution: [] }])], steps: true, date: DATE });
  assert.ok(!notRun.includes('Reason:'));
  const bad = [user('q'), asst('a', [{ tool: 't', ok: false, reason: 'gone_reason' as never, attribution: [] }])];
  const md = exportMarkdown({ title: 'T', items: bad, steps: true, date: DATE });
  assert.ok(md.includes('· No result') && !md.includes('Reason:'));
});

test('review 5: answerMarkdown with a user index writes no answer and an out-of-range index does not throw', () => {
  const items = [user('q1'), asst('a1'), user('q2')];
  const md = answerMarkdown({ title: 'T', items, index: 2, steps: false, date: DATE });
  assert.ok(!md.includes('q2'), md);
  assert.equal(answerMarkdown({ title: 'T', items: [user('q1')], index: 5, steps: false, date: DATE }), `# T\n\n\n${FOOT}`);
});

test('review 7: a title ending in # keeps it', () => {
  assert.equal(exportMarkdown({ title: 'Best fit #', items: [], steps: false, date: DATE }).split('\n')[0], '# Best fit \\#');
  assert.equal(exportMarkdown({ title: 'Best fit ##', items: [], steps: false, date: DATE }).split('\n')[0], '# Best fit \\#\\#');
});

test('review 7: a tool name of only backticks writes (unnamed)', () => {
  const md = exportMarkdown({ title: 'T', items: [user('q'), asst('a', [{ tool: '``', ok: true, attribution: [] }])], steps: true, date: DATE });
  assert.ok(md.includes('1. `(unnamed)` · Done'));
});

test('review 6 (ruling): a fixed error sentence that names the provider is written as shown', () => {
  const msg = 'Claude Code did not finish the reply. Try again.';
  const md = exportMarkdown({ title: 'T', items: [user('q'), asst('', [], { state: 'error', error: { code: 'provider_unreachable', message: msg } })], steps: false, date: DATE });
  assert.ok(md.includes(`_${msg}_`), md);
});

const mdOf = (a: string, state: ChatItem['state'] = 'stopped'): string =>
  exportMarkdown({ title: 'T', items: [user('q'), asst(a, [], { state })], steps: false, date: DATE });

test('round 2 fence: a fence open inside a 3-space list item is closed at the same indent', () => {
  const md = mdOf('1. Fit:\n\n   ```\n   [Rifter, x]');
  assert.ok(md.includes('   ```\n   [Rifter, x]\n   ```\n\n_The answer stopped'), md);
});

test('round 2 fence: a 2-space list item fence is closed at 2 spaces', () => {
  const md = mdOf('- Fit:\n\n  ```\n  x');
  assert.ok(md.includes('  ```\n  x\n  ```\n\n_The answer stopped'), md);
});

test('round 2 fence: a line with a closed inline code span is not a fence', () => {
  const md = mdOf('```Rifter``` is good');
  assert.ok(md.includes('```Rifter``` is good\n\n_The answer stopped'), md);
});

test('round 2 fence: a backtick opener with a backtick in its info string is not a fence', () => {
  const md = mdOf('```js `x`\ntext');
  assert.ok(md.includes('```js `x`\ntext\n\n_The answer stopped'), md);
});

test('round 2 fence: an indented tilde fence is closed with tildes at its indent', () => {
  const md = mdOf('  ~~~\n  x');
  assert.ok(md.includes('  ~~~\n  x\n  ~~~\n\n_The answer stopped'), md);
});

test('round 2 fence: a tilde fence around backticks stays open until a tilde closer', () => {
  const md = mdOf('~~~\n```\nx');
  assert.ok(md.includes('~~~\n```\nx\n~~~\n\n_The answer stopped'), md);
});

test('round 2 fence: closed then reopened fence is closed once', () => {
  const md = mdOf('```\na\n```\ntext\n```\nb');
  assert.ok(md.includes('```\nb\n```\n\n_The answer stopped'), md);
});

test('round 2 url: a URL over 2048 characters is dropped, not cut', () => {
  const long = 'https://x.org/' + 'a'.repeat(5000);
  assert.equal(srcLine(withSource('W', long)), '   - Source: W');
  assert.ok(srcLine(withSource('W', 'https://x.org/' + 'a'.repeat(100))).endsWith('a'.repeat(100)));
});

test('round 2 title: a title of only # is escaped once', () => {
  const h = (t: string): string => exportMarkdown({ title: t, items: [], steps: false, date: DATE }).split('\n')[0];
  assert.equal(h('#'), '# \\#');
  assert.equal(h('##'), '# \\#\\#');
  assert.equal(h('Best fit #'), '# Best fit \\#');
});

// a model answer must not fetch an image when the exported file is opened.
test('M21: Markdown images and HTML tags in an answer become text', () => {
  const answer = ['See ![x](https://evil.example/p.png?d=1) and <img src="https://evil.example/a.png"> and <image src=u> and <input type=image src=u>',
    'and \\![y](https://evil.example/q.png) and [a link](https://example.org) and <style>a{background:url(u)}</style>'].join(' ');
  const md = exportMarkdown({ title: 'T', items: [user('q'), asst(answer)], steps: false, date: DATE });
  assert.ok(!md.includes('!['), md);                                  // every `![` is now `!\[`: no image syntax is left, also not behind a backslash the model wrote
  assert.ok(!/<[A-Za-z/!?]/.test(md), md);                           // no HTML tag is left
  assert.ok(md.includes('!\\[x](https://evil.example/p.png?d=1)') && md.includes('&lt;img src='));
  assert.ok(md.includes('[a link](https://example.org)'), 'a link stays a link');
});
