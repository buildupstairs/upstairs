import type { z } from "zod";

export type Issue = { path: string; message: string };
export type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail(path: string, message: string): Result<never> {
  return { ok: false, issues: [{ path, message }] };
}

export function issuesFromZod(path: string, error: z.ZodError): Issue[] {
  const issues: Issue[] = [];
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        issues.push({ path, message: `unknown key ${key}` });
      }
      continue;
    }
    const keyPath = issue.path.map(String).join(".");
    issues.push({
      path,
      message: keyPath === "" ? issue.message : `${keyPath}: ${issue.message}`,
    });
  }
  return issues;
}
