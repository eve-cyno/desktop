// File adapter: files.openText wrapped into plain results. One dialog needs one user click; the caller runs open() inside it.
import type { FilesNamespace } from '@eve-cyno/plugin-api';
import { t } from '../logic/strings.js';

/** The host accepts only these data extensions (no .eft). */
export const OPEN_EXTENSIONS = ['txt', 'log', 'md', 'csv'];

export type OpenResult =
  | { kind: 'text'; text: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; code: string; id?: 'fm.im.5' | 'fm.im.6'; message?: string };

export interface FileAdapter { open(): Promise<OpenResult> }

export function createFileAdapter(deps: { files?: Pick<FilesNamespace, 'openText'> }): FileAdapter {
  return {
    async open() {
      if (!deps.files) return { kind: 'error', code: 'unavailable' };
      try {
        const text = await deps.files.openText({ extensions: OPEN_EXTENSIONS });
        return text === null ? { kind: 'cancelled' } : { kind: 'text', text };
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (code === 'too_large') return { kind: 'error', code, id: 'fm.im.5', message: t('fm.im.5') };
        if (code === 'unavailable') return { kind: 'error', code, id: 'fm.im.6', message: t('fm.im.6') };
        return { kind: 'error', code: typeof code === 'string' ? code : 'unavailable' };   // not_permitted: no click; the page asks for another one
      }
    },
  };
}
