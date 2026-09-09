import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadCatalogue, mappedWorktreePath, sortVersions } from "./catalogue.ts";
import { gitCommonDirectory, listWorktrees } from "./git.ts";
import type { Catalogue, CatalogueVersion } from "./model.ts";
import { existingRegularFileInside } from "./paths.ts";
import { verifyArtifactSidecar } from "./web-artifact.ts";

export interface CatalogueIndexOptions {
  repoRoot: string;
  catalogueRoot: string;
  runtimeRoot: string;
  worktreesRoot?: string;
  worktreesHostRoot?: string;
  refreshIntervalMs?: number;
}

export interface CatalogueRefreshStatus {
  lastSuccessfulRefreshAt: string;
  lastRefreshDurationMs: number;
  lastError?: string;
}

export interface CatalogueIndex {
  current(): Catalogue;
  status(): CatalogueRefreshStatus;
  reconcile(): Promise<boolean>;
  dispose(): void;
}

async function appendMetadata(lines: string[], root: string, label: string): Promise<void> {
  try {
    const info = await lstat(root, { bigint: true });
    lines.push(`${label}\0${info.mode}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}`);
    if (!info.isDirectory()) return;
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      await appendMetadata(lines, join(root, entry.name), `${label}/${entry.name}`);
    }
  } catch {
    lines.push(`${label}\0missing`);
  }
}

async function inputFingerprint(options: CatalogueIndexOptions): Promise<{ fingerprint: string; registeredPaths: Set<string>; reachablePaths: Set<string> }> {
  const worktrees = listWorktrees(options.repoRoot);
  const lines = [JSON.stringify(worktrees)];
  const registeredPaths = new Set(worktrees.map((worktree) => worktree.path));
  const reachablePaths = new Set<string>();
  await appendMetadata(lines, join(options.repoRoot, ".gf", "artifacts"), "repository-artifacts");
  await appendMetadata(lines, join(options.catalogueRoot, "games"), "published-releases");
  try {
    await appendMetadata(lines, join(gitCommonDirectory(options.repoRoot), "games-factory", "catalogue-worktrees"), "worktree-registry");
  } catch {}

  try {
    const games = await readdir(join(options.repoRoot, "games"), { withFileTypes: true });
    for (const game of games.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const root = join(options.repoRoot, "games", game.name);
      await appendMetadata(lines, join(root, "game.yaml"), `games/${game.name}/game.yaml`);
      await appendMetadata(lines, join(root, "docs", "releases"), `games/${game.name}/releases`);
      await appendMetadata(lines, join(root, "publishing", "play", "store.json"), `games/${game.name}/store.json`);
      await appendMetadata(lines, join(root, "web", "manifest.json"), `games/${game.name}/web-manifest.json`);
    }
  } catch {}

  for (const worktree of worktrees) {
    const root = mappedWorktreePath(worktree.path, options.worktreesRoot, options.worktreesHostRoot);
    if (!root || root === options.repoRoot) continue;
    await appendMetadata(lines, join(root, ".gf", "worktree-game"), `worktree:${worktree.path}:binding`);
    await appendMetadata(lines, join(root, ".gf", "artifacts"), `worktree:${worktree.path}:artifacts`);
    if (await Bun.file(join(root, ".gf", "worktree-game")).exists()) reachablePaths.add(worktree.path);
  }

  const fingerprint = new Bun.CryptoHasher("sha256").update(lines.join("\n")).digest("hex");
  return { fingerprint, registeredPaths, reachablePaths };
}

function unreachableCopy(version: CatalogueVersion): CatalogueVersion {
  const knownPlatforms = [
    version.filesystemWeb || version.knownPlatforms?.includes("web") ? "web" : undefined,
    version.filesystemApk || version.knownPlatforms?.includes("apk") ? "apk" : undefined,
  ].filter((platform): platform is "web" | "apk" => Boolean(platform));
  const { filesystemWeb: _web, filesystemApk: _apk, ...rest } = version;
  return {
    ...rest,
    source: { ...version.source, reachable: false },
    knownPlatforms,
    availability: "unreachable",
    problem: "This worktree is registered in Git, but its storage is not mounted or readable.",
  };
}

async function retainedFilesystemVersion(version: CatalogueVersion): Promise<CatalogueVersion | undefined> {
  let filesystemWeb = version.filesystemWeb;
  let filesystemApk = version.filesystemApk;
  try {
    if (filesystemWeb) {
      const path = await existingRegularFileInside(filesystemWeb.repositoryRoot, filesystemWeb.archivePath);
      if (await verifyArtifactSidecar(path) !== filesystemWeb.archiveSha256) filesystemWeb = undefined;
    }
  } catch {
    filesystemWeb = undefined;
  }
  try {
    if (filesystemApk) {
      const path = await existingRegularFileInside(filesystemApk.repositoryRoot, filesystemApk.path);
      if (await verifyArtifactSidecar(path) !== filesystemApk.sha256) filesystemApk = undefined;
    }
  } catch {
    filesystemApk = undefined;
  }
  if (!filesystemWeb && !filesystemApk) return undefined;
  return {
    ...version,
    filesystemWeb,
    filesystemApk,
    availability: filesystemWeb ? "available" : "unpublished",
  };
}

