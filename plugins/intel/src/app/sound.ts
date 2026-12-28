// The alarm's sounds: short recordings under static/sounds, CC0, listed in the README. They have to play from a hidden page, where the user is looking at the game, and carry over the game's own sound.
export const TONE_IDS = ['nuclear', 'pulse', 'klaxon', 'rising', 'scan', 'siren', 'burst', 'base', 'chord', 'fall', 'hit', 'low'] as const;
export type ToneId = (typeof TONE_IDS)[number];
export const DEFAULT_TONE: ToneId = 'nuclear';
export const DEFAULT_VOLUME = 100;   // percent
/** A quiet alarm can have a sound too: none until the user picks one. */
export const NO_TONE = 'none';
export type QuietTone = ToneId | typeof NO_TONE;

const RESUME_MS = 500;

let ctx: AudioContext | undefined;
let playing: { source: AudioBufferSourceNode; quiet: boolean } | undefined;
const loaded = new Map<ToneId, Promise<AudioBuffer>>();

function load(c: AudioContext, id: ToneId): Promise<AudioBuffer> {
  let p = loaded.get(id);
  if (p === undefined) {
    p = fetch(`sounds/${id}.ogg`).then(async r => {
      if (!r.ok) throw new Error(`${id}: ${r.status}`);
      return c.decodeAudioData(await r.arrayBuffer());
    });
    p.catch(() => { loaded.delete(id); });   // the next alarm tries again
    loaded.set(id, p);
  }
  return p;
}

/**
 * True when the sound started. A page with no audio output answers false and throws nothing. `volume` is a percentage. A new sound cuts off the one still
 * playing, but a `quiet` alarm never cuts a loud one: it stays silent, and its toast still shows.
 */
export async function playTone(id: ToneId = DEFAULT_TONE, volume: number = DEFAULT_VOLUME, quiet = false): Promise<boolean> {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') await Promise.race([ctx.resume(), new Promise(r => { setTimeout(r, RESUME_MS); })]);
    if (ctx.state !== 'running') return false;
    const buffer = await load(ctx, id);
    if (quiet && playing?.quiet === false) return false;
    const source = ctx.createBufferSource(), gain = ctx.createGain();
    source.buffer = buffer;
    gain.gain.value = volume / 100;
    source.connect(gain).connect(ctx.destination);
    const started = { source, quiet };
    source.onended = () => { if (playing === started) playing = undefined; };
    playing?.source.stop();
    source.start();
    playing = started;
    return true;
  } catch { return false; }
}
