/** The stage chips in their order; Delivered comes from ESI or a fact, not from a plan node. Shared by the plan labels and the store validator. */
export const STAGES = ['invention', 'pi', 'reactions', 'components', 'capital-components', 'hull-assembly'] as const;
export type Stage = (typeof STAGES)[number];
