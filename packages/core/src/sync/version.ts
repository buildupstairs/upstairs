/** The header every CLI request carries (plan H, PL-15). */
export const CLI_VERSION_HEADER = "x-upstairs-cli";

/** The oldest CLI the server answers. Raise it when a wire change breaks older ones. */
export const MIN_CLI_VERSION = "0.1.0";

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** `major.minor.patch` as numbers; anything else (a prerelease, a prefix, a long value) is null. */
export function parseCliVersion(raw: string | null): [number, number, number] | null {
  if (raw === null || !VERSION.test(raw)) return null;
  const [a, b, c] = raw.split(".").map(Number);
  if (a === undefined || b === undefined || c === undefined) return null;
  return [a, b, c];
}

/** True when the header is missing, malformed or below the minimum. */
export function cliTooOld(raw: string | null, minimum: string = MIN_CLI_VERSION): boolean {
  const have = parseCliVersion(raw);
  const need = parseCliVersion(minimum);
  if (have === null || need === null) return true;
  for (let i = 0; i < 3; i += 1) {
    const h = have[i] ?? 0;
    const n = need[i] ?? 0;
    if (h !== n) return h < n;
  }
  return false;
}

export * from "./tool.ts";
