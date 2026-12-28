// The only place the plugin touches the host: the eveCyno global the host injects. Types only come from the API package.
export const api: () => import('@eve-cyno/plugin-api').EveCyno = () => (globalThis as unknown as { eveCyno: import('@eve-cyno/plugin-api').EveCyno }).eveCyno;
