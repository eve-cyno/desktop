// The plugin's settings (manifest contributes.settings): known keys only, each checked against its type and range. backupReminderDays exists in
// development builds only; null means the host did not send it, which turns the reminder off.

export type DefaultSkills = 'allV' | 'lastCharacter';
export interface AppSettings {
  communitySearch: boolean; autoRefreshEsi: number; backupReminderDays: number | null;
  /** The skill source of a new editor. */
  defaultSkills: DefaultSkills;
  /** Prices of the open fit from the data API. */
  showPrices: boolean;
}

const whole = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);

export async function readSettings(source: { get(): Promise<Record<string, unknown>> }): Promise<AppSettings> {
  let s: Record<string, unknown>;
  try { s = await source.get(); } catch { s = {}; }                       // a settings read that fails leaves the defaults; the plugin still starts
  return {
    communitySearch: typeof s.communitySearch === 'boolean' ? s.communitySearch : true,
    autoRefreshEsi: whole(s.autoRefreshEsi, 0, 240) ?? 30,
    backupReminderDays: whole(s.backupReminderDays, 0, 90),
    defaultSkills: s.defaultSkills === 'lastCharacter' ? 'lastCharacter' : 'allV',
    showPrices: s.showPrices === true,
  };
}
