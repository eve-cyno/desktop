// The only place the plugin touches the host: the eveCyno global the host injects. Types only come from the API package.
export function getEveCyno(): import('@eve-cyno/plugin-api').EveCyno {
  return (globalThis as unknown as { eveCyno: import('@eve-cyno/plugin-api').EveCyno }).eveCyno;
}
