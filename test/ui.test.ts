import { describe, expect, test } from "bun:test";
import type { Catalogue, CatalogueVersion } from "../src/model.ts";
import { renderGame, renderHome } from "../src/ui.ts";

function build(id: string, builtAt: string, version: string): CatalogueVersion {
  return {
    id,
    sourceSha256: id.repeat(64).slice(0, 64),
    version,
    versionCode: Number(version.replaceAll(".", "")),
    builtAt,
    playEligible: false,
  };
}

describe("catalogue home", () => {
  test("renders the application catalogue without the old marketing hero", () => {
    const catalogue: Catalogue = {
      games: [{ slug: "example", name: "Example", status: "prototype", versions: [build("a", "2026-09-09T12:00:00Z", "1.2.3")] }],
    };
    const page = renderHome(catalogue);

    expect(page).not.toContain("Artifact registry");
    expect(page).not.toContain("Playable builds, retained.");
    expect(page).toContain('<select id="game-sort">');
    expect(page).toContain('<option value="newest" selected>Newest build</option>');
    expect(page).not.toContain("Web build");
    expect(page).toContain("Metadata only");
  });

  test("shows each game's newest build and orders games by build time", () => {
    const catalogue: Catalogue = {
      games: [
        { slug: "older", name: "Older Game", status: "testing", versions: [build("b", "2026-09-08T12:00:00Z", "9.0.0")] },
        { slug: "newer", name: "Newer Game", status: "prototype", versions: [build("c", "2026-09-10T12:00:00Z", "1.0.0"), build("d", "2026-09-09T12:00:00Z", "2.0.0")] },
      ],
    };
    const page = renderHome(catalogue);

    expect(page.indexOf("Newer Game")).toBeLessThan(page.indexOf("Older Game"));
    expect(page).toContain("v1.0.0");
    expect(page).not.toContain('version-stamp">v2.0.0');
  });

  test("shows latest catalogue and successful Google Play actions linked to their releases", () => {
    const released = build("a", "2026-09-08T12:00:00Z", "1.2.3");
    released.web = {
      sha256: "b".repeat(64),
      size: 123,
      archivePath: "archive",
      contentPath: "content",
      uploadedAt: "2026-09-09T12:00:00Z",
    };
    released.playPublication = {
      schemaVersion: 1,
      id: "publication-id",
      status: "succeeded",
      attempts: 1,
      requestedAt: "2026-09-09T13:00:00Z",
      completedAt: "2026-09-10T12:00:00Z",
      sourceSha256: released.sourceSha256,
      artifactSha256: "c".repeat(64),
      packageName: "example.game",
      versionName: released.version,
      versionCode: released.versionCode,
      track: "alpha",
      releaseStatus: "completed",
      events: [],
    };
    const failed = build("d", "2026-09-10T13:00:00Z", "2.0.0");
    failed.playPublication = {
      ...released.playPublication,
      id: "failed-publication-id",
      status: "failed",
      sourceSha256: failed.sourceSha256,
      versionName: failed.version,
      versionCode: failed.versionCode,
      completedAt: "2026-09-10T14:00:00Z",
    };
    const catalogue: Catalogue = {
      games: [{ slug: "example", name: "Example", status: "prototype", versions: [released, failed] }],
    };

    const page = renderHome(catalogue);

    expect(page).toContain("Latest actions");
    expect(page).toContain("Release published to catalogue");
    expect(page).toContain("Published to Google Play");
    expect(page.match(/Published to Google Play/g)).toHaveLength(1);
    expect(page).toContain('href="/games/example/builds/a"');
    expect(page.indexOf("home-event-play")).toBeLessThan(page.lastIndexOf('href="/games/example/builds/a"'));
  });

  test("does not render deprecated commit metadata on game pages", () => {
    const version = build("a", "2026-09-09T12:00:00Z", "1.2.3");
    const game = { slug: "example", name: "Example", status: "prototype", versions: [version] };
    const page = renderGame({ games: [game] }, game, version);

    expect(page).not.toContain("Published build metadata");
    expect(page).not.toContain("Changes in v1.2.3");
  });
});
