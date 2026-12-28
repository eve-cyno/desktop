// What a plain text for the player leaves out goes to the console, so a report from a player can still be traced.
// Only what is listed here is written: a code, and of a message the engine's own words, its field names and short numbers. Anything else, such as
// a name, a long id, a path or a token, is written as [..]. A word the engine gains later shows as [..] too, until it is added.

const WORDS: ReadonlySet<string> = new Set(`
  a above access activity after again an and another answer answers are array assign assist at attempts available bad basis be blueprint
  blueprints bought build buy bytes calculation call cancelled cannot canonical caps carried character characters cheapest choice claims
  confidence copies copy corporation cost cycle data decisions decryptor default delivered depth does done each embedded empty engine entries
  exact exactly exceed facilities fact facts failed filter floor for form frozen given goal got group has holds hub id ids implant implants in
  indices industry industrypack input internal invention is it its job jobs keep key kind known lacks ladder larger level levels limit lines
  list loader manufacturing market match material me member merged missing more most multiply must names needs negative neither nest next no
  node nodes none nor not note nothing now of one op or ordinal original other out outside own owner owners pack params personal pi pin pins
  place places plan planned price prices producer profile qty quantity range reaction reactions read recipe ref remain repeats request
  required reserved rest returned rev revision rows runs runtime search selector short skill slots snapshots so source starts step steps stock
  stopped strongest such sum system tags takes target targets te text than the this time timed to top type unassigned unit units unknown
  unordered user uses valid want what wip with
  activityId activityTaxE4 adjustedPrices assistPins blueprintTypeId busyUntil buyQuantity characterId createdAt decidedBy decryptorTypeId
  defaultPolicy endDate ESI esiJobId filterId finishAt groupId installerId jobFloors jobId jobKey jobsAsOf JSON linkedElsewhere maxRuns
  nodeKey productTypeId readyAt reservedElsewhere rigOverlap runCaps startAfter startAt startDate stationId stockAsOf stockAsOfByOwner
  systemId takenFacts taxE4 typeId
`.trim().split(/\s+/));

/** A part between spaces and punctuation: a word of the list or a number of at most 6 digits. */
const allowed = (part: string): boolean => /^-?\d{1,6}$/.test(part) || WORDS.has(part);
const listed = (s: string): string => s.slice(0, 400).replace(/\s+/g, ' ').replace(/[^\s"'`:;,.()[\]<>=]+/g, (part) => (allowed(part) ? part : '[..]'));
/** A code is lower-case words joined by `_`, with at most a status at its end. */
const code = (c: string): string => (c === '' ? 'no code' : c.length <= 32 && /^[a-z]+(?:_[a-z]+)*(?:_\d{1,3})?$/.test(c) ? c : '[code]');

/** One line in the console for a failure whose text was replaced by plain words. */
export function logDetail(what: string, failure: string, message = ''): void {
  console.error(`industry: ${listed(what)}`, code(failure), listed(message));
}
