import { describe, expect, it } from "vitest";
import { nextSlot, parseSchedule, slotAt, slotsDue } from "../src/schedule.ts";

const BRU = "Europe/Brussels";
const at = (iso: string): Date => new Date(iso);

describe("parseSchedule", () => {
  it("reads the grammar", () => {
    const a = parseSchedule("weekdays 09:00");
    expect([...(a?.days ?? [])].sort()).toEqual([1, 2, 3, 4, 5]);
    expect(a?.times).toEqual([{ hour: 9, minute: 0 }]);
    const b = parseSchedule("mon,wed,fri 09:00, 14:00");
    expect(b?.days.size).toBe(3);
    expect(b?.times).toHaveLength(2);
    expect(parseSchedule("  Daily 07:30 ")?.times).toEqual([{ hour: 7, minute: 30 }]);
  });
  it.each([
    "daily 9:00",
    "daily 24:00",
    "daily 09:60",
    "mon, wed 09:00",
    "daily 01:00, 02:00, 03:00, 04:00, 05:00",
    "",
    "every morning",
    "Mon 9am",
    "daily 25:00",
    "daily 09:00,10:00",
    "constructor 09:00",
    "__proto__ 09:00",
    "toString 09:00",
    "hasOwnProperty 09:00",
  ])("rejects %j", (text) => {
    expect(parseSchedule(text)).toBeNull();
  });
});

describe("slotsDue", () => {
  const weekdays = parseSchedule("weekdays 09:00")!;
  const daily = parseSchedule("daily 02:30")!;
  it("hits the local hour and looks back one hour", () => {
    expect(slotsDue(weekdays, BRU, at("2026-11-30T08:00:00Z"))).toEqual(["2026-11-30T09"]);
    expect(slotsDue(weekdays, BRU, at("2026-11-30T09:00:00Z"))).toEqual(["2026-11-30T09"]);
    expect(slotsDue(weekdays, BRU, at("2026-11-30T10:00:00Z"))).toEqual([]);
  });
  it("skips a day that is not scheduled", () => {
    expect(slotsDue(weekdays, BRU, at("2026-11-29T08:00:00Z"))).toEqual([]);
  });
  it("accepts a repeated day or time and gives one slot", () => {
    const a = parseSchedule("mon,mon 09:00");
    const b = parseSchedule("daily 09:00, 09:00");
    expect(a?.days.size).toBe(1);
    expect(b).not.toBeNull();
    expect(slotsDue(a!, BRU, at("2026-11-30T08:00:00Z"))).toEqual(["2026-11-30T09"]);
    expect(slotsDue(b!, BRU, at("2026-11-30T08:00:00Z"))).toEqual(["2026-11-30T09"]);
  });
  it("gives no slot for an hour that does not exist", () => {
    expect(slotsDue(daily, BRU, at("2027-03-27T01:00:00Z"))).toEqual(["2027-03-27T02"]);
    expect(slotsDue(parseSchedule("daily 03:30")!, BRU, at("2027-03-28T01:00:00Z"))).toEqual([
      "2027-03-28T03",
    ]);
    expect(slotsDue(daily, BRU, at("2027-03-28T01:00:00Z"))).toEqual([]);
    expect(slotsDue(daily, BRU, at("2027-03-28T02:00:00Z"))).toEqual([]);
  });
  it("gives the repeated hour exactly one slot at each tick", () => {
    for (const h of ["00", "01", "02"])
      expect(slotsDue(daily, BRU, at(`2026-10-25T${h}:00:00Z`)), h).toEqual(["2026-10-25T02"]);
  });
  it("works in a half-hour zone", () => {
    const nine = parseSchedule("daily 09:00")!;
    expect(slotsDue(nine, "Asia/Kolkata", at("2026-11-30T03:00:00Z"))).toEqual([]);
    expect(slotsDue(nine, "Asia/Kolkata", at("2026-11-30T04:00:00Z"))).toEqual(["2026-11-30T09"]);
    const half = parseSchedule("daily 09:30")!;
    expect(slotsDue(half, "Asia/Kolkata", at("2026-11-30T04:00:00Z"))).toEqual(["2026-11-30T09"]);
  });
});

describe("slotAt", () => {
  it("writes the local hour of an instant as slotsDue does", () => {
    expect(slotAt(BRU, at("2026-11-30T08:59:00Z"))).toBe("2026-11-30T09");
    expect(slotAt("Asia/Kolkata", at("2026-11-30T04:00:00Z"))).toBe("2026-11-30T09");
    expect(slotsDue(parseSchedule("daily 09:00")!, BRU, at("2026-11-30T08:00:00Z"))).toEqual([
      slotAt(BRU, at("2026-11-30T08:00:00Z")),
    ]);
  });
  it("throws a RangeError for an unknown zone", () => {
    expect(() => slotAt("Mars/Base", at("2026-11-30T08:00:00Z"))).toThrow(RangeError);
  });
});

