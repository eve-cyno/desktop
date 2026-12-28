// Industry activity names: ESI sends the id only. A hand table of the ids ESI uses for character jobs; an id not in the table reads `Activity <id>`.
const ACTIVITIES: Readonly<Record<number, string>> = {
  1: 'Manufacturing',
  3: 'Researching Time Efficiency',
  4: 'Researching Material Efficiency',
  5: 'Copying',
  7: 'Reverse Engineering',
  8: 'Invention',
  9: 'Reactions',
  11: 'Reactions',
};

export function activityName(id: number): string {
  return ACTIVITIES[id] ?? `Activity ${id}`;
}
