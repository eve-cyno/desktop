// The structure services a facility profile can list: the editor's checkboxes and the only ids a share code may carry. Pure data.

/** [service module type id, name], in the editor's order. */
export const SERVICES: ReadonlyArray<readonly [id: number, name: string]> = Object.freeze([
  Object.freeze([35878, 'Standup Manufacturing Plant I'] as const),
  Object.freeze([35881, 'Standup Capital Shipyard I'] as const),
  Object.freeze([35877, 'Standup Supercapital Shipyard I'] as const),
  Object.freeze([35886, 'Standup Invention Lab I'] as const),
  Object.freeze([45537, 'Standup Composite Reactor I'] as const),
  Object.freeze([45538, 'Standup Hybrid Reactor I'] as const),
]);

/** Whether `id` is one of the six known service ids. */
export const isService = (id: number): boolean => SERVICES.some(([s]) => s === id);
