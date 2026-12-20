// Bundles src/bin.ts with core into dist/cli.js and copies the skills next to it.
// Writes dist/THIRD-PARTY-NOTICES.txt with the name, version, license and
// license text (and NOTICE file) of each npm package with code in the bundle,
// as esbuild's metafile lists them, and of each package the source maps of
// those files name, such as the code the SDK bundled into its own files, with
// the texts kept in notices/. It stops with exit 1 when a package has no
// license or no license text.
//
// Usage: node build.mjs [outdir] [--release] [--skills <dir>]   (any order)
//   outdir     where the bundle goes (default: dist)
//   --skills   the skills folder to copy from (default: ../skills)
//   --release  the build `npm pack` runs (prepack). It ships only the skills a
//              role or the setup needs, and refuses unless each of them has a
//              current passing eval result on both tiers (evals/results.json).
//              It checks before it touches outdir, so a refused release leaves
//              an existing bundle as it is.
//
// It stops, with one line and exit 1, a bundle that would carry code from a workspace package
// other than the CLI, core and templates (every other workspace package stays private), and
// leaves no bundle behind.
//
// It refuses, with one line and exit 2, a skills folder that does not exist,
// an outdir that holds packages/cli or the skills folder, or lies inside the
// skills folder, and an outdir inside packages/cli other than dist and the
// folders under dist.
//
// --release imports TypeScript (@upstairs/templates, src/setup-skills.ts and
// the eval results that release-gate.mjs reads), so it needs Node 24, the
// repo's engine, which strips types by default. release-gate.mjs is only in the
// maintainers' repository, so --release refuses where it is missing. The dev
// build imports no TypeScript and ships every skill.
import { chmod, cp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { build } from "esbuild";

const USAGE = "Usage: node build.mjs [outdir] [--release] [--skills <dir>]";
const here = import.meta.dirname;

/** The options, or a message for a usage error. */
function parseArgs(args) {
  const opts = { outdir: undefined, release: false, skills: undefined };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--release") {
      opts.release = true;
    } else if (arg === "--skills") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("-"))
        return { error: "--skills needs a folder." };
      opts.skills = value;
      i++;
    } else if (arg.startsWith("-")) {
      return { error: `Unknown option ${arg}.` };
    } else if (opts.outdir === undefined) {
      opts.outdir = arg;
    } else {
      return { error: `Give one outdir, not ${opts.outdir} and ${arg}.` };
    }
  }
  return { opts };
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The path with symlinks resolved, as far as it exists; the rest is joined on as given. */
async function realPath(path) {
  const rest = [];
  let head = path;
  for (;;) {
    try {
      return join(await realpath(head), ...rest);
    } catch {
      const parent = dirname(head);
      if (parent === head) return path;
      rest.unshift(basename(head));
      head = parent;
    }
  }
}

