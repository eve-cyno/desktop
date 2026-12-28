// The host methods of the `files` namespace (API 1.1.0). Same rules as methods.ts: `pick` builds a fresh object from type-checked fields, and
// it runs before any gesture check, so a bad param never costs a credit. The page of the call is the caller's own (ctx.page), never a param.
import type { CallCtx, Dispatcher } from './registry';
import { pickBegin, pickChunk, pickNone, pickOpen, pickSave } from '../files';
import type { FilesService } from '../files';

const pageOf = (ctx: CallCtx): 'main' | 'overlay' => ((ctx.page?.key ?? 'main') === 'main' ? 'main' : 'overlay');

export function registerFilesMethods(d: Dispatcher, files: FilesService): void {
  d.register({ name: 'files.saveText', feature: 'files', pick: pickSave, run: (ctx, p) => files.saveText(ctx.manifest.id, pageOf(ctx), p) });
  d.register({ name: 'files.openText', feature: 'files', pick: pickOpen, run: (ctx, p) => files.openText(ctx.manifest.id, pageOf(ctx), p) });
  // API 1.13.0: stream save. Same feature and the same main-page rule; only `beginSave` needs (and spends) a gesture.
  d.register({ name: 'files.beginSave', feature: 'files', pick: pickBegin, run: (ctx, p) => files.beginSave(ctx.manifest.id, pageOf(ctx), p) });
  d.register({ name: 'files.writeChunk', feature: 'files', pick: pickChunk, run: (ctx, p) => files.writeChunk(ctx.manifest.id, pageOf(ctx), p) });
  d.register({ name: 'files.endSave', feature: 'files', pick: pickNone, run: ctx => files.endSave(ctx.manifest.id, pageOf(ctx)) });
  d.register({ name: 'files.abortSave', feature: 'files', pick: pickNone, run: ctx => files.abortSave(ctx.manifest.id, pageOf(ctx)) });
}
