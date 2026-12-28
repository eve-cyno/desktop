// Subscribes to the clipboard and reports what it is told: `subscribed` (with the enabled flag the host answered) and one `changed` per event.
(async () => {
  const cb = eveCyno.clipboard;
  cb.onChanged(e => { void eveCyno.test.report({ kind: 'changed', text: String(e && e.text), keys: Object.keys(e || {}).join() }); });
  try {
    const s = await cb.subscribe();
    await eveCyno.test.report({ kind: 'subscribed', enabled: String(s.enabled), keys: Object.keys(s).join() });
  } catch (e) {
    await eveCyno.test.report({ kind: 'subscribed', enabled: `error ${e && e.code}` });
  }
})();
