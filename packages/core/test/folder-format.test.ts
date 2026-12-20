import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FOLDER,
  FOLDER_FORMAT,
  FolderFormatTooNew,
  FORMAT_FILE,
  loadFolder,
  saveFolder,
  writeFolderFile,
  type CompanyFolder,
} from "../src/index.ts";

const fixture = new URL("./fixtures/lumen/", import.meta.url).pathname;
const dirs: string[] = [];
async function copy(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "upstairs-format-"));
  dirs.push(root);
  await cp(fixture, root, { recursive: true });
  return root;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("folder format", () => {
  it("is 1 in a file named .upstairs-format", () => {
    expect(FOLDER_FORMAT).toBe(1);
    expect(FORMAT_FILE).toBe(".upstairs-format");
  });
  it("loads a folder without the file", async () => {
    const root = await copy();
    await rm(join(root, FOLDER, FORMAT_FILE), { force: true });
    expect((await loadFolder(root)).issues).toEqual([]);
  });
  it("loads format 1", async () => {
    const root = await copy();
    await writeFile(join(root, FOLDER, FORMAT_FILE), "1\n");
    expect((await loadFolder(root)).issues).toEqual([]);
  });
  it("refuses format 2", async () => {
    const root = await copy();
    await writeFile(join(root, FOLDER, FORMAT_FILE), "2");
    const error = await loadFolder(root).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FolderFormatTooNew);
    expect((error as FolderFormatTooNew).format).toBe(2);
  });
  it("reports an unreadable marker as an issue", async () => {
    const root = await copy();
    await writeFile(join(root, FOLDER, FORMAT_FILE), "x");
    const { issues } = await loadFolder(root);
    expect(issues.map((i) => i.path)).toContain(`${FOLDER}/${FORMAT_FILE}`);
  });
  it("saveFolder writes 1", async () => {
    const root = await copy();
    const { folder } = await loadFolder(root);
    const second = await mkdtemp(join(tmpdir(), "upstairs-format-"));
    dirs.push(second);
    await saveFolder(second, folder as CompanyFolder);
    expect(await readFile(join(second, FOLDER, FORMAT_FILE), "utf8")).toBe("1\n");
  });

  it("saveFolder and writeFolderFile refuse a folder of format 2 and change nothing", async () => {
    const root = await copy();
    const { folder } = await loadFolder(root);
    await writeFile(join(root, FOLDER, FORMAT_FILE), "2\n");
    const before = await readFile(join(root, FOLDER, "plan.md"), "utf8");
    await expect(saveFolder(root, folder as CompanyFolder)).rejects.toBeInstanceOf(
      FolderFormatTooNew,
    );
    await expect(writeFolderFile(root, "plan.md", "x")).rejects.toBeInstanceOf(FolderFormatTooNew);
    expect(await readFile(join(root, FOLDER, FORMAT_FILE), "utf8")).toBe("2\n");
    expect(await readFile(join(root, FOLDER, "plan.md"), "utf8")).toBe(before);
  });
});
