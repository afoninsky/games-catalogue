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
    expect(page).not.toContain("v2.0.0");
  });

  test("does not render deprecated commit metadata on game pages", () => {
    const version = build("a", "2026-09-09T12:00:00Z", "1.2.3");
    const game = { slug: "example", name: "Example", status: "prototype", versions: [version] };
    const page = renderGame({ games: [game] }, game, version);

    expect(page).not.toContain("Published build metadata");
    expect(page).not.toContain("Changes in v1.2.3");
  });
});
