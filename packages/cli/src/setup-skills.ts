// The one list of setup skills. generate.ts and build.mjs both read it, so it
// imports nothing: build.mjs loads this file on Node 24 with type stripping.

/** The skills every project gets, before and after the interview. */
export const SETUP_SKILLS: readonly string[] = [
  "upstairs-interview",
  "upstairs-team-builder",
  "writing-rules",
];
