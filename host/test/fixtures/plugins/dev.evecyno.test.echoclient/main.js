// Consumer of test.echo: reports what capabilities says about the service and what a call returns.
(async () => {
  const r = {};
  try { r.cap = String(((await eveCyno.host.capabilities()).services || {})['test.echo'] || 'none'); } catch (e) { r.cap = `error ${e && e.code}`; }
  try { r.echo = (await eveCyno.services.call({ interface: 'test.echo', method: 'echo', params: { text: 'hello' } })).text; } catch (e) { r.echo = `error ${e && e.code}`; }
  try { await eveCyno.services.call({ interface: 'test.echo', method: 'echo', params: { text: 5 } }); r.badParams = 'resolved'; } catch (e) { r.badParams = String(e && e.code); }
  try { await eveCyno.services.call({ interface: 'test.echo', method: 'nope' }); r.unknownMethod = 'resolved'; } catch (e) { r.unknownMethod = String(e && e.code); }
  // Two interfaces of one provider, both with a method `get`: each call reaches its own handler.
  try { r.getEcho = (await eveCyno.services.call({ interface: 'test.echo', method: 'get' })).text; } catch (e) { r.getEcho = `error ${e && e.code}`; }
  try { r.getOther = (await eveCyno.services.call({ interface: 'test.other', method: 'get' })).text; } catch (e) { r.getOther = `error ${e && e.code}`; }
  await eveCyno.test.report(r);
})();
