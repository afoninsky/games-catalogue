import { afterEach, describe, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadGamesFactoryRelease } from "../src/games-factory-release.ts";
import { createReleaseFixture } from "./release-fixture.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe("Games Factory release reader", () => {
  test("prepares web, qualified APK, and exact signed Play candidate from one directory", async () => {
    const fixture = await createReleaseFixture();
    roots.push(fixture.root);
    const release = await loadGamesFactoryRelease(fixture.release);

    expect(release.game).toBe("test-game");
    expect(release.sourceSha256).toBe(fixture.sourceSha256);
    expect(release.version).toBe("1.2.3");
    expect(release.versionCode).toBe(7);
    expect(release.builtAt).toBe("2030-01-02T03:04:05.000Z");
    expect(release.declaration.game).toEqual({ name: "Test Game", status: "prototype", packageName: "example.test.game" });
    expect(release.web?.sha256).toHaveLength(64);
    expect(release.apk?.receipt.artifactSha256).toBe(release.apk?.sha256);
    expect(release.aab?.receipt.buildReceipt.artifactSha256).toBe(release.aab?.sha256);
    expect(release.aab?.receipt.qualification.state).toBe("CANDIDATE_QUALIFIED");
  });

  test("rejects a receipt bound to another source before publishing", async () => {
    const fixture = await createReleaseFixture();
    roots.push(fixture.root);
    const receipt = join(fixture.release, "android", "app-debug.apk.receipt.json");
    const value = await Bun.file(receipt).json();
    await writeFile(receipt, JSON.stringify({ ...value, sourceSha256: "b".repeat(64) }));

    await expect(loadGamesFactoryRelease(fixture.release)).rejects.toThrow("does not match the release directory identity");
  });

  test("rejects an AAB whose release state does not authorize closed testing", async () => {
    const fixture = await createReleaseFixture();
    roots.push(fixture.root);
    const state = join(fixture.root, "games", "test-game", "docs", "releases", "1.2.3", "release-state.json");
    const value = await Bun.file(state).json();
    await writeFile(state, JSON.stringify({ ...value, state: "MVP_FROZEN" }));

    await expect(loadGamesFactoryRelease(fixture.release)).rejects.toThrow("does not authorize this exact AAB");
  });
});
