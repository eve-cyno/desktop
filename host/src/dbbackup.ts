// db.backup and db.restore (API 1.13.0): the user's own copy of the plugin's database, and the way back. Both run only on a user gesture of the plugin's main page, through a host
// dialog (the file the user picks; restore asks first). The plugin never sees a path. Backup is `VACUUM INTO` in the database process (StoreHost.backupTo) and lands in the picked
// file by a temp name and a rename. Restore (OwnerDeletes.restore) checks the file before anything is replaced, swaps it in, and drops the rows of owners the plugin may not see.
// Both resolve `true` when done and `false` when the user cancelled.
import type { FilesService } from './files';
import type { OwnerDeletes } from './ownerdelete';
import type { StoreHost } from './storehost';
import { coded } from './errors';

export interface DbBackupDeps {
  files: Pick<FilesService, 'pickFor'>;
  store: Pick<StoreHost, 'backupTo'>;
  ownerDeletes: Pick<OwnerDeletes, 'restore'>;
  /** The granted quota in MB of the plugin's database. */
  quotaMB(pluginId: string): number;
  nameOf(pluginId: string): string;
}

const stamp = (d: Date): string => d.toISOString().slice(0, 10);

export class DbBackup {
  constructor(private readonly d: DbBackupDeps, private readonly now: () => Date = () => new Date()) {}

  backup(pluginId: string, page: 'main' | 'overlay'): Promise<boolean> {
    const name = this.d.nameOf(pluginId).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'plugin';
    return this.d.files.pickFor(pluginId, page, 'save', { defaultName: `${name}-backup-${stamp(this.now())}.sqlite`, title: 'Save database backup' }, async file => {
      await this.d.store.backupTo(pluginId, this.d.quotaMB(pluginId), file);
      return true;
    }, false);
  }

  restore(pluginId: string, page: 'main' | 'overlay'): Promise<boolean> {
    if (this.d.quotaMB(pluginId) <= 0) return Promise.reject(coded('not_permitted', 'the plugin has no database'));
    const name = this.d.nameOf(pluginId);
    return this.d.files.pickFor(pluginId, page, 'open', {
      defaultName: '', title: 'Restore database backup',
      confirm: { message: `Replace the ${name} database with this backup?`, detail: `What ${name} has saved now is replaced. Data of characters that are no longer signed in is dropped from the backup.`, ok: 'Replace' },
    }, async file => {
      await this.d.ownerDeletes.restore(pluginId, file);
      return true;
    }, false);
  }
}
