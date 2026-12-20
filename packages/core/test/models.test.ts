import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BEDROCK_MODELS,
  costEur,
  costEurFor,
  COUNT_TOKENS_TIMEOUT_MS,
  PING_MS,
  RESULT_WAIT_MS,
  RESULT_WAIT_STEP_MS,
  SCHEDULE_BUDGET_MS,
  SCHEDULE_CONCURRENCY,
  SCHEDULE_MAX_TIMES,
  TOKEN_GRACE_MS,
  MODEL_TIERS,
  RUN_ALLOWED_BETAS,
  USD_TO_EUR,
  RUN_REWRITE_MAX_TURNS,
  COUNT_TOKENS_MAX_BYTES_PER_TOKEN,
  RUN_MAX_TURNS,
  tierOfModel,
} from "../src/index";

describe("model tiers", () => {
  it("maps the tiers to the model ids", () => {
    expect(MODEL_TIERS.cheap.id).toBe("claude-haiku-5-5");
    expect(MODEL_TIERS.strong.id).toBe("claude-sonnet-5-5");
  });

  it("names how each model turns thinking off", () => {
    expect(MODEL_TIERS.strong.thinkingOff).toBe("between_tools");
    expect(MODEL_TIERS.cheap.thinkingOff).toBe("disabled");
  });

  it("names a Bedrock model for each tier", () => {
    expect(BEDROCK_MODELS.strong).toEqual({
      id: "eu.anthropic.claude-sonnet-5-5",
      usdPerMInput: 2.2,
      usdPerMOutput: 11,
      thinkingOff: "between_tools",
      cacheReadFactor: 0.05,
      longContext: null,
    });
    expect(BEDROCK_MODELS.cheap).toEqual({
      id: "eu.anthropic.claude-haiku-5-5",
      usdPerMInput: 0.11,
      usdPerMOutput: 0.55,
      thinkingOff: "disabled",
      cacheReadFactor: 0.1,
      longContext: { aboveInputTokens: 100_000, factor: 5 },
    });
    expect(Object.isFrozen(BEDROCK_MODELS)).toBe(true);
    expect(Object.isFrozen(BEDROCK_MODELS.strong)).toBe(true);
    expect(Object.isFrozen(BEDROCK_MODELS.cheap)).toBe(true);
  });

  it("prices a model entry as costEur prices its tier", () => {
    for (const tier of ["cheap", "strong"] as const) {
      expect(costEurFor(MODEL_TIERS[tier], 1234, 567)).toBe(costEur(tier, 1234, 567));
      expect(costEurFor(MODEL_TIERS[tier], 0, 0)).toBe(0);
    }
    expect(costEurFor(BEDROCK_MODELS.strong, 1_000_000, 0)).toBeCloseTo(2.2 * USD_TO_EUR);
    expect(costEurFor(BEDROCK_MODELS.strong, 0, 1_000_000)).toBeCloseTo(11 * USD_TO_EUR);
    expect(() => costEurFor(BEDROCK_MODELS.cheap, -1, 0)).toThrow(RangeError);
  });

  it("prices input tokens in euro", () => {
    expect(costEur("strong", 1_000_000, 0)).toBeCloseTo(2 * USD_TO_EUR);
    // Above 100,000 input tokens the cheap tier costs 5 times (CM-08).
    expect(costEur("cheap", 1_000_000, 0)).toBeCloseTo(0.1 * USD_TO_EUR * 5);
    expect(costEur("cheap", 100_000, 0)).toBeCloseTo(0.01 * USD_TO_EUR);
  });

  it("prices output tokens in euro", () => {
    expect(costEur("cheap", 0, 1_000_000)).toBeCloseTo(0.5 * USD_TO_EUR);
    expect(costEur("strong", 0, 1_000_000)).toBeCloseTo(10 * USD_TO_EUR);
  });

  it("adds input and output", () => {
    expect(costEur("strong", 500_000, 100_000)).toBeCloseTo((1 + 1) * USD_TO_EUR);
  });

  it("costs nothing for zero tokens", () => {
    expect(costEur("cheap", 0, 0)).toBe(0);
  });

  it.each([
    [-1, 0],
    [0, -1],
    [Number.NaN, 0],
    [0, Number.POSITIVE_INFINITY],
  ])("refuses token counts %s and %s", (input, output) => {
    expect(() => costEur("cheap", input, output)).toThrow();
  });
});

