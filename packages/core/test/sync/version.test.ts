import { describe, expect, it } from "vitest";
import {
  cliTooOld,
  CLI_VERSION_HEADER,
  MIN_CLI_VERSION,
  parseCliVersion,
} from "../../src/index.ts";

describe("cli version", () => {
  it("names the header and the minimum", () => {
    expect(CLI_VERSION_HEADER).toBe("x-upstairs-cli");
    expect(MIN_CLI_VERSION).toBe("0.1.0");
  });
  it.each([null, "0.0.9", "0.1", "v0.1.0", "0.1.0-beta.1", "x".repeat(300), "", "0.1.0, 0.1.0"])(
    "refuses %s",
    (raw) => {
      expect(cliTooOld(raw)).toBe(true);
    },
  );
  it.each(["0.1.0", "1.0.0", "0.2.0", "0.10.3"])("passes %s", (raw) => {
    expect(cliTooOld(raw)).toBe(false);
  });
  it("parses numbers", () => {
    expect(parseCliVersion("1.2.3")).toEqual([1, 2, 3]);
    expect(parseCliVersion("12345.0.0")).toBeNull();
  });
  it("takes a minimum", () => {
    expect(cliTooOld("0.1.0", "0.2.0")).toBe(true);
  });
});
