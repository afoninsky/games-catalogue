import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCatalogueClient } from "../src/catalogue-http-client.ts";
import { createCatalogueStore } from "../src/catalogue-store.ts";
import { loadGamesFactoryRelease } from "../src/games-factory-release.ts";
import { createApp } from "../src/server.ts";
import { createReleaseFixture } from "./release-fixture.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe("Google Play publication", () => {
  test("enables only an exact qualified AAB and persists n8n publication readback", async () => {
    const fixture = await createReleaseFixture();
    const data = await mkdtemp(join(tmpdir(), "catalogue-play-test-"));
    roots.push(fixture.root, data);
    const store = await createCatalogueStore(data);
    const dispatched: string[] = [];
    const app = await createApp({
      dataRoot: data,
      store,
      writeToken: "write-token",
      automationToken: "automation-token",
      playPublisher: { async dispatch(id) { dispatched.push(id); } },
    });
    const client = createCatalogueClient({
      baseUrl: "http://localhost",
      token: "write-token",
      fetch: ((input: string | URL | Request, init?: RequestInit) => app(new Request(input, init))) as typeof fetch,
    });
    await client.publish(await loadGamesFactoryRelease(fixture.release));

    expect((await client.show("test-game", fixture.sourceSha256)).playPublicationAction)
      .toEqual({ enabled: true, label: "Publish to Google Play", reason: null });

    const readyPage = await (await app(new Request(`http://localhost/games/test-game/builds/${fixture.sourceSha256}`))).text();
    expect(readyPage).toContain("data-publish-play");
    expect(readyPage).toContain("Google Play AAB");

    const requested = await app(new Request(
      `http://localhost/api/v1/games/test-game/builds/${fixture.sourceSha256}/play-publications`,
      { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: "{}" },
    ));
    expect(requested.status).toBe(202);
    const publication = await requested.json() as { id: string; status: string };
    expect(publication.status).toBe("queued");
    expect(dispatched).toEqual([publication.id]);

    const automationHeaders = { authorization: "Bearer automation-token", "content-type": "application/json" };
    const claimed = await app(new Request(`http://localhost/api/v1/internal/play-publications/${publication.id}/claim`, {
      method: "POST",
      headers: automationHeaders,
    }));
    expect(await claimed.json()).toMatchObject({
      action: "publish",
      publication: { packageName: "example.test.game", versionCode: 7, track: "alpha", releaseStatus: "completed" },
      artifact: { sha256: expect.any(String) },
    });
    const content = await app(new Request(`http://localhost/api/v1/internal/play-publications/${publication.id}/content`, {
      headers: automationHeaders,
    }));
    expect(content.status).toBe(200);
    expect(content.headers.get("x-checksum-sha256")).toBe((await client.show("test-game", fixture.sourceSha256)).playArtifact?.sha256 ?? null);

    const succeeded = await app(new Request(`http://localhost/api/v1/internal/play-publications/${publication.id}/succeeded`, {
      method: "POST",
      headers: automationHeaders,
      body: JSON.stringify({ observedVersionCodes: ["7"] }),
    }));
    expect(await succeeded.json()).toMatchObject({ status: "succeeded", observedVersionCodes: ["7"] });
    expect((await client.show("test-game", fixture.sourceSha256)).playPublicationAction)
      .toMatchObject({ enabled: false, label: "Published to Google Play" });
    const publishedPage = await (await app(new Request(`http://localhost/games/test-game/builds/${fixture.sourceSha256}`))).text();
    expect(publishedPage).not.toContain("data-publish-play");
    expect(publishedPage).toContain("Published to Google Play");
  });

  test("rejects cross-origin publication requests", async () => {
    const data = await mkdtemp(join(tmpdir(), "catalogue-play-origin-test-"));
    roots.push(data);
    const app = await createApp({
      dataRoot: data,
      writeToken: "write-token",
      playPublisher: { async dispatch() {} },
    });
    const response = await app(new Request(`http://localhost/api/v1/games/test-game/builds/${"a".repeat(64)}/play-publications`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://attacker.example" },
      body: "{}",
    }));
    expect(response.status).toBe(403);
  });

  test("rejects publication requests without browser same-origin evidence", async () => {
    const data = await mkdtemp(join(tmpdir(), "catalogue-play-origin-test-"));
    roots.push(data);
    const app = await createApp({
      dataRoot: data,
      writeToken: "write-token",
      playPublisher: { async dispatch() {} },
    });
    const response = await app(new Request(`http://localhost/api/v1/games/test-game/builds/${"a".repeat(64)}/play-publications`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }));
    expect(response.status).toBe(403);
  });

  test("accepts the public same origin reported by a trusted reverse proxy", async () => {
    const data = await mkdtemp(join(tmpdir(), "catalogue-play-proxy-origin-test-"));
    roots.push(data);
    const app = await createApp({ dataRoot: data, writeToken: "write-token" });
    const response = await app(new Request(`http://catalogue.internal/api/v1/games/test-game/builds/${"a".repeat(64)}/play-publications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "catalogue.internal",
        origin: "https://games.example.test",
        "x-forwarded-host": "games.example.test",
        "x-forwarded-proto": "https",
      },
      body: "{}",
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Google Play publishing is not configured" });
  });
});
