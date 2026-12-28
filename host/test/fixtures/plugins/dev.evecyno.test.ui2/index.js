// A second static page for the host UI tests (no colour, no icon, started by its command).
window.__events = [];
(function () {
  const api = window.eveCyno || {};
  if (api.commands && api.commands.onCommand) api.commands.onCommand(data => {
    window.__events.push({ event: 'command', data });
    // Visible feedback for the hand test: the page text and the tile summary show the command and the time.
    const at = new Date().toLocaleTimeString();
    const out = document.getElementById('out');
    if (out) out.textContent = 'Command received ' + at;
    if (api.tile && api.tile.setSummary) api.tile.setSummary({ title: 'Command received', lines: [at] });
  });
})();
