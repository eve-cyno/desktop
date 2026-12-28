// A static page for the host UI tests. Every event the host sends is recorded on window.__events, every keydown on
// window.__keys. window.__n is left alone: the tests set it to show that the page kept its state.
window.__events = [];
window.__keys = [];
window.addEventListener('keydown', e => {
  window.__keys.push({ key: e.key, code: e.code, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey });
});
(function () {
  const api = window.eveCyno || {};
  const rec = name => data => { window.__events.push({ event: name, data }); };
  // ui.toastSoon (a manual test): 5 s after the command one plugin notification, so the toast can be watched with the game in front.
  const onCommand = rec('command');
  if (api.commands && api.commands.onCommand) {
    api.commands.onCommand(data => {
      onCommand(data);
      if (data && data.id === 'ui.toastSoon' && api.notifications && api.notifications.show) {
        setTimeout(() => { api.notifications.show({ title: 'Fixture toast', body: 'Sent 5 s after the Toast in 5 s command.' }); }, 5000);
      }
    });
  }
  if (api.settings && api.settings.onChanged) api.settings.onChanged(rec('settings.changed'));
  if (api.notifications && api.notifications.onOpened) api.notifications.onOpened(rec('notifications.opened'));
})();