describe("RUN_ALLOWED_BETAS", () => {
  it("holds no beta that raises the price or lets the provider reach out", () => {
    const refused = [
      "context-1m",
      "fast-mode",
      "extended-cache-ttl",
      "mcp",
      "code-execution",
      "files-api",
      "web-fetch",
      "web-search",
      "computer-use",
      "skills",
      "container",
      "tool-search",
      "advanced-tool-use",
      "advisor",
      "fallback",
      "inline-tools",
      "mid-conversation-tool-changes",
    ];
    for (const beta of RUN_ALLOWED_BETAS) {
      expect(refused.filter((part) => beta.includes(part))).toEqual([]);
    }
  });

  it("is frozen, with each beta once and of the dated form", () => {
    expect(Object.isFrozen(RUN_ALLOWED_BETAS)).toBe(true);
    expect(new Set(RUN_ALLOWED_BETAS).size).toBe(RUN_ALLOWED_BETAS.length);
    for (const beta of RUN_ALLOWED_BETAS)
      expect(beta).toMatch(/^[a-z0-9-]+-20\d{6}$|^[a-z0-9-]+-20\d{2}-\d{2}-\d{2}$/);
  });
});

describe("the run constants (D10 of P10b-2)", () => {
  const VALUES = {
    TOKEN_GRACE_MS: 60_000,
    PING_MS: 15_000,
    COUNT_TOKENS_TIMEOUT_MS: 30_000,
    RESULT_WAIT_MS: 15_000,
    RESULT_WAIT_STEP_MS: 250,
    SCHEDULE_CONCURRENCY: 4,
    SCHEDULE_BUDGET_MS: 240_000,
    SCHEDULE_MAX_TIMES: 4,
  };

  it("holds them with their values", () => {
    expect({
      TOKEN_GRACE_MS,
      PING_MS,
      COUNT_TOKENS_TIMEOUT_MS,
      RESULT_WAIT_MS,
      RESULT_WAIT_STEP_MS,
      SCHEDULE_CONCURRENCY,
      SCHEDULE_BUDGET_MS,
      SCHEDULE_MAX_TIMES,
    }).toEqual(VALUES);
  });

  it("is declared in models.ts only: no other source file declares one", () => {
    const root = new URL("../../../", import.meta.url).pathname;
    // .local-runs: the runner sandbox's ignored copies of past local runs (hundreds on a
    // working Mac), not source; walking them made this test time out.
    const skip = new Set(["node_modules", "dist", ".next", ".turbo", "coverage", ".local-runs"]);
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name)) files.push(path);
      }
    };
    // The public repository has no apps/ folder; a missing folder holds no declaration.
    for (const top of ["apps", "packages"]) if (existsSync(join(root, top))) walk(join(root, top));
    const pattern = new RegExp(`\\b(const|let|var)\\s+(${Object.keys(VALUES).join("|")})\\b`);
    const declared = files
      .filter((file) => !file.endsWith(join("packages", "core", "src", "models.ts")))
      .filter((file) => pattern.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(root.length));
    expect(declared).toEqual([]);
  });
});

describe("tierOfModel", () => {
  it("maps each tier's id under both providers", () => {
    expect(tierOfModel(MODEL_TIERS.cheap.id, "anthropic")).toBe("cheap");
    expect(tierOfModel(MODEL_TIERS.strong.id, "anthropic")).toBe("strong");
    expect(tierOfModel(BEDROCK_MODELS.cheap.id, "bedrock")).toBe("cheap");
    expect(tierOfModel(BEDROCK_MODELS.strong.id, "bedrock")).toBe("strong");
  });
  it("gives null for any other id, and for another provider's id", () => {
    expect(tierOfModel("claude-opus-5", "anthropic")).toBeNull();
    expect(tierOfModel(BEDROCK_MODELS.strong.id, "anthropic")).toBeNull();
    expect(tierOfModel(MODEL_TIERS.cheap.id, "bedrock")).toBeNull();
    expect(tierOfModel("", "bedrock")).toBeNull();
  });
});

describe("the rewrite's turns", () => {
  // Three memory reads, a skill, previous-draft.md and the answer, with room to spare (the
  // controller's ruling in the final review).
  it("is 8", () => {
    expect(RUN_REWRITE_MAX_TURNS).toBe(8);
    expect(RUN_REWRITE_MAX_TURNS).toBeLessThan(RUN_MAX_TURNS);
  });
});

describe("the floor under a provider's token count (QAS-25 F-3)", () => {
  // A count below one token per 16 bytes of the body is no count: the proxy keeps the byte bound.
  it("is 16 bytes per token", () => {
    expect(COUNT_TOKENS_MAX_BYTES_PER_TOKEN).toBe(16);
  });
});
