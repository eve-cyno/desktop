// The project sub-nav, as the five project boards draw it (pnav in design/plugin-industry-{build,jobs,tree,materials,prices}.html): a tablist under the
// bar with Build, Jobs, Tree, Materials and Prices, the page being shown marked aria-selected="true". Choosing another item asks the page host to open that view
// for the same project; the current item does nothing.
import { el } from './dom.js';

export type ProjPage = 'build' | 'jobs' | 'tree' | 'materials' | 'prices';
export const HOOKS = ['proj-nav', 'proj-nav-build', 'proj-nav-jobs', 'proj-nav-tree', 'proj-nav-materials', 'proj-nav-prices'];
export const CLASSES = ['in-tabs', 'in-tab'];
export const STATES: string[] = [];

const ITEMS: ReadonlyArray<readonly [ProjPage, string]> = [['build', 'Build'], ['jobs', 'Jobs'], ['tree', 'Tree'], ['materials', 'Materials'], ['prices', 'Prices']];

export function projNav(current: ProjPage, go?: (to: ProjPage) => void): HTMLElement {
  const n = el('div', { cls: 'in-tabs', t: 'proj-nav' });
  n.setAttribute('role', 'tablist');
  n.setAttribute('aria-label', 'Project pages');
  for (const [id, label] of ITEMS) {
    const b = el('button', { cls: 'in-tab', t: `proj-nav-${id}`, text: label });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(id === current));
    if (id !== current) b.addEventListener('click', () => go?.(id));
    n.append(b);
  }
  return n;
}
