import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCatalogueIndex } from "../src/catalogue-index.ts";
import { sha256File } from "../src/integrity.ts";

const temporaryRoots: string[] = [];

function git(repo: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function addWebBuild(repo: string, sourceSha: string): Promise<void> {
  const source = join(repo, ".web-source");
  const web = join(source, "web");
  const artifacts = join(repo, ".gf", "artifacts", "test-game", sourceSha, "web");
  const archive = join(artifacts, "web-release.tar.gz");
  await mkdir(web, { recursive: true });
  await mkdir(artifacts, { recursive: true });
  await Promise.all([
    writeFile(join(web, "index.html"), '<base href="/">'),
    writeFile(join(web, "flutter_bootstrap.js"), "bootstrap"),
    writeFile(join(web, "main.dart.js"), "main"),
    writeFile(join(web, "version.json"), JSON.stringify({ app_name: "test_game", version: "1.2.0", build_number: "7" })),
  ]);
  const result = Bun.spawnSync(["tar", "-czf", archive, "-C", source, "web"], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  const sha = await sha256File(archive);
  const relative = `.gf/artifacts/test-game/${sourceSha}/web/web-release.tar.gz`;
  await writeFile(`${archive}.sha256`, `${sha}  ${relative}\n`);
  await writeFile(join(repo, ".gf", "artifacts", "test-game", "latest-web"), `${relative}\n`);
}

test("reconciles changed catalogue inputs and skips unchanged scans", async () => {
  const repo = await mkdtemp(join(tmpdir(), "gf-catalogue-index-"));
  temporaryRoots.push(repo);
  const game = join(repo, "games", "test-game");
  const catalogueRoot = join(repo, ".gf", "catalogue", "v1");
  const runtimeRoot = join(repo, ".runtime");
  await mkdir(game, { recursive: true });
  await mkdir(catalogueRoot, { recursive: true });
  await mkdir(runtimeRoot, { recursive: true });
  await writeFile(join(game, "game.yaml"), "id: test-game\nstatus: testing\nplay_app_name: Test Game\n");
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "Catalogue Test");
  git(repo, "config", "user.email", "catalogue@example.test");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "initial game");

  const index = await createCatalogueIndex({ repoRoot: repo, catalogueRoot, runtimeRoot, refreshIntervalMs: 0 });
  expect(index.current().games[0]?.versions).toEqual([]);

  const release = join(game, "docs", "releases", "1.2.0");
  await mkdir(release, { recursive: true });
  await writeFile(join(release, "release-state.json"), JSON.stringify({
    game: "test-game",
    versionName: "1.2.0",
    versionCode: 7,
    state: "TESTING",
  }));

  expect(await index.reconcile()).toBe(true);
  expect(index.current().games[0]?.versions[0]).toMatchObject({ id: "1.2.0", version: "1.2.0" });
  expect(await index.reconcile()).toBe(false);
  expect(index.status().lastError).toBeUndefined();
  index.dispose();
});

test("an incomplete preferred build does not replace the previous good release", async () => {
  const repo = await mkdtemp(join(tmpdir(), "gf-catalogue-index-partial-"));
  temporaryRoots.push(repo);
  const game = join(repo, "games", "test-game");
  const catalogueRoot = join(repo, ".gf", "catalogue", "v1");
  const runtimeRoot = join(repo, ".runtime");
  await mkdir(game, { recursive: true });
  await mkdir(catalogueRoot, { recursive: true });
  await mkdir(runtimeRoot, { recursive: true });
  await writeFile(join(game, "game.yaml"), "id: test-game\nstatus: testing\nplay_app_name: Test Game\n");
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "Catalogue Test");
  git(repo, "config", "user.email", "catalogue@example.test");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "initial game");
  await addWebBuild(repo, "d".repeat(64));

  const index = await createCatalogueIndex({ repoRoot: repo, catalogueRoot, runtimeRoot, refreshIntervalMs: 0 });
  expect(index.current().games[0]?.versions[0]?.availability).toBe("available");

  const incompleteSource = "e".repeat(64);
  await mkdir(join(repo, ".gf", "artifacts", "test-game", incompleteSource, "web"), { recursive: true });
  await writeFile(join(repo, ".gf", "artifacts", "test-game", "latest-web"),
    `.gf/artifacts/test-game/${incompleteSource}/web/web-release.tar.gz\n`);

  expect(await index.reconcile()).toBe(true);
  expect(index.current().games[0]?.versions[0]).toMatchObject({ version: "1.2.0", availability: "available" });
  index.dispose();
});
