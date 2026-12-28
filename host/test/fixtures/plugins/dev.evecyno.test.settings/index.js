// Fixture for the schema settings form: every event the host sends is recorded on window.__events, so a test can see settings.changed arrive.
window.__events = [];
(function () {
  const api = window.eveCyno || {};
  if (api.settings && api.settings.onChanged) api.settings.onChanged(data => { window.__events.push({ event: 'settings.changed', data }); });
  window.__previews = [];
  if (api.settings && api.settings.onPreview) api.settings.onPreview(data => { window.__previews.push(data); });
})();
