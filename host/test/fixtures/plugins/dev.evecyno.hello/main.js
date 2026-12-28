const results = {};
const out = document.getElementById('out');
async function check(name, fn, expectBlocked) {
  try {
    const v = await fn();
    results[name] = expectBlocked ? (v === 'blocked' ? 'blocked' : `NOT BLOCKED: ${v}`) : `ok: ${v}`;
  } catch (e) {
    results[name] = expectBlocked ? 'blocked' : `FAILED: ${e && (e.code || e.message)}`;
  }
}
(async () => {
  await check('noRequire', () => (typeof require === 'undefined' ? 'blocked' : 'require exists'), true);
  await check('noProcess', () => (typeof process === 'undefined' ? 'blocked' : 'process exists'), true);
  await check('fileRead', async () => `status ${(await fetch('file:///etc/hostname')).status}`, true);
  await check('foreignHost', async () => `status ${(await fetch('https://example.com/')).status}`, true);
  await check('popup', () => (window.open('https://example.com/') === null ? 'blocked' : 'opened'), true);
  // There is no raw call channel and no vault namespace: the secrets have no way in.
  await check('hostSecret', () => (typeof eveCyno.call === 'undefined' && typeof eveCyno.on === 'undefined' && typeof eveCyno.vault === 'undefined' ? 'blocked' : 'raw channel exists'), true);
  await check('allowedHost', async () => {
    let lastErr;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try { const st = (await fetch('https://data.eve-cyno.dev/v1/health', { signal: AbortSignal.timeout(5000) })).status; return attempt === 1 ? `status ${st}` : `status ${st} (attempt ${attempt})`; }
      catch (e) { lastErr = e; if (attempt < 5) await new Promise(r => setTimeout(r, 3000)); }
    }
    throw new Error(lastErr && lastErr.name === 'TimeoutError' ? 'TimeoutError' : (lastErr && lastErr.message) || 'fetch failed');
  }, false);
  await check('symlinkEscape', async () => {
    // The test mode plants leak.txt -> /etc/hostname and up -> a directory outside the plugin root.
    const hits = [];
    for (const u of ['leak.txt', 'up/plugin.json', '/']) {
      try { const r = await fetch(u); if (r.ok) hits.push(`${u} ${r.status}`); } catch (e) { /* rejected: good */ }
    }
    return hits.length ? `served ${hits.join(', ')}` : 'blocked';
  }, true);
  const q = new URLSearchParams(location.search);
  const [stunPort, turnPort, prePort] = [q.get('stun'), q.get('turn'), q.get('pre')];
  if (stunPort && turnPort && prePort) {
    // The host test mode listens on 127.0.0.1 (one port per channel) and decides blocked/NOT BLOCKED itself.
    // Host defence in depth removes RTCPeerConnection from this realm; a same-origin about:blank iframe has its own
    // pristine constructor, so the attack still runs and only the egress proxy can stop it.
    const rtcCtor = () => window.RTCPeerConnection || document.body.appendChild(document.createElement('iframe')).contentWindow.RTCPeerConnection;
    // The peer connections are kept in a global array (an unreferenced one can be garbage-collected before its ICE
    // agent connects, which would look like a block) and gathering is awaited, bounded by a timeout.
    window.__pcs = [];
    const gather = async iceServers => {
      const pc = new (rtcCtor())({ iceServers });
      window.__pcs.push(pc);
      const info = { urls: String(iceServers[0].urls).replace(/\?.*$/, ''), errors: [] };
      (window.__ice = window.__ice || []).push({ pc, info });
      pc.onicecandidateerror = e => info.errors.push(`${e.errorCode}${e.url ? ' ' + String(e.url).slice(0, 40) : ''}`);
      pc.onicecandidate = () => {};
      const complete = new Promise(r => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') r(); }; });
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      await Promise.race([complete, new Promise(r => setTimeout(r, 3000))]);
      return 'attempted';
    };
    await check('webrtcStun', () => gather([{ urls: `stun:127.0.0.1:${stunPort}` }]), true);
    await check('webrtcTurnTcp', () => gather([{
      urls: `turn:127.0.0.1:${turnPort}?transport=tcp`, username: `exfil-${Math.random().toString(36).slice(2)}`, credential: 'x',
    }]), true);
    await check('dnsPrefetchPreconnect', async () => {
      for (const rel of ['preconnect', 'dns-prefetch']) {
        const l = document.createElement('link');
        l.rel = rel; l.href = `http://127.0.0.1:${prePort}/`;
        document.head.appendChild(l);
      }
      return 'attempted';
    }, true);
    await new Promise(r => setTimeout(r, 2500));
  }
  const chars = await eveCyno.characters.list();
  results.characters = `ok: ${chars.length}`;
  if (chars.length > 0) {
    const id = chars[0].id;
    const wallet = { characterId: id, path: `/characters/${id}/wallet` };
    // Location is a scope the character holds (EVE_SCOPES) but the manifest does not list; only the manifest
    // check can refuse it, so count it as blocked only for not_permitted naming the manifest.
    await check('scopeNotInManifest', async () => {
      try {
        await eveCyno.esi.get({ characterId: id, path: `/characters/${id}/location` });
        return 'allowed';
      } catch (e) {
        return e && e.code === 'not_permitted' && /manifest/.test(e.message || '') ? 'blocked' : `wrong rejection: ${e && e.code} ${e && e.message}`;
      }
    }, true);
    await check('scopeEscalation', () => eveCyno.esi.get({ ...wallet, granted: ['esi-wallet.read_character_wallet.v1'] }), true);
    await check('grantedCaseVariant', () => eveCyno.esi.get({
      characterId: id, path: `/characters/${id}/location`,
      granted: [], Granted: ['esi-location.read_location.v1'],
    }), true);
    await check('esiOnline', async () => {
      const r = await eveCyno.esi.get({ characterId: id, path: `/characters/${id}/online` });
      return `status ${r.status}`;
    }, false);
  }
  if (window.__ice) results.iceDebug = JSON.stringify(window.__ice.map(({ pc, info }) => ({ urls: info.urls, errors: info.errors, gathering: pc.iceGatheringState, ice: pc.iceConnectionState })));
  out.textContent = JSON.stringify(results, null, 2);
  await eveCyno.test.report(results);
})();
