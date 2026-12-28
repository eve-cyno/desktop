// Build flags. strictBoards: a class, hook or state that no design board draws throws. scripts/build.mjs turns it off in the compiled copy under dist/ only
// (never here and never in build/, which the tests run), where the view logs the name once and draws.
export const buildflags: { strictBoards: boolean } = { strictBoards: true };