async function retainLastGood(previous: Catalogue, next: Catalogue, registeredPaths: Set<string>, reachablePaths: Set<string>): Promise<Catalogue> {
  for (const previousGame of previous.games) {
    let nextGame = next.games.find((game) => game.slug === previousGame.slug);
    for (const previousVersion of previousGame.versions) {
      const registeredPath = previousVersion.source.registeredPath;
      if (previousVersion.source.kind === "worktree" && (!registeredPath || !registeredPaths.has(registeredPath))) continue;
      if (!nextGame) {
        nextGame = { ...previousGame, icon: undefined, screenshot: undefined, versions: [] };
        next.games.push(nextGame);
      }
      const current = nextGame.versions.find((version) => version.id === previousVersion.id);
      const sourceStillReachable = previousVersion.source.kind === "repository" ||
        Boolean(registeredPath && reachablePaths.has(registeredPath));
      if (!sourceStillReachable && previousVersion.source.kind === "worktree") {
        if (!current) nextGame.versions.push(unreachableCopy(previousVersion));
        continue;
      }
      const retained = await retainedFilesystemVersion(previousVersion);
      if (!retained) continue;
      if (!current) {
        nextGame.versions.push(retained);
      } else {
        current.filesystemWeb ??= retained.filesystemWeb;
        current.filesystemApk ??= retained.filesystemApk;
        current.knownPlatforms = [...new Set([...(current.knownPlatforms ?? []), ...(retained.knownPlatforms ?? [])])];
        if (current.filesystemWeb) current.availability = "available";
        if (!current.builtAt || (retained.builtAt && Date.parse(retained.builtAt) > Date.parse(current.builtAt))) current.builtAt = retained.builtAt;
      }
    }
    if (nextGame) nextGame.versions = sortVersions(nextGame.versions);
  }
  next.games.sort((a, b) => a.name.localeCompare(b.name));
  return next;
}

export async function createCatalogueIndex(options: CatalogueIndexOptions): Promise<CatalogueIndex> {
  const refreshIntervalMs = options.refreshIntervalMs ?? 60_000;
  const initialInputs = await inputFingerprint(options);
  let snapshot = await loadCatalogue(
    options.repoRoot,
    options.catalogueRoot,
    options.runtimeRoot,
    options.worktreesRoot,
    options.worktreesHostRoot,
  );
  let fingerprint = initialInputs.fingerprint;
  let refreshStatus: CatalogueRefreshStatus = {
    lastSuccessfulRefreshAt: new Date().toISOString(),
    lastRefreshDurationMs: 0,
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let running: Promise<boolean> | undefined;

  const schedule = (): void => {
    if (disposed || refreshIntervalMs <= 0) return;
    timer = setTimeout(async () => {
      try {
        await reconcile();
      } finally {
        schedule();
      }
    }, refreshIntervalMs);
    timer.unref?.();
  };

  const performReconcile = async (): Promise<boolean> => {
    const started = performance.now();
    try {
      const inputs = await inputFingerprint(options);
      if (inputs.fingerprint === fingerprint) {
        refreshStatus = {
          lastSuccessfulRefreshAt: new Date().toISOString(),
          lastRefreshDurationMs: performance.now() - started,
        };
        return false;
      }
      const loaded = await loadCatalogue(
        options.repoRoot,
        options.catalogueRoot,
        options.runtimeRoot,
        options.worktreesRoot,
        options.worktreesHostRoot,
      );
      snapshot = await retainLastGood(snapshot, loaded, inputs.registeredPaths, inputs.reachablePaths);
      fingerprint = inputs.fingerprint;
      refreshStatus = {
        lastSuccessfulRefreshAt: new Date().toISOString(),
        lastRefreshDurationMs: performance.now() - started,
      };
      return true;
    } catch (error) {
      refreshStatus = {
        ...refreshStatus,
        lastRefreshDurationMs: performance.now() - started,
        lastError: error instanceof Error ? error.message : "catalogue reconciliation failed",
      };
      return false;
    }
  };

  const reconcile = (): Promise<boolean> => {
    if (running) return running;
    running = performReconcile().finally(() => {
      running = undefined;
    });
    return running;
  };

  schedule();
  return {
    current: () => snapshot,
    status: () => refreshStatus,
    reconcile,
    dispose: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
    },
  };
}
