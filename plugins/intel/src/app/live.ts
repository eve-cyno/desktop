// The live half of the app: channel lines in, references and settings kept current, alarms out. No DOM and no host: the page injects both.
import type { ChatChannelState, ChatNamespace, TileSummaryParams } from '@eve-cyno/plugin-api';
import type { Alarm, AlarmConfig, AlarmEngine } from '../logic/alarm.js';
import type { LocationProblem, Reference } from '../logic/location.js';
import type { StateChange, SystemEntry } from '../logic/state.js';
import type { App } from './app.js';
import { DEFAULT_TONE, DEFAULT_VOLUME, NO_TONE, TONE_IDS, type QuietTone, type ToneId } from './sound.js';

const OPENED_MAX = 50;        // notifications whose system a click can still find
const MINUTE_MS = 60_000;
const DEFAULTS = { expiryMinutes: 15, alarmLoudJumps: 2, alarmQuietJumps: 5, alarmSound: true, alarmTone: DEFAULT_TONE, alarmQuietTone: NO_TONE, alarmVolume: DEFAULT_VOLUME, homeSystems: '' };
const VOLUME_MIN = 10, VOLUME_MAX = 100;

export interface LiveTracker { setHomes(text: string): { unknown: string[] }; references(): Reference[]; problems(): LocationProblem[] }
export interface LiveSettings {
  get(): Promise<Record<string, unknown>>;
  onChanged(h: (c: { key: string }) => void): void;
  onPreview(h: (p: { key: string; values: Record<string, unknown> }) => void): void;
}
export interface LiveDeps {
  app: App; alarm: AlarmEngine; tracker: LiveTracker; settings: LiveSettings;
  state: { open(): SystemEntry[]; setExpiry(ms: number): void };
  chat?: Pick<ChatNamespace, 'channels' | 'pickChannels' | 'state' | 'subscribe' | 'onLines' | 'onChannelsChanged'>;
  show(p: { title: string; body: string; severity: 'alert' | 'attention' }): Promise<{ id: string; muted?: boolean }>;
  tone(id: ToneId, volume: number, quiet: boolean): Promise<boolean>;
  tile(p: TileSummaryParams): void;
  showSystem(system: number): void;
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const volumeOf = (v: unknown): number => Math.min(VOLUME_MAX, Math.max(VOLUME_MIN, num(v, DEFAULT_VOLUME)));

export class Live {
  private picks: string[] = [];
  private states: ChatChannelState[] = [];
  private unknown: string[] = [];
  private opened = new Map<string, number>();   // notification id -> system
  private sending: Promise<unknown> = Promise.resolve();
  private tileKey = '';
  private subscribed = false;
  private toneId: ToneId = DEFAULT_TONE;
  private quietTone: QuietTone = NO_TONE;
  private volume = DEFAULT_VOLUME;

  constructor(private d: LiveDeps) {}

  async start(): Promise<void> {
    this.d.app.onReport(c => this.onReport(c));
    this.d.settings.onChanged(() => { void this.loadSettings(); });
    this.d.settings.onPreview(p => this.preview(p.values[p.key], p.values.alarmVolume));
    await this.loadSettings();
    const chat = this.d.chat;
    if (chat === undefined) return;
    chat.onLines(b => this.onLines(b.lines));
    chat.onChannelsChanged(c => { this.picks = c; void this.pollChannels(); });
    await this.pollChannels();
  }

  channelStates(): { picks: string[]; states: ChatChannelState[] } | null { return this.d.chat === undefined ? null : { picks: this.picks, states: this.states }; }
  unknownHomes(): string[] { return this.unknown; }

  /** The user's button: the picker is the host's, and the picks come back. */
  async pick(): Promise<void> {
    if (this.d.chat === undefined) return;
    this.picks = await this.d.chat.pickChannels();
    await this.pollChannels();
  }

  /** The page calls it every 30 s. A subscribe that failed is tried again: the rest of the page never waits for chat. */
  async pollChannels(): Promise<void> {
    const chat = this.d.chat;
    if (chat === undefined) return;
    try {
      if (!this.subscribed) {
        this.picks = await chat.channels();
        await chat.subscribe();
        this.subscribed = true;
      }
      this.states = await chat.state();
    } catch { this.states = []; }   // no answer: the band says deaf, never the last good word
    this.d.app.touch();
  }

