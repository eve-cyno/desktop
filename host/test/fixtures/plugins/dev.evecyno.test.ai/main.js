// AI chat and the Product A data API end to end (the host's `--test=ai`). The page records every stream event on window.__ev and reports the outcome of `runStream`
// through test.report (text and end reason, never anything else). The host's test mode drives the rest through evalIn.
window.__ev = [];
const ai = eveCyno.ai;
if (ai) ai.onEvent(e => window.__ev.push(e));
const text = id => window.__ev.filter(e => e.id === id && e.type === 'text').map(e => e.delta).join('');
const end = id => window.__ev.find(e => e.id === id && e.type === 'end');
const wait = async (id, ms) => { const t = Date.now(); while (!end(id) && Date.now() - t < ms) await new Promise(r => setTimeout(r, 20)); return end(id); };
const code = e => 'ERR ' + (e && e.code);

// providers -> chat -> text and the end reason, reported to the host.
window.runStream = async id => {
  try {
    const provs = await ai.providers();
    await eveCyno.test.report({ providers: provs.map(p => p.id + ':' + p.isDefault + ':' + p.models.length).join() });
    await ai.chat({ id, messages: [{ role: 'user', content: 'hello' }] });
    const e = await wait(id, 8000);
    await eveCyno.test.report({ stream: 'text=' + text(id) + ';end=' + (e ? e.reason : 'none') });
    return true;
  } catch (e) { return code(e); }
};
window.chat = async req => { try { return await ai.chat(req); } catch (e) { return code(e); } };
window.abort = async id => { try { return await ai.abort({ id }); } catch (e) { return code(e); } };
window.providers = async () => { try { return await ai.providers(); } catch (e) { return code(e); } };
window.events = id => window.__ev.filter(e => e.id === id).map(e => (e.type === 'end' ? 'end:' + e.reason : e.type === 'error' ? 'error:' + e.code : e.type)).join();
window.shape = () => ({ ai: typeof ai, keys: ai ? Object.keys(ai).sort().join() : '', characters: typeof eveCyno.characters, esi: typeof eveCyno.esi });
// The data API (`permissions.network` holds https://data.eve-cyno.dev): the host adds the user's data key, the page never holds it.
const da = eveCyno.dataapi;
window.dataShape = () => ({ type: typeof da, keys: da ? Object.keys(da).sort().join() : '' });
window.dataTools = async () => { try { return await da.tools(); } catch (e) { return code(e); } };
window.dataCall = async (tool, args) => { try { return await da.call({ tool, arguments: args }); } catch (e) { return code(e); } };
window.dataStatus = async () => { try { return await da.status(); } catch (e) { return code(e); } };
document.getElementById('out').textContent = ai ? 'ai ready' : 'no ai namespace';
