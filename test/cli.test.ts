import { afterEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { runCli } from "../src/cli.ts";
import { createReleaseFixture } from "./release-fixture.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe("game-catalogue CLI", () => {
  test("provides command-specific agent instructions without configuration", async () => {
    const output: string[] = [];
    const status = await runCli(["help", "publish"], { env: {}, stdout: (value) => output.push(value) });
    expect(status).toBe(0);
    expect(output.join("\n")).toContain("finishes before the first server mutation");
    expect(output.join("\n")).toContain("Agent instructions:");
  });

  test("dry-runs a release without catalogue credentials", async () => {
    const fixture = await createReleaseFixture();
    roots.push(fixture.root);
    const output: string[] = [];
    const errors: string[] = [];
    const status = await runCli(["publish", fixture.release, "--dry-run", "--json"], {
      env: {},
      stdout: (value) => output.push(value),
      stderr: (value) => errors.push(value),
    });
    expect(status).toBe(0);
    expect(errors).toEqual([]);
    expect(JSON.parse(output[0]!).release).toMatchObject({ game: "test-game", version: "1.2.3", platforms: ["web", "apk"] });
  });

  test("requires explicit confirmation for non-interactive removal", async () => {
    const errors: string[] = [];
    const status = await runCli(["remove", "test-game", "a".repeat(64)], { env: {}, stdinIsTty: false, stderr: (value) => errors.push(value) });
    expect(status).toBe(2);
    expect(errors[0]).toContain("requires --yes");
  });
});
