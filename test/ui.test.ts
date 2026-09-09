import { expect, test } from "bun:test";
import { renderGame, renderHome } from "../src/ui.ts";
import type { Catalogue, CatalogueGame, CatalogueVersion } from "../src/model.ts";

test("collapsed changelog keeps the newest game commit visible", () => {
  const version: CatalogueVersion = { id: "1.2.3", version: "1.2.3", versionCode: 7, lifecycle: "TESTING", source: { kind: "repository", label: "Repository", reachable: true }, availability: "unpublished" };
  const game: CatalogueGame = { slug: "test-game", name: "Test Game", status: "testing", versions: [version] };
  const catalogue: Catalogue = { games: [game] };
  const body = renderGame(catalogue, game, version, [{
    hash: "1234567890abcdef",
    subject: "fix(game): keep the route stable",
    author: "Tester",
    date: "2026-01-01T00:00:00Z",
  }]);
  expect(body).toContain('<details class="card changes-card">');
  expect(body).not.toContain('<details class="card changes-card" open>');
  expect(body).toContain("12345678</code> fix(game): keep the route stable");
});

test("home rows show the latest semantic version without screenshots", () => {
  const version: CatalogueVersion = { id: "1.2.3", version: "1.2.3", versionCode: 7, lifecycle: "TESTING", source: { kind: "repository", label: "Repository", reachable: true }, availability: "available" };
  const withScreenshot: CatalogueGame = {
    slug: "pictured-game",
    name: "Pictured Game",
    status: "testing",
    screenshot: { root: "repository", path: "games/pictured-game/store-assets/screenshot.png" },
    versions: [version],
  };
  const withoutScreenshot: CatalogueGame = { slug: "plain-game", name: "Plain Game", status: "testing", versions: [version] };
  const body = renderHome({ games: [withScreenshot, withoutScreenshot] });
  expect(body).toContain("Latest release");
  expect(body).toContain("v1.2.3");
  expect(body).not.toContain('src="/games/pictured-game/screenshot"');
  expect(body).not.toContain('/games/plain-game/screenshot');
});

test("unreachable worktree releases stay selectable with disabled actions", () => {
  const version: CatalogueVersion = {
    id: "1.3.0-worktree.feature-offline.12345678",
    version: "1.3.0",
    versionCode: 8,
    lifecycle: "WORKTREE_BUILD",
    builtAt: "2026-01-03T00:00:00Z",
    source: { kind: "worktree", label: "Worktree · feature/offline", branch: "feature/offline", registeredPath: "/worktrees/offline", reachable: false },
    knownPlatforms: ["web", "apk"],
    availability: "unreachable",
    problem: "This worktree is registered in Git, but its storage is not mounted or readable.",
  };
  const game: CatalogueGame = { slug: "test-game", name: "Test Game", status: "testing", versions: [version] };
  const body = renderGame({ games: [game] }, game, version, []);
  expect(body).toContain("release-entry active unavailable");
  expect(body).toContain("feature/offline");
  expect(body).toContain("This worktree is registered in Git");
  expect(body).toContain("Download APK</button>");
  expect(body).not.toContain('href="/downloads/test-game/');
  expect(body).not.toContain('href="/play/test-game/');
});
