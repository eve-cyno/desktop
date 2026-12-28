// Reports which eveCyno namespaces exist for a plugin with characters: none and no network.
(async () => {
  // The host invokes the command once this page has reported; the page reports that the event arrived.
  eveCyno.commands.onCommand(c => { eveCyno.test.report({ commandReceived: String(c && c.id) }); });
  const r = {
    host: typeof eveCyno.host,
    characters: typeof eveCyno.characters,
    esi: typeof eveCyno.esi,
    storage: typeof eveCyno.storage,
    // API 1.34.0: every plugin gets `images`, with no permission; a plugin tests for the method, as an older host has no namespace.
    images: typeof eveCyno.images,
    typeIcon: typeof (eveCyno.images && eveCyno.images.typeIcon),
  };
  try { r.windows = String((await eveCyno.host.capabilities()).features.windows); } catch (e) { r.windows = `error ${e && e.code}`; }
  try { r.imagesFeature = String((await eveCyno.host.capabilities()).features.images); } catch (e) { r.imagesFeature = `error ${e && e.code}`; }
  // The page must not be able to swap the API out: the object and its namespaces are frozen.
  r.frozen = String(Object.isFrozen(eveCyno));
  r.hostFrozen = String(Object.isFrozen(eveCyno.host));
  try { (() => { 'use strict'; eveCyno.host = {}; })(); r.assignHost = 'ignored'; } catch { r.assignHost = 'throws'; }
  r.hostIntact = String(typeof eveCyno.host.capabilities === 'function');
  // Params the structured clone refuses reject with bad_params and leave the page able to call again.
  try { await eveCyno.host.capabilities(() => 1); r.cloneError = 'resolved'; } catch (e) { r.cloneError = String(e && e.code); }
  try { await eveCyno.host.capabilities(); r.afterClone = 'ok'; } catch (e) { r.afterClone = `error ${e && e.code}`; }
  // Storage: a round-trip, then a write past the 1 MiB quota of this manifest is refused and leaves the stored values alone.
  try {
    await eveCyno.storage.set({ key: 'k', value: { n: 1 } });
    r.storageRoundTrip = JSON.stringify(await eveCyno.storage.get({ key: 'k' }));
  } catch (e) { r.storageRoundTrip = `error ${e && e.code}`; }
  // Two values under the 1 MiB value cap that together pass the 1 MiB quota.
  try { await eveCyno.storage.set({ key: 'b1', value: 'x'.repeat(600000) }); } catch (e) { r.storageOverQuota = `first ${e && e.code}`; }
  try { await eveCyno.storage.set({ key: 'b2', value: 'x'.repeat(600000) }); r.storageOverQuota = 'resolved'; } catch (e) { r.storageOverQuota = String(e && e.code); }
  try { await eveCyno.storage.delete({ key: 'b1' }); } catch { /* reported through storageAfter */ }
  try { r.storageAfter = JSON.stringify(await eveCyno.storage.keys()); } catch (e) { r.storageAfter = `error ${e && e.code}`; }
  // Contributions: a status item, the tile summary, and the settings default of the manifest.
  r.contributions = [typeof eveCyno.commands, typeof eveCyno.settings, typeof eveCyno.status, typeof eveCyno.tile].join();
  try { r.statusSet = String(await eveCyno.status.set({ id: 'main', text: 'Surface ok', command: 'ping' })); } catch (e) { r.statusSet = `error ${e && e.code}`; }
  try { r.statusUndeclared = String(await eveCyno.status.set({ id: 'nope', text: 'x' })); } catch (e) { r.statusUndeclared = String(e && e.code); }
  try { r.tileSet = String(await eveCyno.tile.setSummary({ title: 'Surface tile', lines: ['one'], severity: 'normal' })); } catch (e) { r.tileSet = `error ${e && e.code}`; }
  try { r.settings = JSON.stringify(await eveCyno.settings.get()); } catch (e) { r.settings = `error ${e && e.code}`; }
  await eveCyno.test.report(r);
  document.getElementById('out').textContent = JSON.stringify(r);
})();