/** True when `path` is `folder` or inside it. */
function within(path, folder) {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/**
 * The line that refuses the build, or null. The build empties outdir and
 * copies the skills into it, so outdir must not hold packages/cli or the
 * skills folder, must not lie inside the skills folder, and inside
 * packages/cli it must be dist or a folder under dist.
 */
async function guard(outdir, skillsSrc) {
  let info;
  try {
    info = await stat(skillsSrc);
  } catch {
    return `The skills folder ${skillsSrc} does not exist.`;
  }
  if (!info.isDirectory()) return `The skills path ${skillsSrc} is not a folder.`;
  const [out, skills, cli] = await Promise.all([
    realPath(outdir),
    realPath(skillsSrc),
    realPath(here),
  ]);
  if (within(cli, out)) return `build.mjs will not empty ${outdir}, it holds packages/cli.`;
  if (within(out, cli) && !within(out, join(cli, "dist"))) {
    return `build.mjs will not empty ${outdir}, it is inside packages/cli. Use dist or a folder outside the package.`;
  }
  if (out === skills) return `build.mjs will not empty ${outdir}, it is the skills folder.`;
  if (within(skills, out)) {
    return `build.mjs will not empty ${outdir}, it holds the skills folder ${skillsSrc}.`;
  }
  if (within(out, skills)) {
    return `build.mjs will not build into ${outdir}, it is inside the skills folder ${skillsSrc}.`;
  }
  return null;
}

const NOTICES = "THIRD-PARTY-NOTICES.txt";
const LICENSE_FILE = /^(licen[cs]e(-mit)?|copying)(\.(md|txt|markdown))?$/i;
// Apache-2.0 4(d): a copy carries the NOTICE file of the work.
const NOTICE_FILE = /^notice(\.(md|txt))?$/i;
const RULE = "-".repeat(80);
// The license texts of packages that came inside the files of another
// package: they are not installed, so the repo keeps their texts, copied from
// the published packages, as `<name>@<version>.txt` (a scoped name with `+`
// for `/`), and their licenses in licenses.json.
const KEPT = join(here, "notices");
const KEPT_LICENSES = "licenses.json";
// A source under node_modules, as pnpm lays it out: the folder of the
// package's version, then the package.
const PNPM_SOURCE = /(?:^|\/)node_modules\/\.pnpm\/([^/]+)\/node_modules\/((?:@[^/]+\/)?[^/]+)\//;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The file's text, or undefined when there is no file. */
async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

/** The workspace packages whose source may go into the public bundle besides the CLI's own. */
const PUBLIC_PACKAGES = new Set(["@upstairs/core", "@upstairs/templates"]);

/** The folder and name of the nearest package.json at or above `file`'s folder, or null. */
async function owner(file, cache) {
  let folder = dirname(file);
  for (;;) {
    if (cache.has(folder)) return cache.get(folder);
    let found = null;
    try {
      const manifest = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
      // A package.json without a name (a nested config file) names no package: look further up.
      found = typeof manifest.name === "string" ? { folder, name: manifest.name } : null;
    } catch {
      found = null;
    }
    if (found) {
      cache.set(folder, found);
      return found;
    }
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

/**
 * The first bundled file from a workspace package that is not public, as `{ pkg, file }`, or
 * null. A file counts when it lands in the output. Files of the CLI itself and of npm packages
 * (a `node_modules` folder in the path) are fine; any other file's package is the nearest
 * package.json above it, and only core and templates are public.
 */
async function privateSource(metafile) {
  const cache = new Map();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      if (bytesInOutput === 0) continue;
      const file = resolve(here, input);
      if (within(file, here) || file.split(sep).includes("node_modules")) continue;
      const pkg = await owner(file, cache);
      if (pkg && PUBLIC_PACKAGES.has(pkg.name)) continue;
      const shown = pkg ? relative(dirname(pkg.folder), file) : file;
      return { pkg: pkg ? pkg.name : "outside any package", file: shown.split(sep).join("/") };
    }
  }
  return null;
}

/**
 * Each npm package with code in the bundle: its folder, the part of an input
 * path up to the package after its last node_modules, and its bundled files.
 * Inputs with no bytes in the output, and the workspace packages, which are
 * upstairs' own code, do not count.
 */
function bundledPackages(metafile) {
  const packages = new Map();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      if (bytesInOutput === 0) continue;
      const file = resolve(here, input);
      const parts = file.split(sep);
      const at = parts.lastIndexOf("node_modules");
      if (at === -1) continue;
      const scoped = (parts[at + 1] ?? "").startsWith("@");
      const root = parts.slice(0, at + (scoped ? 3 : 2)).join(sep);
      const files = packages.get(root) ?? new Set();
      files.add(file);
      packages.set(root, files);
    }
  }
  return packages;
}

/**
 * The source map of a bundled file: the one its sourceMappingURL comment
 * names (a file or a data URL), else `<file>.map`, else none. `{ error }`
 * when the comment names a file that is not there, since then nothing tells
 * what the file carries.
 */
async function sourceMap(file) {
  const text = await readFile(file, "utf8");
  const url = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(text)?.[1];
  if (url?.startsWith("data:")) {
    const comma = url.indexOf(",");
    const body = url.slice(comma + 1);
    const json = url.slice(0, comma).endsWith(";base64")
      ? Buffer.from(body, "base64").toString("utf8")
      : decodeURIComponent(body);
    return { path: file, map: JSON.parse(json) };
  }
  const path = url === undefined ? `${file}.map` : resolve(dirname(file), decodeURIComponent(url));
  const json = await readOptional(path);
  if (json === undefined) {
    if (url === undefined) return {};
    return {
      error: `The build stopped: ${file} names the source map ${path}, which is not there.`,
    };
  }
  return { path, map: JSON.parse(json) };
}

/**
 * The packages whose code a source map says the file holds: `{ name, version }`
 * for each source under node_modules, or `{ error }` for one whose package
 * and version it cannot tell.
 */