describe("nextSlot", () => {
  const next = (text: string, iso: string, tz = BRU): string | null =>
    nextSlot(parseSchedule(text)!, tz, at(iso))?.toISOString() ?? null;

  it("finds the next time today, then the next day", () => {
    // 2026-11-25 is a Wednesday; Brussels is UTC+1.
    expect(next("daily 09:00, 14:00", "2026-11-25T07:00:00Z")).toBe("2026-11-25T08:00:00.000Z");
    expect(next("daily 09:00, 14:00", "2026-11-25T08:30:00Z")).toBe("2026-11-25T13:00:00.000Z");
    expect(next("daily 09:00, 14:00", "2026-11-25T13:30:00Z")).toBe("2026-11-26T08:00:00.000Z");
  });
  it("counts a time equal to now", () => {
    expect(next("daily 09:00", "2026-11-25T08:00:00Z")).toBe("2026-11-25T08:00:00.000Z");
  });
  it("skips days not in the schedule, across a weekend", () => {
    // Friday 2026-11-27 after 09:00 local: next is Monday.
    expect(next("weekdays 09:00", "2026-11-27T09:00:00Z")).toBe("2026-11-30T08:00:00.000Z");
  });
  it("uses the company's zone for the local day", () => {
    // 23:30 UTC on Wednesday is already Thursday 08:30 in Tokyo.
    expect(next("thu 09:00", "2026-11-25T23:30:00Z", "Asia/Tokyo")).toBe(
      "2026-11-26T00:00:00.000Z",
    );
  });
  it("reaches a single weekday a week away", () => {
    expect(next("wed 09:00", "2026-11-25T09:00:00Z")).toBe("2026-12-02T08:00:00.000Z");
  });
  it("skips a time inside the spring-forward gap", () => {
    // Brussels, 2026-03-29: 02:30 does not exist. Daily 02:30 goes to the next day (CEST, UTC+2).
    expect(next("daily 02:30", "2026-03-29T00:00:00Z")).toBe("2026-03-30T00:30:00.000Z");
  });
  it("reads a time after the clocks change in the new offset", () => {
    expect(next("daily 09:00", "2026-03-29T00:00:00Z")).toBe("2026-03-29T07:00:00.000Z");
  });
  it("throws for an unknown zone", () => {
    expect(() => next("daily 09:00", "2026-11-25T07:00:00Z", "Mars/Base")).toThrow(RangeError);
  });

  describe("with afterTick: a slot whose hour's tick has run is past (D2, QAS-24 O-2)", () => {
    const ticked = (text: string, iso: string, tz = BRU): string | null =>
      nextSlot(parseSchedule(text)!, tz, at(iso), { afterTick: true })?.toISOString() ?? null;

    it("daily 09:30 in Brussels: today at 08:59, tomorrow from 09:00 and at 09:10", () => {
      expect(ticked("daily 09:30", "2026-11-25T07:59:00Z")).toBe("2026-11-25T08:30:00.000Z");
      expect(ticked("daily 09:30", "2026-11-25T08:00:00Z")).toBe("2026-11-26T08:30:00.000Z");
      expect(ticked("daily 09:30", "2026-11-25T08:10:00Z")).toBe("2026-11-26T08:30:00.000Z");
      // Without the option, the slot's own minute is what counts.
      expect(next("daily 09:30", "2026-11-25T08:10:00Z")).toBe("2026-11-25T08:30:00.000Z");
    });
    it("a slot on the hour is past once its tick has come", () => {
      expect(ticked("daily 09:00", "2026-11-25T07:59:59Z")).toBe("2026-11-25T08:00:00.000Z");
      expect(ticked("daily 09:00", "2026-11-25T08:00:00Z")).toBe("2026-11-26T08:00:00.000Z");
    });
    it("goes to the next time the same day when there is one", () => {
      expect(ticked("daily 09:30, 14:00", "2026-11-25T08:10:00Z")).toBe("2026-11-25T13:00:00.000Z");
    });
    it("in a half-hour zone the tick of local 09 is at 09:30 (04:00Z in Kolkata)", () => {
      // Local 09:00 is 03:30Z there; the hourly tick that sees local 09 runs at 04:00Z.
      expect(ticked("daily 09:30", "2026-11-25T03:40:00Z", "Asia/Kolkata")).toBe(
        "2026-11-25T04:00:00.000Z",
      );
      expect(ticked("daily 09:30", "2026-11-25T04:00:00Z", "Asia/Kolkata")).toBe(
        "2026-11-26T04:00:00.000Z",
      );
    });
  });
});