  /** References that moved or logged in. */
  onMoved(moved: Reference[]): void {
    this.d.alarm.setReferences(this.d.tracker.references());
    for (const a of this.d.alarm.onMoved(moved, this.d.state.open())) this.send(a);
  }

  /** A click on a notification shows its system in the feed. */
  onOpened(id: string): void {
    const system = this.opened.get(id);
    if (system !== undefined) this.d.showSystem(system);
  }

  /** Once a second: a character that logged off stops being a reference, and the tile follows the feed. */
  tick(): void {
    this.d.alarm.setReferences(this.d.tracker.references());
    const again = this.d.alarm.retry(this.d.state.open());
    if (again !== null) this.send(again);
    this.drawTile();
  }

  private onLines(lines: { channel: string; at: number; speaker: string; text: string }[]): void {
    for (const l of lines) this.heard(l.channel, l.at);   // a line that arrived is a live file, whatever the last poll said
    this.d.app.intakeBatch(lines);
  }

  private heard(channel: string, at: number): void {
    const s = this.states.find(x => x.channel === channel);
    if (s === undefined) this.states.push({ channel, following: true, lastLineAt: at });
    else { s.following = true; s.lastLineAt = Math.max(s.lastLineAt ?? at, at); }
  }

  private onReport(c: StateChange): void {
    const a = this.d.alarm.onChange(c);
    if (a !== null) this.send(a);
  }

  /** In order: the engine pairs each answer with the oldest alarm not answered yet. */
  private send(a: Alarm): void {
    this.sending = this.sending.then(async () => {
      try {
        const { id, muted } = await this.d.show({ title: a.title, body: a.body, severity: a.severity });
        if (muted === true) a = { ...a, sound: false }; // Mute silences the tone as well as the toast
        this.d.alarm.sent(true);
        this.opened.set(id, a.system);
        if (this.opened.size > OPENED_MAX) this.opened.delete(this.opened.keys().next().value as string);
      } catch {
        this.d.alarm.sent(false);
        return;
      }
      if (a.sound) await (a.severity === 'alert' ? this.play(this.toneId, false) : this.play(this.quietTone, true));
    });
  }

  private async play(id: QuietTone, quiet: boolean): Promise<void> { if (id !== NO_TONE) await this.d.tone(id, this.volume, quiet); }

  /** Play in Settings: the form as it stands, saved or not. Nothing is kept. */
  private preview(tone: unknown, volume: unknown): void {
    const id = TONE_IDS.find(t => t === tone);
    if (id !== undefined) void this.d.tone(id, volumeOf(volume), false);
  }

  private async loadSettings(): Promise<void> {
    const s = { ...DEFAULTS, ...(await this.d.settings.get().catch(() => ({}))) };
    this.d.state.setExpiry(num(s.expiryMinutes, DEFAULTS.expiryMinutes) * MINUTE_MS);
    const config: AlarmConfig = { loudJumps: num(s.alarmLoudJumps, DEFAULTS.alarmLoudJumps), quietJumps: num(s.alarmQuietJumps, DEFAULTS.alarmQuietJumps), sound: s.alarmSound !== false };
    this.d.alarm.setConfig(config);
    this.toneId = TONE_IDS.find(t => t === s.alarmTone) ?? DEFAULT_TONE;
    this.quietTone = TONE_IDS.find(t => t === s.alarmQuietTone) ?? NO_TONE;
    this.volume = volumeOf(s.alarmVolume);
    this.unknown = this.d.tracker.setHomes(typeof s.homeSystems === 'string' ? s.homeSystems : '').unknown;
    this.onMoved([]);        // an edit fires nothing: it only records where the references are now
    this.d.app.touch();
  }

  private drawTile(): void {
    const open = this.d.state.open();
    const near = this.d.alarm.closest(open);
    const p: TileSummaryParams = {
      lines: near === null ? [`${open.length} open ${open.length === 1 ? 'report' : 'reports'}`] : [near.title, near.body],
      severity: near?.severity ?? 'normal',
      ...(open.length > 0 ? { badge: String(open.length) } : {}),
    };
    const key = JSON.stringify(p);
    if (key === this.tileKey) return;
    this.tileKey = key;
    this.d.tile(p);
  }
}
