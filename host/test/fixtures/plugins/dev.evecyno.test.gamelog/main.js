// Game events end to end (the host's `--test=gamelog`). The page records a summary of every batch on window.__gl: kinds, flags and counts,
// never an entity or any text of a log line. The host's test mode drives it through evalIn (`window.sub`).
window.__gl = [];
const g = eveCyno.gamelog;
if (g) {
  g.onEvents(batch => {
    window.__gl.push({
      kinds: batch.events.map(e => e.kind),
      amounts: batch.events.map(e => e.amount === undefined ? null : e.amount),
      hasEntity: batch.events.map(e => typeof e.entity === 'string'),
      // The one entity of the test lines, compared here so the host never needs the text.
      entityIsPirate: batch.events.map(e => typeof e.entity === 'string' && e.entity.startsWith('Test Pirate')),
      entityIsPlayer: batch.events.map(e => e.entityIsPlayer === true),
      entityRef: batch.events.map(e => e.entityRef === undefined ? null : e.entityRef),
      keyLen: batch.events.map(e => typeof e.key === 'string' ? e.key.length : -1),
      keyHex: batch.events.map(e => typeof e.key === 'string' && /^[0-9a-f]{32}$/.test(e.key)),
      hasCharacterId: batch.events.map(e => e.characterId !== undefined),
      replay: batch.events.map(e => e.replay === true),
      replayEnd: batch.replayEnd === true,
      dropped: batch.dropped,
    });
  });
}
// Starts the subscription; the host's test mode calls it when it wants this page to listen (replay: 'none' or 'session').
window.sub = async replay => (await g.subscribe({ families: ['mining', 'combat'], replay })).families.join(',');
window.shape = () => ({
  gamelog: typeof eveCyno.gamelog,
  characters: typeof eveCyno.characters,
  logs: typeof eveCyno.logs,
});
document.getElementById('out').textContent = g ? 'gamelog ready' : 'no gamelog namespace';
