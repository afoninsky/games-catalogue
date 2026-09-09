import { afterEach, describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCatalogueStore } from "../src/catalogue-store.ts";
import { sha256File } from "../src/integrity.ts";

const roots: string[] = [];
const source = "a".repeat(64);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(): Promise<{ root: string; data: string }> {
  const root = await mkdtemp(join(tmpdir(), "catalogue-store-test-"));
  roots.push(root);
  return { root, data: join(root, "data") };
}

function declaration() {
  return {
    schemaVersion: 1,
    version: "1.2.3",
    versionCode: 7,
    builtAt: "2026-09-09T12:00:00Z",
    gitCommit: "b".repeat(40),
    sourceLabel: "feature/catalogue",
    game: {
      name: "Test Game",
      status: "testing",
      packageName: "example.test.game",
      issueUrl: "https://github.com/example/game/issues/new",
    },
    changes: [{ hash: "c".repeat(40), subject: "Add a game", author: "Tester", date: "2026-09-09T11:00:00Z" }],
  };
}

async function webArchive(root: string, name = "web-release.tar.gz"): Promise<{ path: string; sha256: string; size: number }> {
  const stage = join(root, `web-source-${crypto.randomUUID()}`);
  const web = join(stage, "web");
  await mkdir(web, { recursive: true });
  await writeFile(join(web, "index.html"), '<!doctype html><base href="/">');
  await writeFile(join(web, "flutter_bootstrap.js"), "_flutter.buildConfig = {};");
  await writeFile(join(web, "main.dart.js"), "console.log('game')");
  await writeFile(join(web, "version.json"), JSON.stringify({ app_name: "Test Game", version: "1.2.3", build_number: "7" }));
  const path = join(root, `${crypto.randomUUID()}-${name}`);
  const result = Bun.spawnSync(["tar", "-czf", path, "-C", stage, "web"], { stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return { path, sha256: await sha256File(path), size: Bun.file(path).size };
}

async function publishCompleteBuild(data: string, root: string) {
  const store = await createCatalogueStore(data);
  await store.declareBuild("test-game", source, declaration());
  const web = await webArchive(root);
  await store.publishWeb("test-game", source, web);
  const apkPath = join(root, "app-debug.apk");
  await writeFile(apkPath, "qualified apk bytes");
  const apkSha = await sha256File(apkPath);
  await store.publishApkReceipt("test-game", source, {
    schemaVersion: 1,
    kind: "games-factory-debug-apk-host-qualification",
    game: "test-game",
    sourceSha256: source,
    artifactPath: `test-game/${source}/android/app-debug.apk`,
    artifactSha256: apkSha,
    package: "example.test.game",
    versionName: "1.2.3",
    versionCode: 7,
    qualifiedAt: "2026-09-09T12:01:00Z",
  });
  await store.publishApk("test-game", source, { path: apkPath, sha256: apkSha, size: Bun.file(apkPath).size });
  return store;
}

describe("filesystem catalogue store", () => {
  test("persists Games Factory web and qualified APK artifacts across store instances", async () => {
    const value = await fixture();
    await publishCompleteBuild(value.data, value.root);
    const restarted = await createCatalogueStore(value.data);
    const catalogue = await restarted.catalogue();
    expect(catalogue.games).toHaveLength(1);
    expect(catalogue.games[0]?.versions[0]).toMatchObject({
      id: source,
      version: "1.2.3",
      versionCode: 7,
      sourceLabel: "feature/catalogue",
      web: { sha256: expect.any(String) },
      apk: { filename: "test-game-1.2.3-debug.apk", packageName: "example.test.game" },
    });
  });

  test("rejects rebinding one source snapshot to another version", async () => {
    const value = await fixture();
    const store = await createCatalogueStore(value.data);
    await store.declareBuild("test-game", source, declaration());
    await expect(store.declareBuild("test-game", source, { ...declaration(), version: "1.2.4" }))
      .rejects.toThrow("already bound");
  });

  test("requires an APK receipt that is bound to the declared build", async () => {
    const value = await fixture();
    const store = await createCatalogueStore(value.data);
    await store.declareBuild("test-game", source, declaration());
    await expect(store.publishApkReceipt("test-game", source, {
      schemaVersion: 1,
      kind: "games-factory-debug-apk-host-qualification",
      game: "another-game",
    })).rejects.toThrow("does not match");
  });

  test("removes a build and its unreferenced content", async () => {
    const value = await fixture();
    const store = await publishCompleteBuild(value.data, value.root);
    const before = (await store.catalogue()).games[0]?.versions[0];
    expect(before?.web).toBeDefined();
    expect(before?.apk).toBeDefined();
    expect(await store.removeBuild("test-game", source)).toBe(true);
    expect((await store.catalogue()).games[0]?.versions).toEqual([]);
    expect(await Bun.file(join(value.data, before!.web!.archivePath)).exists()).toBe(false);
    expect(await Bun.file(join(value.data, before!.apk!.path)).exists()).toBe(false);
  });

  test("keeps a content-addressed blob while another build references it", async () => {
    const value = await fixture();
    const store = await createCatalogueStore(value.data);
    await store.declareBuild("test-game", source, declaration());
    const firstUpload = await webArchive(value.root);
    const artifact = await store.publishWeb("test-game", source, firstUpload);
    const secondSource = "f".repeat(64);
    await store.declareBuild("test-game", secondSource, declaration());
    const retryPath = join(value.root, "shared-web-release.tar.gz");
    await copyFile(join(value.data, artifact.archivePath), retryPath);
    await store.publishWeb("test-game", secondSource, {
      path: retryPath,
      sha256: artifact.sha256,
      size: artifact.size,
    });

    await store.removeBuild("test-game", source);
    expect(await Bun.file(join(value.data, artifact.archivePath)).exists()).toBe(true);
    expect((await store.catalogue()).games[0]?.versions.map((version) => version.id)).toEqual([secondSource]);
  });

  test("treats a same-version release as an authoritative upsert without inheriting platforms", async () => {
    const value = await fixture();
    const store = await publishCompleteBuild(value.data, value.root);
    const superseded = (await store.catalogue()).games[0]!.versions[0]!;
    const replacementSource = "e".repeat(64);
    await store.declareBuild("test-game", replacementSource, {
      ...declaration(),
      builtAt: "2026-09-10T12:00:00Z",
    });
    expect((await store.catalogue()).games[0]?.versions.map((release) => release.id)).toEqual([source]);

    const apkPath = join(value.root, "replacement.apk");
    await writeFile(apkPath, "replacement apk bytes");
    const apkSha = await sha256File(apkPath);
    await store.publishApkReceipt("test-game", replacementSource, {
      schemaVersion: 1,
      kind: "games-factory-debug-apk-host-qualification",
      game: "test-game",
      sourceSha256: replacementSource,
      artifactPath: `test-game/${replacementSource}/android/app-debug.apk`,
      artifactSha256: apkSha,
      package: "example.test.game",
      versionName: "1.2.3",
      versionCode: 7,
      qualifiedAt: "2026-09-10T12:01:00Z",
    });
    await store.publishApk("test-game", replacementSource, {
      path: apkPath,
      sha256: apkSha,
      size: Bun.file(apkPath).size,
    });

    expect((await store.catalogue()).games[0]?.versions).toEqual([
      expect.objectContaining({ id: replacementSource, web: undefined, apk: expect.any(Object) }),
    ]);
    expect(await Bun.file(join(value.data, "games", "test-game", "builds", source, "release.json")).exists()).toBe(false);
    expect(await Bun.file(join(value.data, superseded.web!.archivePath)).exists()).toBe(false);
  });
});
