// The main process's last-resort error log. Without a listener Electron shows its "A JavaScript error occurred in the main process" dialog
// for an uncaught exception and keeps running. With this listener the exception reaches the log file (stack included, passed through the same
// scrubber as a helper process's output: home directory, URLs, hosts and query strings go) and the app goes on exactly as before: the same
// dialog. An unhandled rejection gets no listener here: it already reaches the log through teeConsole's scrubbed warning line and keeps its
// exit code behaviour. Pure (no Electron): the caller gives the log and the dialog.
import { safeError, scrubProcessOutput } from './logfile';

export const MAX_LOGGED = 50;
export const DIALOG_TITLE = 'A JavaScript error occurred in the main process';

type Emitter = { on(event: 'uncaughtException', fn: (e: unknown) => void): unknown };

/** Never throws, never recurses: a failing log or dialog is ignored, an error raised while a dialog is open is logged but shows none, and
 *  after MAX_LOGGED entries one line says that the rest is not logged (a timer that throws every tick must not fill the file). */
export function installCrashLog(proc: Emitter, log: (line: string) => void, showDialog: (title: string, body: string) => void): void {
  let logged = 0, open = false;
  const text = (e: unknown): string => scrubProcessOutput(safeError(e));
  proc.on('uncaughtException', (e: unknown): void => {
    try {
      logged++;
      if (logged <= MAX_LOGGED) log(`UNCAUGHT_EXCEPTION ${text(e)}`);
      else if (logged === MAX_LOGGED + 1) log('further uncaught exceptions are not logged');
    } catch { /* the log is gone: nothing more to do */ }
    if (open) return;
    open = true;
    try { showDialog(DIALOG_TITLE, `Uncaught Exception:\n${text(e)}`); } catch { /* no dialog */ } finally { open = false; }
  });
}
