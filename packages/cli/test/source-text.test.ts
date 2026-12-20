import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGES = join(import.meta.dirname, "../..");
const REPO = join(PACKAGES, "..");

// Bidi embeddings and overrides, bidi isolates, zero-width characters and
// the marks, and the BOM. Source and tests write them as `\u202e`-style
// escapes, so a reviewer sees each one and no line reads in another order.
const INVISIBLE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/u;

// The skill check's known-bad fixture for hidden text (plan P9) must hold the
// raw characters it proves the check refuses, and its known-good emoji fixture
// the raw zero width joiners of emoji such as woman technologist it proves the check allows.
// Both are inert test data.
const FIXTURES = join("packages", "core", "test", "fixtures", "skill-check");
const RAW_FIXTURES = [join(FIXTURES, "bad", "hidden_text"), join(FIXTURES, "good", "emoji-zwj")];

async function filesUnder(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true, recursive: true });
  } catch {
    return [];
  }
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
}

describe("the packages' source and tests", () => {
  it("hold no raw bidi, zero-width or BOM character", async () => {
    const found: string[] = [];
    let scanned = 0;
    for (const pkg of await readdir(PACKAGES, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      for (const sub of ["src", "test"]) {
        for (const file of await filesUnder(join(PACKAGES, pkg.name, sub))) {
          scanned += 1;
          if (RAW_FIXTURES.some((dir) => relative(REPO, file).startsWith(dir))) continue;
          const lines = (await readFile(file, "utf8")).split("\n");
          lines.forEach((line, i) => {
            const hit = INVISIBLE.exec(line);
            if (hit !== null) {
              const code = (hit[0].codePointAt(0) ?? 0).toString(16).padStart(4, "0");
              found.push(`${relative(REPO, file)}:${i + 1} U+${code.toUpperCase()}`);
            }
          });
        }
      }
    }
    expect(scanned).toBeGreaterThan(50);
    expect(found).toEqual([]);
  });
});
