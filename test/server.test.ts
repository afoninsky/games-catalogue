import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCatalogueStore } from "../src/catalogue-store.ts";
import { sha256File } from "../src/integrity.ts";
import { createApp } from "../src/server.ts";

let root = "";
let fetchApp: (request: Request) => Promise<Response>;
const source = "d".repeat(64);
const token = "test-write-token";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "catalogue-server-test-"));
  const data = join(root, "data");
  const store = await createCatalogueStore(data);
  await store.declareBuild("test-game", source, {
    schemaVersion: 1,
    version: "1.2.3",
    versionCode: 7,
    builtAt: "2026-09-09T12:00:00Z",
    game: { name: "Test Game", status: "testing", packageName: "example.test.game" },
  });
  const webRoot = join(root, "web-source", "web");
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, "index.html"), '<!doctype html><base href="/"><script src="main.dart.js"></script>');
  await writeFile(join(webRoot, "main.dart.js"), "console.log('game')");
  await writeFile(join(webRoot, "flutter_bootstrap.js"), "_flutter.buildConfig = {};");
  await writeFile(join(webRoot, "version.json"), JSON.stringify({ app_name: "Test Game", version: "1.2.3", build_number: 7 }));
  const archive = join(root, "web-release.tar.gz");
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", join(root, "web-source"), "web"], { stderr: "pipe" });
  if (tar.exitCode !== 0) throw new Error(tar.stderr.toString());
  await store.publishWeb("test-game", source, { path: archive, sha256: await sha256File(archive), size: Bun.file(archive).size });
  fetchApp = await createApp({
    dataRoot: data,
    store,
    writeToken: token,
    automationToken: "test-automation-token",
    playPublisher: { async dispatch() {} },
  });
});

afterAll(async () => rm(root, { recursive: true, force: true }));

describe("HTTP catalogue", () => {
  test("renders a stored build with removal and disabled Google Play actions", async () => {
    const response = await fetchApp(new Request(`http://test/games/test-game/builds/${source}`));
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain("Test Game");
    expect(body).toContain("Remove artifact");
    expect(body).toContain("Publish to Google Play");
    expect(body).toContain("qualified signed Android App Bundle");
  });

  test("serves immutable web content from catalogue storage", async () => {
    const page = await fetchApp(new Request(`http://test/play/test-game/${source}/`));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`<base href="/play/test-game/${source}/">`);
    const script = await fetchApp(new Request(`http://test/play/test-game/${source}/main.dart.js`));
    expect(script.status).toBe(200);
    expect(script.headers.get("cache-control")).toContain("immutable");
    const head = await fetchApp(new Request(`http://test/play/test-game/${source}/main.dart.js`, { method: "HEAD" }));
    expect(Number(head.headers.get("content-length"))).toBeGreaterThan(0);
    expect(await head.text()).toBe("");
  });

  test("exposes JSON reads and protects mutations with the write token", async () => {
    const listing = await fetchApp(new Request("http://test/api/v1/games"));
    expect((await listing.json() as { games: unknown[] }).games).toHaveLength(1);
    const build = await fetchApp(new Request(`http://test/api/v1/games/test-game/builds/${source}`));
    expect(await build.json()).toMatchObject({
      playPublicationAction: { enabled: false, reason: "A qualified signed Android App Bundle is required" },
    });
    const denied = await fetchApp(new Request(`http://test/api/v1/games/test-game/builds/${source}`, { method: "DELETE" }));
    expect(denied.status).toBe(401);
  });

  test("declares and streams a Games Factory web artifact through HTTP", async () => {
    const uploadedSource = "e".repeat(64);
    const authorization = { authorization: `Bearer ${token}` };
    const declared = await fetchApp(new Request(`http://test/api/v1/games/test-game/builds/${uploadedSource}`, {
      method: "PUT",
      headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify({
        schemaVersion: 1,
        version: "2.0.0",
        versionCode: 8,
        builtAt: "2026-09-10T12:00:00Z",
        game: { name: "Test Game", status: "testing", packageName: "example.test.game" },
      }),
    }));
    expect(declared.status).toBe(201);

    const webRoot = join(root, "uploaded-web-source", "web");
    await mkdir(webRoot, { recursive: true });
    await writeFile(join(webRoot, "index.html"), '<!doctype html><base href="/">');
    await writeFile(join(webRoot, "main.dart.js"), "console.log('uploaded')");
    await writeFile(join(webRoot, "flutter_bootstrap.js"), "_flutter.buildConfig = {};");
    await writeFile(join(webRoot, "version.json"), JSON.stringify({ app_name: "Test Game", version: "2.0.0", build_number: 8 }));
    const archive = join(root, "uploaded-web-release.tar.gz");
    const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", join(root, "uploaded-web-source"), "web"], { stderr: "pipe" });
    if (tar.exitCode !== 0) throw new Error(tar.stderr.toString());
    const sha256 = await sha256File(archive);
    const uploaded = await fetchApp(new Request(`http://test/api/v1/games/test-game/builds/${uploadedSource}/web`, {
      method: "PUT",
      headers: { ...authorization, "x-checksum-sha256": sha256, "content-type": "application/gzip" },
      body: await Bun.file(archive).arrayBuffer(),
    }));
    expect(uploaded.status).toBe(201);
    expect((await fetchApp(new Request(`http://test/play/test-game/${uploadedSource}/`))).status).toBe(200);
  });

  test("removes a build through the authenticated HTTP interface", async () => {
    const response = await fetchApp(new Request(`http://test/api/v1/games/test-game/builds/${source}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    }));
    expect(response.status).toBe(204);
    expect((await fetchApp(new Request(`http://test/games/test-game/builds/${source}`))).status).toBe(404);
  });
});
