import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FOLDER, localWeekStart } from "@upstairs/core";
import { loadState } from "@upstairs/core/mcp";
import { lumenFolder } from "../../../core/test/mcp/helpers.ts";

// Lumen in the week of a given day. The stdio server reads its clock from the
// machine, so the Inspector suite moves the fixture to the current week
// instead: every date in upstairs/ moves by the same number of whole weeks,
// and the plan's week, the parked idea's week, the cards, the decisions, the
// memory and run A1 keep their places relative to today's week.

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;

/** `date` (`YYYY-MM-DD`) moved by `days`; a string that is no calendar date throws. */
export function moveDate(date: string, days: number): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== date) {
    throw new Error(`${date} is not a calendar date`);
  }
  return new Date(at + days * DAY_MS).toISOString().slice(0, 10);
}

/** `text` with every `YYYY-MM-DD` in it moved by `days`. */
export function moveDates(text: string, days: number): string {
  return text.replace(DATE, (date) => moveDate(date, days));
}

export type LumenWeek = {
  /** The folder that holds `upstairs/`. */
  root: string;
  /** The Monday of today's local week, as the server computes it: the plan's `week_start` now. */
  week: string;
  /** How far every date moved, in days: a multiple of 7. */
  days: number;
};

/**
 * A temp copy of Lumen (`lumenFolder()`, with run A1) whose dates sit in the
 * local calendar week of `today`, computed with core's `localWeekStart` as
 * `upstairs mcp` computes it. Every `YYYY-MM-DD` in the Markdown files of
 * `upstairs/` moves by the days from the fixture's `week_start` to that week.
 * Throws unless the copy then loads with no issue and its plan is for that
 * week. Remove the folders with `removeLumenFolders`.
 */
export async function lumenFolderInWeek(today: Date): Promise<LumenWeek> {
  const root = await lumenFolder();
  const fixture = await loadState(root);
  const from = fixture.state.plan?.week_start;
  if (from === undefined || fixture.issues.length > 0) {
    throw new Error(`the Lumen fixture did not load: ${JSON.stringify(fixture.issues)}`);
  }
  const week = localWeekStart(today);
  const days = Math.round((Date.parse(week) - Date.parse(from)) / DAY_MS);
  if (days !== 0) {
    const folder = join(root, FOLDER);
    const files = (await readdir(folder, { recursive: true })).filter((f) => f.endsWith(".md"));
    for (const file of files) {
      const path = join(folder, file);
      const text = await readFile(path, "utf8");
      const moved = moveDates(text, days);
      if (moved !== text) await writeFile(path, moved);
    }
  }
  const { state, issues } = await loadState(root);
  if (issues.length > 0 || state.plan?.week_start !== week) {
    throw new Error(
      `Lumen moved to the week of ${week} did not load cleanly: ${JSON.stringify(issues)}`,
    );
  }
  return { root, week, days };
}
