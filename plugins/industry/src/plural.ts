/**
 * A count in front of a noun, in the number the count asks for: "1 job", "8 nodes". Every text of the plugin that puts a count before a
 * noun goes through here. `many` is the plural when it is not the noun plus "s"; `shown` is the count as the text shows it
 * (a grouped number), while `n` still picks the form.
 */
export const counted = (n: number | bigint, one: string, many = `${one}s`, shown = String(n)): string =>
  `${shown} ${n === 1 || n === 1n ? one : many}`;
