import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Catalogue } from "../src/model.ts";
import { createApp } from "../src/server.ts";

let root = "";
let fetchApp: (request: Request) => Promise<Response>;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "gf-server-test-"));
  const web = join(root, "web");
  await mkdir(web);
  await writeFile(join(web, "index.html"), '<!doctype html><base href="/"><script src="main.dart.js"></script>');
  await writeFile(join(web, "main.dart.js"), "console.log('game')");
  await writeFile(join(web, "flutter_bootstrap.js"), '_flutter.buildConfig = {"engineRevision":"x"};');
  await writeFile(join(root, "game.apk"), "apk");
  await writeFile(join(root, "icon.png"), "png");
  await writeFile(join(root, "screenshot.png"), "png");
  const catalogue: Catalogue = {
    games: [{
      slug: "test-game",
      name: "Test Game",
      status: "testing",
      icon: { root: "repository", path: "icon.png" },
      screenshot: { root: "repository", path: "screenshot.png" },
      versions: [{
        id: "1.2.3",
        version: "1.2.3",
        versionCode: 7,
        lifecycle: "TESTING",
        builtAt: "2026-01-01T12:30:00.000Z",
        source: { kind: "repository", label: "Repository · main", branch: "main", reachable: true },
        availability: "available",
        manifest: {
          schemaVersion: 1,
          game: "test-game",
          version: "1.2.3",
          android: { versionCode: 7, packageName: "example.test" },
          gitCommit: "c".repeat(40),
          publishedAt: "2026-01-01T00:00:00Z",
          web: { archiveSha256: "a".repeat(64), treeSha256: "d".repeat(64), contentPath: "web" },
          apk: { sha256: "b".repeat(64), size: 3, path: "game.apk", filename: "test-game-1.2.3.apk" },
        },
      }, {
        id: "1.2.4-worktree.feature-test-game.abcdef12",
        version: "1.2.4",
        versionCode: 8,
        lifecycle: "FILESYSTEM_BUILD",
        builtAt: "2026-01-02T12:30:00.000Z",
        source: { kind: "worktree", label: "Worktree · feature/test-game", branch: "feature/test-game", registeredPath: root, reachable: true },
        availability: "available",
        filesystemWeb: {
          modifiedAt: Date.parse("2026-01-02T12:30:00.000Z"),
          repositoryRoot: root,
          archivePath: ".gf/artifacts/test-game/source/web/web-release.tar.gz",
          archiveSha256: "e".repeat(64),
          contentPath: "web",
          sourceSha256: "f".repeat(64),
          origin: { kind: "worktree", label: "Worktree · feature/test-game", branch: "feature/test-game", registeredPath: root, reachable: true },
        },
        filesystemApk: {
          modifiedAt: Date.parse("2026-01-02T12:30:00.000Z"),
          repositoryRoot: root,
          path: "game.apk",
          sha256: "b".repeat(64),
          size: 3,
          filename: "test-game-1.2.4-debug.apk",
          sourceSha256: "f".repeat(64),
          packageName: "example.test",
          origin: { kind: "worktree", label: "Worktree · feature/test-game", branch: "feature/test-game", registeredPath: root, reachable: true },
        },
      }],
    }],
    issueUrl: "https://github.com/example/repo/issues/new",
  };
  fetchApp = await createApp({ repoRoot: root, catalogueRoot: root, runtimeRoot: root, catalogue });
});

afterAll(async () => rm(root, { recursive: true, force: true }));

describe("HTTP catalogue", () => {
  test("handles the browser favicon probe without a console-visible 404", async () => {
    const response = await fetchApp(new Request("http://test/favicon.ico"));
    expect(response.status).toBe(204);
  });

  test("renders the tester page and origin-derived issue action", async () => {
    const response = await fetchApp(new Request("http://test/games/test-game/versions/1.2.3"));
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain("Test Game");
    expect(body).toContain("https://github.com/example/repo/issues/new");
    expect(body).toContain("Download APK");
    expect(body).toContain('src="/games/test-game/icon"');
    expect(body).toContain('datetime="2026-01-01T00:00:00Z"');
    expect(body).toContain('href="/play/test-game/1.2.3/" target="_blank"');
    expect(body).toContain("Open in new window");
  });

  test("serves the repository-owned game icon", async () => {
    const response = await fetchApp(new Request("http://test/games/test-game/icon"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });

  test("serves a declared game screenshot without using it on the compact catalogue home", async () => {
    const page = await fetchApp(new Request("http://test/"));
    expect(await page.text()).not.toContain('src="/games/test-game/screenshot"');
    const response = await fetchApp(new Request("http://test/games/test-game/screenshot"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });

  test("rewrites the Flutter base path to the selected semantic version", async () => {
    const response = await fetchApp(new Request("http://test/play/test-game/1.2.3/"));
    expect(await response.text()).toContain('<base href="/play/test-game/1.2.3/">');
  });

  test("keeps Flutter engine resources local", async () => {
    const response = await fetchApp(new Request("http://test/play/test-game/1.2.3/flutter_bootstrap.js"));
    expect(await response.text()).toContain('_flutter.buildConfig = {"useLocalCanvasKit":true,');
  });

  test("allows only Flutter's font fallback host beyond the game origin", async () => {
    const response = await fetchApp(new Request("http://test/play/test-game/1.2.3/"));
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("connect-src 'self' https://fonts.gstatic.com");
    expect(policy).toContain("font-src 'self' https://fonts.gstatic.com data:");
    expect(policy).not.toContain("https://fonts.googleapis.com");
  });

  test("serves a filesystem-only web version without an APK manifest", async () => {
    const version = "1.2.4-worktree.feature-test-game.abcdef12";
    const page = await fetchApp(new Request(`http://test/games/test-game/versions/${version}`));
    const body = await page.text();
    expect(page.status).toBe(200);
    expect(body).toContain("Web + APK");
    expect(body).toContain("feature/test-game");
    expect(body).toContain("Web + APK");
    expect(body).toContain("Download APK");
    expect((await fetchApp(new Request(`http://test/play/test-game/${version}/`))).status).toBe(200);
    const script = await fetchApp(new Request(`http://test/play/test-game/${version}/main.dart.js`));
    expect(script.headers.get("cache-control")).toBe("no-store");
    const apk = await fetchApp(new Request(`http://test/downloads/test-game/${version}/apk`));
    expect(apk.status).toBe(200);
    expect(apk.headers.get("content-disposition")).toContain("test-game-1.2.4-debug.apk");
    expect(apk.headers.get("cache-control")).toBe("no-store");
  });

  test("rejects path traversal and mutations", async () => {
    expect((await fetchApp(new Request("http://test/play/test-game/1.2.3/%2e%2e/secret"))).status).toBe(404);
    expect((await fetchApp(new Request("http://test/", { method: "POST" }))).status).toBe(405);
  });
});
