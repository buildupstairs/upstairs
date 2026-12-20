import { CLI_VERSION_HEADER } from "@upstairs/core";
import pkg from "../package.json" with { type: "json" };

/** This CLI's version, from package.json at build; it goes on every request to the server. */
export const CLI_VERSION: string = pkg.version;

/** The header every request to the server carries (PL-15). */
export const VERSION_HEADERS: Readonly<Record<string, string>> = {
  [CLI_VERSION_HEADER]: CLI_VERSION,
};

/** The server answered 426: this CLI is older than its minimum. `run` prints `copy.updateRequired`. */
export class UpdateRequired extends Error {
  constructor() {
    super("update required");
    this.name = "UpdateRequired";
  }
}
