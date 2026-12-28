// Settings > About: the version, the Discord invite and the legal rows. The version comes from the host (`about.info`); "Join the
// Discord" asks the host to open the project's invite (`about.open`, a fixed word: the page supplies no address). The rows for the licence notices,
// the EVE University Wiki attribution and the data sources keep their text; their buttons are `hidden` until the viewers ship.
import { call } from './bridge.js';
import { $, tpl } from './dom.js';
import { press } from './common.js';
import type { PageContext, PageHandle } from './settings.js';

const SIGN_IN_SENTENCE = 'Sign-in always happens in your browser, on the EVE login page. EVE-Cyno never asks for your password.'; // analysis #24

export function mountAboutPage(page: HTMLElement, _ctx: PageContext): PageHandle {
  let gone = false;
  const about = $(tpl('set-about'), '.g2c');
  const [intro, legal] = [...about.querySelectorAll<HTMLElement>(':scope > .slab')];
  const rows = [...intro.querySelectorAll<HTMLElement>(':scope > .hr')];
  // #24: the sign-in sentence sits right under the first row (copy; divergence.md)
  const sentence = document.createElement('div');
  sentence.className = 'hr';
  const gr = document.createElement('div');
  gr.className = 'gr';
  gr.textContent = SIGN_IN_SENTENCE;
  sentence.append(gr);
  rows[0].after(sentence);
  // the project's contact is Discord and the in-game name (CLAUDE.md contact rule; copy only, divergence.md)
  const support = rows.find(r => r.textContent?.startsWith('Support, feedback'))?.querySelector('.gr');
  if (support) support.textContent = 'Support, feedback, announcements and releases are on Discord, or in game: eve:Bythlak.';
  const join = $(about, '.btn.g');
  press(join, () => { void call('about.open', { what: 'discord' }).catch(() => {}); });
  for (const b of legal.querySelectorAll<HTMLElement>('.hr .btn')) b.hidden = true; // View, Attribution and List: not built yet
  const label = $(about, '.lbl');
  label.textContent = 'Desktop · version …';
  void call('about.info', {}).then(i => { if (!gone) label.textContent = `Desktop · version ${i.version}`; }).catch(() => {});
  page.append(about);
  return { destroy(): void { gone = true; } };
}
