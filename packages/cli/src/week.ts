import { localDate, weekStart } from "@upstairs/core";

export { localWeekStart } from "@upstairs/core";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The Monday of the week `upstairs week new` starts, by this machine's date: from Friday to
 * Sunday the coming Monday, from Monday to Thursday this week's. Three days on, a Friday is in
 * the next week and a Thursday is not.
 */
export function newWeekStart(now: Date): string {
  const today = Date.parse(`${localDate(now)}T00:00:00Z`);
  return weekStart(new Date(today + 3 * DAY_MS));
}

/** The date `days` days on, or back for a negative number. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Midnight at the start of a date, by this machine's clock. */
export function localMidnight(date: string): Date {
  return new Date(`${date}T00:00:00`);
}
