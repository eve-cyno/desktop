// The --test= mode of this run, or null: test modes exist only in test builds, so a product build ignores the flag.
// Kept apart from the modes themselves: the product loads this file, never the modules that script the app.
export const resolveTestMode = (argv: string[], testBuild: boolean): string | null =>
  testBuild ? argv.find(a => a.startsWith('--test='))?.slice(7) ?? null : null;