function mapPackages(map, path) {
  const found = [];
  for (const raw of map.sources ?? []) {
    const source = String(raw).replaceAll("\\", "/");
    if (!/(?:^|\/)node_modules\//.test(source)) continue;
    const match = PNPM_SOURCE.exec(source);
    const name = match?.[2];
    const prefix = `${name?.replace("/", "+")}@`;
    const folder = match?.[1] ?? "";
    const version = folder.startsWith(prefix) ? folder.slice(prefix.length).split(/[_(]/)[0] : "";
    if (name === undefined || !SEMVER.test(version)) {
      return {
        error: `The build stopped: ${path} names ${source}, and build.mjs cannot tell its package and version.`,
      };
    }
    found.push({ name, version });
  }
  return { found };
}

/** The licenses of the kept texts by `<name>@<version>`, or `{ error }`. */
async function keptLicenses() {
  const text = await readOptional(join(KEPT, KEPT_LICENSES));
  if (text === undefined) return { licenses: {} };
  const value = JSON.parse(text);
  const valid =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every((v) => typeof v === "string" && v !== "");
  if (!valid) {
    return {
      error: `The build stopped: notices/${KEPT_LICENSES} must map each <name>@<version> to its license.`,
    };
  }
  return { licenses: value };
}

/** The license a package.json names: `license`, or the older `license.type` or `licenses`. */
function licenseOf(pkg) {
  if (typeof pkg.license === "string" && pkg.license !== "") return pkg.license;
  if (typeof pkg.license?.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    return pkg.licenses.map((l) => l.type).join(" OR ");
  }
  return undefined;
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The notices for `packages` (from bundledPackages): each package with its
 * license files and NOTICE file, then each package that the source maps of
 * its bundled files name, with the text kept in notices/. `{ error }` for a
 * package without a license or its text.
 */
async function notices(packages, version) {
  const entries = new Map();
  const inside = new Map();
  for (const [root, bundled] of packages) {
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const id = `${pkg.name} ${pkg.version}`;
    const license = licenseOf(pkg);
    if (license === undefined) {
      return {
        error: `The build stopped: ${id} names no license in ${join(root, "package.json")}.`,
      };
    }
    const names = (await readdir(root)).sort();
    const files = names.filter((name) => LICENSE_FILE.test(name));
    if (files.length === 0) {
      return { error: `The build stopped: ${id} has no license file in ${root}.` };
    }
    files.push(...names.filter((name) => NOTICE_FILE.test(name)));
    const texts = await Promise.all(files.map((name) => readFile(join(root, name), "utf8")));
    entries.set(id, { id, license, text: texts.map((t) => t.trim()).join("\n\n") });

    for (const file of [...bundled].sort()) {
      const found = await sourceMap(file);
      if (found.error) return found;
      if (found.map === undefined) continue;
      const listed = mapPackages(found.map, found.path);
      if (listed.error) return listed;
      for (const { name, version: v } of listed.found) {
        const key = `${name} ${v}`;
        const entry = inside.get(key) ?? { id: key, name, version: v, hosts: new Set() };
        entry.hosts.add(id);
        inside.set(key, entry);
      }
    }
  }

  const kept = await keptLicenses();
  if (kept.error) return kept;
  for (const entry of [...inside.values()].sort(byId)) {
    // A package that is also in the bundle on its own has its entry already.
    if (entries.has(entry.id)) continue;
    const hosts = [...entry.hosts].sort().join(", ");
    const file = `${entry.name.replace("/", "+")}@${entry.version}.txt`;
    const license = kept.licenses[`${entry.name}@${entry.version}`];
    const text = await readOptional(join(KEPT, file));
    if (license === undefined || text === undefined) {
      return {
        error: `The build stopped: ${hosts} bundles ${entry.id}, and notices/ has no license text for it. Copy the license text of the published package to notices/${file} and name its license in notices/${KEPT_LICENSES}.`,
      };
    }
    entries.set(entry.id, { id: entry.id, license, hosts, text: text.trim() });
  }

  const lines = [
    `Third-party notices for upstairs ${version}`,
    "",
    "dist/cli.js holds code from the packages below. Each package comes with its name, version, license and license text. A package that came inside the files of another package names that package under Bundled in.",
  ];
  for (const entry of [...entries.values()].sort(byId)) {
    lines.push("", RULE, "", entry.id, `License: ${entry.license}`);
    if (entry.hosts !== undefined) lines.push(`Bundled in: ${entry.hosts}`);
    lines.push("", entry.text);
  }
  return { text: `${lines.join("\n")}\n` };
}

/** Every skill a role or the setup needs, each once. */
async function neededSkills() {
  const [{ ROLES }, { SETUP_SKILLS }] = await Promise.all([
    import("@upstairs/templates"),
    import("./src/setup-skills.ts"),
  ]);
  return [...new Set([...ROLES.flatMap((r) => r.skills), ...SETUP_SKILLS])];
}

/**
 * The release gate (release-gate.mjs), whose `refusals` gives one line per needed skill that
 * cannot ship; null when this checkout has none (the public repository).
 */
async function releaseGate() {
  if (!(await stat(join(here, "release-gate.mjs")).catch(() => null))) return null;
  return import(new URL("./release-gate.mjs", import.meta.url).href);
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    process.stderr.write(`${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  const { opts } = parsed;
  const outdir = resolve(here, opts.outdir ?? "dist");
  const skillsSrc = resolve(here, opts.skills ?? "../skills");
  const pkg = JSON.parse(await readFile(join(here, "package.json"), "utf8"));
  if (typeof pkg.version !== "string") throw new Error("packages/cli/package.json has no version.");

  // Before anything is read for the release check, emptied or built.
  const refused = await guard(outdir, skillsSrc);
  if (refused) {
    process.stderr.write(`${refused}\n`);
    return 2;
  }

  // null ships every skill folder (the dev build).
  let shipped = null;
  if (opts.release) {
    const gate = await releaseGate();
    if (gate === null) {
      process.stderr.write(
        "The release build runs only in the maintainers' repository: release-gate.mjs is not here.\n",
      );
      return 2;
    }
    const needed = await neededSkills();
    const lines = await gate.refusals(skillsSrc, needed);
    if (lines.length > 0) {
      const count = lines.length === 1 ? "1 skill has" : `${lines.length} skills have`;
      process.stderr.write(
        [
          `The release build stopped: ${count} no current passing eval result on both tiers.`,
          ...lines,
          "Run pnpm eval <skill> --tier both for each of them, then build again.",
          "",
        ].join("\n"),
      );
      return 1;
    }
    shipped = needed;
  }

  await rm(outdir, { recursive: true, force: true });

  const result = await build({
    absWorkingDir: here,
    metafile: true,
    entryPoints: [join(here, "src/bin.ts")],
    outfile: join(outdir, "cli.js"),
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    // Some bundled dependencies ship CommonJS for node (yaml) and call require()
    // for node built-ins; an ESM bundle needs a real require for those.
    banner: {
      js: [
        "#!/usr/bin/env node",
        'import { createRequire as __upstairsCreateRequire } from "node:module";',
        "const require = __upstairsCreateRequire(import.meta.url);",
      ].join("\n"),
    },
    define: {
      __UPSTAIRS_VERSION__: JSON.stringify(pkg.version),
      __UPSTAIRS_BUNDLED__: "true",
    },
    logLevel: "warning",
  });
  const leak = await privateSource(result.metafile);
  if (leak) {
    await rm(outdir, { recursive: true, force: true });
    process.stderr.write(
      `The build stopped: dist/cli.js would carry ${leak.file} from the private package ${leak.pkg}. Only the CLI, core, templates and npm packages go into the public bundle.\n`,
    );
    return 1;
  }
  await chmod(join(outdir, "cli.js"), 0o755);
  const notice = await notices(bundledPackages(result.metafile), pkg.version);
  if (notice.error) {
    process.stderr.write(`${notice.error}\n`);
    return 1;
  }
  await writeFile(join(outdir, NOTICES), notice.text, "utf8");

  const names = [];
  if (shipped) {
    names.push(...shipped);
  } else {
    for (const entry of await readdir(skillsSrc, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (await isFile(join(skillsSrc, entry.name, "SKILL.md"))) names.push(entry.name);
    }
  }
  for (const name of names) {
    const from = join(skillsSrc, name);
    const evals = join(from, "evals");
    await cp(from, join(outdir, "skills", name), {
      recursive: true,
      filter: (src) =>
        src !== evals && !src.startsWith(evals + sep) && basename(src) !== ".DS_Store",
    });
  }
  return 0;
}

process.exitCode = await main();
