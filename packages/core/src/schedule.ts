import { SCHEDULE_MAX_TIMES } from "./models.ts";

type Day = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** The days an agent runs (0 is Sunday) and the local times of its runs. */
export type Schedule = {
  days: ReadonlySet<Day>;
  times: readonly { hour: number; minute: number }[];
};

const NAMES: Readonly<Record<string, Day>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};
const GROUPS: Readonly<Record<string, readonly Day[]>> = {
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [0, 6],
};
const TIME = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

/**
 * Reads `<days> <HH:MM>[, <HH:MM>]...` (decision D1): days are daily, weekdays, weekends, or a
 * comma list of mon to sun without spaces; 1 to SCHEDULE_MAX_TIMES 24-hour times. Case is ignored
 * and the ends are trimmed. Anything else gives null: a free-text schedule never runs.
 */
export function parseSchedule(text: string): Schedule | null {
  const match = /^(\S+) (\S.*)$/.exec(text.trim().toLowerCase());
  if (!match) return null;
  const [, dayText = "", timeText = ""] = match;
  const days = new Set<Day>();
  const group = Object.hasOwn(GROUPS, dayText) ? GROUPS[dayText] : undefined;
  if (group) for (const d of group) days.add(d);
  else {
    for (const name of dayText.split(",")) {
      const d = Object.hasOwn(NAMES, name) ? NAMES[name] : undefined;
      if (d === undefined) return null;
      days.add(d);
    }
  }
  const parts = timeText.split(", ");
  if (parts.length < 1 || parts.length > SCHEDULE_MAX_TIMES) return null;
  const times: { hour: number; minute: number }[] = [];
  for (const part of parts) {
    const t = TIME.exec(part);
    if (!t) return null;
    times.push({ hour: Number(t[1]), minute: Number(t[2]) });
  }
  return { days, times };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function local(timezone: string, at: Date): { slot: string; day: Day; hour: number } {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    });
    formatters.set(timezone, f);
  }
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(at)) p[part.type] = part.value;
  const year = Number(p.year);
  const month = Number(p.month);
  const date = Number(p.day);
  const hour = Number(p.hour);
  const day = new Date(Date.UTC(year, month - 1, date)).getUTCDay() as Day;
  return { slot: `${p.year}-${p.month}-${p.day}T${String(hour).padStart(2, "0")}`, day, hour };
}

/**
 * The slots (local `YYYY-MM-DDTHH`) of the local hours of `now - 1 h` and `now` that the schedule
 * hits, oldest first, without duplicates (decision D2). A local hour that does not exist (spring
 * forward) gives no slot; a repeated hour (fall back) gives one. The minute is ignored.
 * Throws a RangeError for a timezone Intl does not know.
 */
export function slotsDue(schedule: Schedule, timezone: string, now: Date): string[] {
  const out: string[] = [];
  for (const at of [new Date(now.getTime() - 3_600_000), now]) {
    const l = local(timezone, at);
    if (!schedule.days.has(l.day)) continue;
    if (!schedule.times.some((t) => t.hour === l.hour)) continue;
    if (!out.includes(l.slot)) out.push(l.slot);
  }
  return out;
}

/**
 * The slot (local `YYYY-MM-DDTHH`) of the instant's hour in the zone, as slotsDue writes it: the
 * scheduler tells a slot of the current hour from one of the look-back with it (QAS-24 O-3).
 * Throws a RangeError for a timezone Intl does not know.
 */
export function slotAt(timezone: string, at: Date): string {
  return local(timezone, at).slot;
}

const wallFormatters = new Map<string, Intl.DateTimeFormat>();

type Wall = { y: number; mo: number; d: number; h: number; mi: number };

function wall(timezone: string, at: Date): Wall {
  let f = wallFormatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    wallFormatters.set(timezone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(at)) p[part.type] = Number(part.value);
  return { y: p.year ?? 0, mo: p.month ?? 0, d: p.day ?? 0, h: p.hour ?? 0, mi: p.minute ?? 0 };
}

const wallMs = (w: Wall): number => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);

/** The instant a local wall time happens in the zone, or null when it does not exist (DST gap). */
function instantOf(timezone: string, w: Wall): Date | null {
  const guess = wallMs(w);
  let at = new Date(guess);
  for (let i = 0; i < 2; i += 1) {
    at = new Date(guess - (wallMs(wall(timezone, at)) - at.getTime()));
    if (wallMs(wall(timezone, at)) === guess) return at;
  }
  return null;
}

const HOUR_MS = 3_600_000;

/**
 * The hourly tick that starts a slot (D2): the first top of a UTC hour at or after its local
 * hour began. In a whole-hour zone that is the local hour's start; in a half-hour zone such as
 * Asia/Kolkata, local 09:00 is 03:30Z, and the tick that sees local 09 runs at 04:00Z.
 */
function tickOf(at: Date, minute: number): number {
  return Math.ceil((at.getTime() - minute * 60_000) / HOUR_MS) * HOUR_MS;
}

/**
 * The next instant at or after `now` that the schedule hits, looking at most 8 local days ahead:
 * the local day and time in the company's zone. A local time that does not exist (spring forward)
 * is skipped. Null when the schedule has no day in that window. Throws a RangeError for a
 * timezone Intl does not know.
 *
 * With `afterTick`, a slot whose tick has come (tickOf, at or before `now`) is past too, even
 * when its minute is still ahead: the run starts at the top of the hour, not at the minute, so
 * `daily 09:30` at 09:10 in a whole-hour zone gives tomorrow's 09:30 (QAS-24 O-2). The budget
 * view's "next run" uses it.
 */
export function nextSlot(
  schedule: Schedule,
  timezone: string,
  now: Date,
  options: { afterTick?: boolean } = {},
): Date | null {
  const today = wall(timezone, now);
  const times = [...schedule.times].sort((a, b) => a.hour - b.hour || a.minute - b.minute);
  for (let offset = 0; offset <= 8; offset += 1) {
    const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + offset));
    if (!schedule.days.has(date.getUTCDay() as Day)) continue;
    for (const t of times) {
      const at = instantOf(timezone, {
        y: date.getUTCFullYear(),
        mo: date.getUTCMonth() + 1,
        d: date.getUTCDate(),
        h: t.hour,
        mi: t.minute,
      });
      if (at === null) continue;
      const ahead =
        options.afterTick === true
          ? tickOf(at, t.minute) > now.getTime()
          : at.getTime() >= now.getTime();
      if (ahead) return at;
    }
  }
  return null;
}
