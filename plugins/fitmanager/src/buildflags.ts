// Build flags. Release builds keep standin and fakeEngine false. `scripts/build.mjs --dev` rewrites the compiled file (never this one) to turn them on.
// strictBoards: a class, attribute, tag or state that no design board draws throws. The shipped build turns it off in the compiled copy under dist/ only (never
// here and never in build/, which the tests run), where the page logs the name once and draws.
export const buildflags: { standin: boolean; fakeEngine: boolean; strictBoards: boolean } = { standin: false, fakeEngine: false, strictBoards: true };
