// Console guard for the selftests: everything the code under test (and the test itself) writes to the console is checked for the
// fake pilots' names. A name in any output fails the run. The tests' own `scrub` only cleans assertion text.
import { format } from 'node:util';

const NAMES = /Pilot (?:One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Eleven|Twelve|Thirteen|Fourteen|Fifteen)|Ąśka Test/;

export function installNameGuard(): () => string[] {
  const leaks: string[] = [];
  for (const k of ['log', 'warn', 'error', 'info'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: unknown[]) => {
      const t = format(...a); // what the console prints (JSON.stringify throws on a cycle and drops Errors and BigInts)
      if (NAMES.test(t)) leaks.push(`${k}: ${t.slice(0, 40)}`);
      orig(...a);
    };
  }
  return () => leaks;
}
