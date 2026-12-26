import { copy } from "../copy.ts";
import type { Io } from "../io.ts";
import { weekNew } from "./week-new.ts";
import { weekReport } from "./week-report.ts";

// `npx upstairs week`: the report of the week (week-report.ts), and `week new` (week-new.ts).

export async function week(args: string[], io: Io): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === undefined) return weekReport(false, io);
  if (sub === "new") return weekNew(rest, io);
  if (sub === "--last" && rest.length === 0) return weekReport(true, io);
  if (sub === "-h" || sub === "--help") {
    io.out(copy.week.usage);
    return 0;
  }
  const wrong = sub === "--last" ? (rest[0] ?? "") : sub;
  if (wrong.startsWith("-")) io.err(copy.unknownOption(wrong));
  else if (sub === "--last") io.err(copy.unexpectedArgument("week", wrong));
  else io.err(copy.week.unknownSubcommand(wrong));
  io.err(copy.week.usage);
  return 2;
}
