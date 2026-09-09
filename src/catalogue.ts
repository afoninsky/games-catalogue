import type { Catalogue, CatalogueGame, CatalogueVersion } from "./model.ts";

function releaseTime(version: CatalogueVersion): number {
  const time = Date.parse(version.builtAt);
  return Number.isFinite(time) ? time : 0;
}

export function sortVersions(versions: CatalogueVersion[]): CatalogueVersion[] {
  return versions.sort((a, b) =>
    Bun.semver.order(b.version, a.version) || releaseTime(b) - releaseTime(a) || a.id.localeCompare(b.id));
}

export function findGame(catalogue: Catalogue, slug: string): CatalogueGame | undefined {
  return catalogue.games.find((game) => game.slug === slug);
}

export function findVersion(game: CatalogueGame, id: string): CatalogueVersion | undefined {
  return game.versions.find((version) => version.id === id);
}

export function defaultVersion(game: CatalogueGame): CatalogueVersion | undefined {
  return game.versions[0];
}
