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

describe("catalogue HTTP client", () => {
  test("publishes a prepared release and protects its finalized Play candidate", async () => {
    const fixture = await createReleaseFixture();
    const data = await mkdtemp(join(tmpdir(), "catalogue-client-data-"));
    roots.push(fixture.root, data);
    const store = await createCatalogueStore(data);
    const app = await createApp({ dataRoot: data, store, writeToken: "test-token" });
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => app(new Request(input, init))) as typeof fetch;
    const client = createCatalogueClient({ baseUrl: "http://localhost", token: "test-token", fetch: fetchImpl });
    const release = await loadGamesFactoryRelease(fixture.release);

    const result = await client.publish(release);
    expect(result.platforms).toEqual(["web", "apk", "play"]);
    expect(result.url).toBe(`http://localhost/games/test-game/builds/${fixture.sourceSha256}`);
    expect((await client.show("test-game", fixture.sourceSha256)).apk?.sha256).toBe(release.apk?.sha256);
    expect((await client.show("test-game", fixture.sourceSha256)).playArtifact?.sha256).toBe(release.aab?.sha256);
    expect((await client.show("test-game", fixture.sourceSha256)).playPublicationAction)
      .toMatchObject({ enabled: false, reason: "Google Play publishing is not configured" });
    await expect(client.remove("test-game", fixture.sourceSha256)).rejects.toThrow("cannot be removed");
    await expect(client.publish({ ...release, sourceSha256: "b".repeat(64) })).rejects.toThrow("finalized as a Google Play candidate");
    expect((await store.catalogue()).games[0]?.versions).toHaveLength(1);
  });

  test("requires HTTPS away from localhost", () => {
    expect(() => createCatalogueClient({ baseUrl: "http://catalogue.example" })).toThrow("must use HTTPS");
  });

  test("reads the enabled action from an older server's rendered catalogue page", async () => {
    const source = "a".repeat(64);
    const fetchImpl = (async (input: string | URL | Request) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (path.startsWith("/api/")) {
        return Response.json({
          id: source,
          sourceSha256: source,
          version: "1.2.3",
          versionCode: 7,
          builtAt: "2026-09-10T12:00:00Z",
          playEligible: true,
        });
      }
      return new Response('<button data-publish-play>Publish to Google Play</button>');
    }) as typeof fetch;
    const client = createCatalogueClient({ baseUrl: "http://localhost", fetch: fetchImpl });
    expect((await client.show("test-game", source)).playPublicationAction)
      .toEqual({ enabled: true, label: "Publish to Google Play", reason: null });
  });
});
