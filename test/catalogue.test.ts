import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { loadCatalogue, sortVersions } from "../src/catalogue.ts";
import { sha256File, treeSha256 } from "../src/integrity.ts";
import { existingRegularFileInside, isSemver, resolveInside } from "../src/paths.ts";

const temporaryRoots: string[] = [];

function git(repo: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(): Promise<{ repo: string; catalogue: string; apk: string; manifest: string }> {
  const root = await mkdtemp(join(tmpdir(), "gf-catalogue-test-"));
  temporaryRoots.push(root);
  const repo = join(root, "repo");
  const catalogue = join(repo, ".gf", "catalogue", "v1");
  const game = join(repo, "games", "test-game");
  const web = join(catalogue, "blobs", "web", "a".repeat(64), "web");
  const apk = join(catalogue, "blobs", "apk", `${"b".repeat(64)}.apk`);
  const manifest = join(catalogue, "games", "test-game", "1.2.3", "manifest.json");
  await mkdir(join(game, "docs", "releases", "1.2.3"), { recursive: true });
  await mkdir(join(game, "publishing", "play"), { recursive: true });
  await mkdir(web, { recursive: true });
  await mkdir(join(catalogue, "blobs", "apk"), { recursive: true });
  await mkdir(join(catalogue, "games", "test-game", "1.2.3"), { recursive: true });
  await writeFile(join(game, "game.yaml"), "id: test-game\nstatus: testing\nplay_app_name: Test Game\n");
  await writeFile(join(game, "publishing", "play", "store.json"), JSON.stringify({ assets: { icon: "icon.png", phoneScreenshots: ["screenshot.png"] } }));
  await writeFile(join(game, "icon.png"), "png");
  await writeFile(join(game, "screenshot.png"), "png");
  await writeFile(join(game, "docs", "releases", "1.2.3", "release-state.json"), JSON.stringify({ game: "test-game", versionName: "1.2.3", versionCode: 7, state: "TESTING" }));
  await Promise.all([
    writeFile(join(web, "index.html"), '<base href="/">'),
    writeFile(join(web, "flutter_bootstrap.js"), "bootstrap"),
    writeFile(join(web, "main.dart.js"), "main"),
    writeFile(join(web, "version.json"), JSON.stringify({ app_name: "test_game", version: "1.2.3", build_number: "7" })),
    writeFile(apk, "apk"),
  ]);
  const webTree = await treeSha256(web);
  const apkSha = new Bun.CryptoHasher("sha256").update("apk").digest("hex");
  await writeFile(manifest, JSON.stringify({
    schemaVersion: 1,
    game: "test-game",
    version: "1.2.3",
    android: { versionCode: 7, packageName: "example.test" },
    gitCommit: "c".repeat(40),
    publishedAt: "2026-01-01T00:00:00Z",
    web: { archiveSha256: "a".repeat(64), treeSha256: webTree, contentPath: `blobs/web/${"a".repeat(64)}/web` },
    apk: { sha256: apkSha, size: 3, path: `blobs/apk/${"b".repeat(64)}.apk`, filename: "test-game-1.2.3.apk" },
  }));
  return { repo, catalogue, apk, manifest };
}

async function addFilesystemWeb(repo: string): Promise<void> {
  const sourceSha = "d".repeat(64);
  const source = join(repo, ".web-source");
  const web = join(source, "web");
  const artifactDirectory = join(repo, ".gf", "artifacts", "test-game", sourceSha, "web");
  const archive = join(artifactDirectory, "web-release.tar.gz");
  await mkdir(web, { recursive: true });
  await mkdir(artifactDirectory, { recursive: true });
  await Promise.all([
    writeFile(join(web, "index.html"), '<base href="/">'),
    writeFile(join(web, "flutter_bootstrap.js"), "bootstrap"),
    writeFile(join(web, "main.dart.js"), "main"),
    writeFile(join(web, "version.json"), JSON.stringify({ app_name: "test_game", version: "1.2.3", build_number: "7" })),
  ]);
  const result = Bun.spawnSync(["tar", "-czf", archive, "-C", source, "web"], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  const sha = await sha256File(archive);
  await writeFile(`${archive}.sha256`, `${sha}  .gf/artifacts/test-game/${sourceSha}/web/web-release.tar.gz\n`);
}

async function addFilesystemApk(repo: string): Promise<void> {
  const sourceSha = "d".repeat(64);
  const artifactDirectory = join(repo, ".gf", "artifacts", "test-game", sourceSha, "android");
  const apk = join(artifactDirectory, "app-debug.apk");
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(apk, "debug apk");
  const sha = await sha256File(apk);
  await writeFile(`${apk}.sha256`, `${sha}  .gf/artifacts/test-game/${sourceSha}/android/app-debug.apk\n`);
  await writeFile(`${apk}.receipt.json`, JSON.stringify({
    schemaVersion: 1,
    kind: "games-factory-debug-apk-host-qualification",
    producer: "gf-device-host",
    game: "test-game",
    sourceSha256: sourceSha,
    artifactPath: `test-game/${sourceSha}/android/app-debug.apk`,
    artifactSha256: sha,
    package: "example.test",
    versionName: "1.2.3",
    versionCode: 7,
    qualifiedAt: "2026-01-03T12:30:00.000Z",
  }));
}

describe("catalogue integrity", () => {
  test("exposes a complete and verified version", async () => {
    const value = await fixture();
    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"));
    expect(catalogue.games).toHaveLength(1);
    expect(catalogue.games[0]?.versions[0]?.availability).toBe("available");
    expect(catalogue.games[0]?.versions[0]?.builtAt).toBeString();
    expect(catalogue.games[0]?.icon).toMatchObject({ root: "repository", path: "games/test-game/icon.png" });
    expect(catalogue.games[0]?.screenshot).toMatchObject({ root: "repository", path: "games/test-game/screenshot.png" });
  });

  test("quarantines a changed APK", async () => {
    const value = await fixture();
    await writeFile(value.apk, "corrupt");
    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"));
    expect(catalogue.games[0]?.versions[0]).toMatchObject({
      availability: "quarantined",
      problem: "APK checksum mismatch",
    });
  });

  test("keeps an unpublished release visible", async () => {
    const value = await fixture();
    await rm(value.manifest);
    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"));
    expect(catalogue.games[0]?.versions[0]?.availability).toBe("unpublished");
  });

  test("makes a version playable from a verified filesystem web archive alone", async () => {
    const value = await fixture();
    await rm(value.manifest);
    await addFilesystemWeb(value.repo);
    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"));
    expect(catalogue.games[0]?.versions[0]).toMatchObject({
      version: "1.2.3",
      versionCode: 7,
      availability: "available",
      builtAt: expect.any(String),
      filesystemWeb: { sourceSha256: "d".repeat(64) },
    });
  });

  test("keeps worktree builds distinct from the matching release version", async () => {
    const value = await fixture();
    await rm(value.manifest);
    git(value.repo, "init", "-q");
    git(value.repo, "config", "user.name", "Catalogue Test");
    git(value.repo, "config", "user.email", "catalogue@example.test");
    git(value.repo, "add", ".");
    git(value.repo, "commit", "-qm", "test fixture");
    const newer = join(dirname(value.repo), "a-newer-worktree");
    const older = join(dirname(value.repo), "z-older-worktree");
    for (const [root, branch] of [
      [newer, "feature/newer"],
      [older, "feature/older"],
    ]) {
      git(value.repo, "worktree", "add", "-q", "-b", branch!, root!);
      await mkdir(join(root!, ".gf"), { recursive: true });
      await writeFile(join(root!, ".gf", "worktree-game"), "test-game\n");
      await addFilesystemWeb(root!);
      await addFilesystemApk(root!);
    }
    await writeFile(join(newer, "games", "test-game", "revision.txt"), "newer revision\n");
    git(newer, "add", "games");
    git(newer, "commit", "-qm", "newer game revision");
    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"), dirname(value.repo));
    const versions = catalogue.games[0]?.versions ?? [];
    const worktreeVersions = versions.filter((version) => version.lifecycle === "WORKTREE_BUILD");
    expect(versions.find((version) => version.id === "1.2.3")).toMatchObject({ availability: "unpublished" });
    expect(worktreeVersions).toHaveLength(2);
    expect(new Set(worktreeVersions.map((version) => version.filesystemWeb?.repositoryRoot))).toEqual(new Set([newer, older]));
    expect(worktreeVersions.every((version) => version.version === "1.2.3")).toBe(true);
    expect(new Set(worktreeVersions.map((version) => version.id)).size).toBe(2);
  });

  test("discovers verified web and APK artifacts from a bound game worktree", async () => {
    const value = await fixture();
    await rm(value.manifest);
    const worktree = join(dirname(value.repo), "feature-worktree");
    git(value.repo, "init", "-q");
    git(value.repo, "config", "user.name", "Catalogue Test");
    git(value.repo, "config", "user.email", "catalogue@example.test");
    git(value.repo, "add", ".");
    git(value.repo, "commit", "-qm", "test fixture");
    git(value.repo, "worktree", "add", "-q", "-b", "feature/test-game", worktree);
    await mkdir(join(worktree, ".gf"), { recursive: true });
    await writeFile(join(worktree, ".gf", "worktree-game"), "test-game\n");
    await addFilesystemWeb(worktree);
    await addFilesystemApk(worktree);
    const worktreeId = git(value.repo, "worktree", "list", "--porcelain")
      .split("\n\n")
      .find((record) => record.includes(`worktree ${worktree}`))
      ?.match(/branch refs\/heads\/(.+)/)?.[1];
    expect(worktreeId).toBe("feature/test-game");
    const gitPointer = await Bun.file(join(worktree, ".git")).text();
    const metadataId = gitPointer.trim().split("/").pop();
    await writeFile(join(worktree, ".git"), `gitdir: /host/repo/.git/worktrees/${metadataId}\n`);

    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"), dirname(value.repo));
    const revision = git(value.repo, "rev-parse", "feature/test-game").slice(0, 8);
    expect(catalogue.games[0]?.versions.find((version) => version.lifecycle === "WORKTREE_BUILD")).toMatchObject({
      id: `1.2.3-worktree.feature-test-game.${revision}`,
      version: "1.2.3",
      versionCode: 7,
      lifecycle: "WORKTREE_BUILD",
      availability: "available",
      gitCommit: git(value.repo, "rev-parse", "feature/test-game"),
      filesystemWeb: {
        repositoryRoot: worktree,
        origin: { kind: "worktree", label: "Worktree · feature/test-game", branch: "feature/test-game", registeredPath: worktree, reachable: true },
      },
      filesystemApk: {
        repositoryRoot: worktree,
        packageName: "example.test",
        origin: { kind: "worktree", label: "Worktree · feature/test-game", branch: "feature/test-game", registeredPath: worktree, reachable: true },
      },
    });
  });

  test("discovers a worktree-only game through Git registration", async () => {
    const value = await fixture();
    const worktree = join(dirname(value.repo), "deprecated-game-worktree");
    git(value.repo, "init", "-q");
    git(value.repo, "config", "user.name", "Catalogue Test");
    git(value.repo, "config", "user.email", "catalogue@example.test");
    git(value.repo, "add", ".");
    git(value.repo, "commit", "-qm", "test fixture");
    git(value.repo, "worktree", "add", "-q", "-b", "feature/deprecated-game", worktree);
    await mkdir(join(worktree, ".gf"), { recursive: true });
    await writeFile(join(worktree, ".gf", "worktree-game"), "test-game\n");
    await addFilesystemWeb(worktree);
    await rm(join(value.repo, "games", "test-game"), { recursive: true });

    const catalogue = await loadCatalogue(
      value.repo,
      value.catalogue,
      join(value.repo, ".runtime"),
      dirname(value.repo),
    );

    expect(catalogue.games).toHaveLength(1);
    expect(catalogue.games[0]).toMatchObject({ slug: "test-game", name: "Test Game" });
    expect(catalogue.games[0]?.versions).toHaveLength(1);
  });

  test("keeps a registered build visible when its worktree is unreachable", async () => {
    const value = await fixture();
    await rm(value.manifest);
    git(value.repo, "init", "-q");
    git(value.repo, "config", "user.name", "Catalogue Test");
    git(value.repo, "config", "user.email", "catalogue@example.test");
    git(value.repo, "add", ".");
    git(value.repo, "commit", "-qm", "test fixture");
    const worktree = join(dirname(value.repo), "offline-worktree");
    git(value.repo, "worktree", "add", "-q", "-b", "feature/offline", worktree);
    const commit = git(worktree, "rev-parse", "HEAD");
    const key = new Bun.CryptoHasher("sha256").update(worktree).digest("hex");
    const registry = join(value.repo, ".git", "games-factory", "catalogue-worktrees");
    await mkdir(registry, { recursive: true });
    await writeFile(join(registry, `${key}.json`), JSON.stringify({
      schemaVersion: 1,
      registeredPath: worktree,
      game: "test-game",
      name: "Test Game",
      status: "testing",
      branch: "feature/offline",
      gitCommit: commit,
      releases: [{ version: "1.4.0", versionCode: 9, gitCommit: commit, builtAt: "2026-01-04T00:00:00Z", platforms: ["web", "apk"] }],
    }));
    await rm(worktree, { recursive: true, force: true });

    const catalogue = await loadCatalogue(value.repo, value.catalogue, join(value.repo, ".runtime"));
    expect(catalogue.games[0]?.versions[0]).toMatchObject({
      version: "1.4.0",
      availability: "unreachable",
      knownPlatforms: ["web", "apk"],
      source: { kind: "worktree", branch: "feature/offline", registeredPath: worktree, reachable: false },
    });
  });
});

test("catalogue paths cannot escape their root", () => {
  expect(() => resolveInside("/catalogue", "../secret")).toThrow();
  expect(resolveInside("/catalogue", "games/test")).toBe("/catalogue/games/test");
});

test("catalogue version validation accepts worktree pre-releases", () => {
  expect(isSemver("1.2.3-worktree.feature-test-game.abcdef12")).toBe(true);
  expect(isSemver("1.2-worktree.feature")).toBe(false);
});

test("latest release uses semantic version before build time", () => {
  const source = { kind: "repository" as const, label: "Repository", reachable: true };
  const versions = sortVersions([
    { id: "1.3.0-old", version: "1.3.0", versionCode: 3, lifecycle: "TEST", source, builtAt: "2026-01-01T00:00:00Z", availability: "available" },
    { id: "1.2.0-new", version: "1.2.0", versionCode: 2, lifecycle: "TEST", source, builtAt: "2026-02-01T00:00:00Z", availability: "available" },
    { id: "1.3.0-new", version: "1.3.0", versionCode: 4, lifecycle: "TEST", source, builtAt: "2026-01-02T00:00:00Z", availability: "available" },
  ]);
  expect(versions.map((version) => version.id)).toEqual(["1.3.0-new", "1.3.0-old", "1.2.0-new"]);
});

test("catalogue symlinks cannot escape their root", async () => {
  const root = await mkdtemp(join(tmpdir(), "gf-catalogue-path-test-"));
  temporaryRoots.push(root);
  const outside = join(root, "..", `${root.split("/").pop()}-outside`);
  temporaryRoots.push(outside);
  await mkdir(outside);
  await writeFile(join(outside, "secret"), "secret");
  await symlink(outside, join(root, "linked"));
  await expect(existingRegularFileInside(root, "linked/secret")).rejects.toThrow();
});
