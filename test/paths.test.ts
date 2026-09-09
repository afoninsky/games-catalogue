import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existingRegularFileInside, resolveInside } from "../src/paths.ts";

test("catalogue paths cannot escape their root", () => {
  expect(() => resolveInside("/catalogue", "../secret")).toThrow();
  expect(resolveInside("/catalogue", "games/test")).toBe("/catalogue/games/test");
});

test("catalogue symlinks cannot escape their root", async () => {
  const root = await mkdtemp(join(tmpdir(), "catalogue-path-test-"));
  const outside = `${root}-outside`;
  try {
    await mkdir(outside);
    await writeFile(join(outside, "secret"), "secret");
    await symlink(outside, join(root, "linked"));
    await expect(existingRegularFileInside(root, "linked/secret")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
