import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { issueUrlFromOrigin, repositoryBranch, repositoryHead } from "./git.ts";
import { sha256File, treeSha256 } from "./integrity.ts";
import type { ArtifactOrigin, Catalogue, CatalogueAsset, CatalogueGame, CatalogueVersion, FilesystemApkArtifact, FilesystemWebArtifact, PublishedManifest } from "./model.ts";
import { existingRegularFileInside, isSemver, isSha256, isSlug, resolveInside } from "./paths.ts";
import { extractWebArchive, readWebVersion, validateWebArchive, verifyArtifactSidecar } from "./web-artifact.ts";

interface GameYaml {
  id?: unknown;
  status?: unknown;
  play_app_name?: unknown;
}

interface ReleaseState {
  game?: unknown;
  versionName?: unknown;
  versionCode?: unknown;
  state?: unknown;
  candidate?: { gitCommit?: unknown };
}

interface StoreMetadata {
  assets?: { icon?: unknown; phoneScreenshots?: unknown };
}

interface WebManifest {
  icons?: Array<{ src?: unknown; purpose?: unknown }>;
}

interface DebugApkReceipt {
  schemaVersion?: unknown;
  kind?: unknown;
  game?: unknown;
  sourceSha256?: unknown;
  artifactPath?: unknown;
  artifactSha256?: unknown;
  package?: unknown;
  versionName?: unknown;
  versionCode?: unknown;
  qualifiedAt?: unknown;
}

interface BoundWorktree {
  root: string;
  game: string;
  origin: ArtifactOrigin;
  gitCommit?: string;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await Bun.file(path).text());
}

async function loadManifest(catalogueRoot: string, slug: string, version: string): Promise<PublishedManifest | undefined> {
  const path = join(catalogueRoot, "games", slug, version, "manifest.json");
  if (!(await Bun.file(path).exists())) return undefined;
  const value = await readJson(path) as Partial<PublishedManifest>;
  if (
    value.schemaVersion !== 1 || value.game !== slug || value.version !== version ||
    !Number.isSafeInteger(value.android?.versionCode) || typeof value.android?.packageName !== "string" ||
    typeof value.gitCommit !== "string" || !/^[0-9a-f]{40}$/.test(value.gitCommit) ||
    !value.web || !isSha256(value.web.archiveSha256 ?? "") || !isSha256(value.web.treeSha256 ?? "") ||
    typeof value.web.contentPath !== "string" ||
    !value.apk || !isSha256(value.apk.sha256 ?? "") || typeof value.apk.path !== "string" ||
    typeof value.apk.filename !== "string" || !Number.isSafeInteger(value.apk.size)
  ) {
    throw new Error("publication manifest is invalid");
  }
  return value as PublishedManifest;
}

async function verifyManifest(catalogueRoot: string, manifest: PublishedManifest): Promise<void> {
  const content = resolveInside(catalogueRoot, manifest.web.contentPath);
  for (const required of ["index.html", "flutter_bootstrap.js", "main.dart.js", "version.json"]) {
    await existingRegularFileInside(catalogueRoot, `${manifest.web.contentPath}/${required}`);
  }
  if (await treeSha256(content) !== manifest.web.treeSha256) {
    throw new Error("web build checksum mismatch");
  }
  const apk = await existingRegularFileInside(catalogueRoot, manifest.apk.path);
  if ((await sha256File(apk)) !== manifest.apk.sha256 || Bun.file(apk).size !== manifest.apk.size) {
    throw new Error("APK checksum mismatch");
  }
}

async function loadVersions(repoRoot: string, catalogueRoot: string, slug: string): Promise<CatalogueVersion[]> {
  const releases = join(repoRoot, "games", slug, "docs", "releases");
  let entries: string[] = [];
  try {
    entries = (await readdir(releases, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isSemver(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const versions: CatalogueVersion[] = [];
  for (const version of entries) {
    try {
      const state = await readJson(join(releases, version, "release-state.json")) as ReleaseState;
      const versionCode = Number(state.versionCode);
      if (state.game !== slug || state.versionName !== version || !Number.isSafeInteger(versionCode) || versionCode < 1) {
        throw new Error("release state identity is invalid");
      }
      const item: CatalogueVersion = {
        version,
        versionCode,
        lifecycle: text(state.state, "UNKNOWN"),
        gitCommit: text(state.candidate?.gitCommit),
        availability: "unpublished",
      };
      try {
        const manifest = await loadManifest(catalogueRoot, slug, version);
        if (manifest) {
          if (manifest.android.versionCode !== versionCode) throw new Error("Android version code does not match release state");
          await verifyManifest(catalogueRoot, manifest);
          item.manifest = manifest;
          item.gitCommit = manifest.gitCommit;
          item.generatedAt = (await stat(join(catalogueRoot, manifest.web.contentPath, "version.json"))).mtime.toISOString();
          item.availability = "available";
        }
      } catch (error) {
        item.availability = "quarantined";
        item.problem = error instanceof Error ? error.message : "artifact verification failed";
      }
      versions.push(item);
    } catch {
      // A malformed release directory is not a catalogue version.
    }
  }
  return versions.sort((a, b) => Bun.semver.order(b.version, a.version));
}

interface WebCandidate {
  version: string;
  versionCode: number;
  sourceSha256: string;
  archivePath: string;
  archiveSha256: string;
  modifiedAt: number;
  generatedAt: string;
  preferred: boolean;
}

async function discoverFilesystemWeb(
  repoRoot: string,
  runtimeRoot: string,
  slug: string,
  origin: ArtifactOrigin,
): Promise<Map<string, { versionCode: number; generatedAt: string; artifact: FilesystemWebArtifact }>> {
  const gameArtifacts = join(repoRoot, ".gf", "artifacts", slug);
  let directories: string[] = [];
  try {
    directories = (await readdir(gameArtifacts, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isSha256(entry.name))
      .map((entry) => entry.name);
  } catch {
    return new Map();
  }
  let preferredPath = "";
  try {
    preferredPath = (await readFile(join(gameArtifacts, "latest-web"), "utf8")).trim();
  } catch {}
  const candidates: WebCandidate[] = [];
  for (const sourceSha256 of directories) {
    const relativeArchive = `.gf/artifacts/${slug}/${sourceSha256}/web/web-release.tar.gz`;
    try {
      const archivePath = await existingRegularFileInside(repoRoot, relativeArchive);
      await existingRegularFileInside(repoRoot, `${relativeArchive}.sha256`);
      const archiveSha256 = await verifyArtifactSidecar(archivePath);
      validateWebArchive(archivePath);
      const metadata = readWebVersion(archivePath);
      const archiveStat = await stat(archivePath);
      candidates.push({
        version: metadata.version,
        versionCode: metadata.versionCode,
        sourceSha256,
        archivePath,
        archiveSha256,
        modifiedAt: archiveStat.mtimeMs,
        generatedAt: archiveStat.mtime.toISOString(),
        preferred: preferredPath === relativeArchive,
      });
    } catch {
      // An invalid filesystem build is never exposed.
    }
  }
  candidates.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.modifiedAt - a.modifiedAt || b.archiveSha256.localeCompare(a.archiveSha256));
  const discovered = new Map<string, { versionCode: number; generatedAt: string; artifact: FilesystemWebArtifact }>();
  for (const candidate of candidates) {
    if (discovered.has(candidate.version)) continue;
    try {
      const content = await extractWebArchive(candidate.archivePath, runtimeRoot, candidate.archiveSha256);
      discovered.set(candidate.version, {
        versionCode: candidate.versionCode,
        generatedAt: candidate.generatedAt,
        artifact: {
          modifiedAt: candidate.modifiedAt,
          repositoryRoot: repoRoot,
          archivePath: relative(repoRoot, candidate.archivePath).split("\\").join("/"),
          archiveSha256: candidate.archiveSha256,
          contentPath: relative(runtimeRoot, content).split("\\").join("/"),
          sourceSha256: candidate.sourceSha256,
          origin,
        },
      });
    } catch {
      // Try the next valid build with the same semantic version.
    }
  }
  return discovered;
}

interface ApkCandidate {
  version: string;
  versionCode: number;
  sourceSha256: string;
  path: string;
  sha256: string;
  size: number;
  packageName: string;
  generatedAt: string;
  modifiedAt: number;
  preferred: boolean;
}

async function discoverFilesystemApk(
  repoRoot: string,
  slug: string,
  origin: ArtifactOrigin,
): Promise<Map<string, { versionCode: number; generatedAt: string; artifact: FilesystemApkArtifact }>> {
  const gameArtifacts = join(repoRoot, ".gf", "artifacts", slug);
  let directories: string[] = [];
  try {
    directories = (await readdir(gameArtifacts, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isSha256(entry.name))
      .map((entry) => entry.name);
  } catch {
    return new Map();
  }
  let preferredPath = "";
  try {
    preferredPath = (await readFile(join(gameArtifacts, "latest-android"), "utf8")).trim();
  } catch {}
  const candidates: ApkCandidate[] = [];
  for (const sourceSha256 of directories) {
    const relativeApk = `.gf/artifacts/${slug}/${sourceSha256}/android/app-debug.apk`;
    try {
      const path = await existingRegularFileInside(repoRoot, relativeApk);
      await existingRegularFileInside(repoRoot, `${relativeApk}.sha256`);
      const sha256 = await verifyArtifactSidecar(path);
      const receiptPath = await existingRegularFileInside(repoRoot, `${relativeApk}.receipt.json`);
      const receipt = await readJson(receiptPath) as DebugApkReceipt;
      const versionCode = Number(receipt.versionCode);
      const expectedReceiptPath = `${slug}/${sourceSha256}/android/app-debug.apk`;
      if (
        receipt.schemaVersion !== 1 || receipt.kind !== "games-factory-debug-apk-host-qualification" ||
        receipt.game !== slug || receipt.sourceSha256 !== sourceSha256 || receipt.artifactPath !== expectedReceiptPath ||
        receipt.artifactSha256 !== sha256 || typeof receipt.package !== "string" || !receipt.package ||
        typeof receipt.versionName !== "string" || !isSemver(receipt.versionName) ||
        !Number.isSafeInteger(versionCode) || versionCode < 1
      ) {
        throw new Error("debug APK receipt is invalid");
      }
      const info = await stat(path);
      candidates.push({
        version: receipt.versionName,
        versionCode,
        sourceSha256,
        path,
        sha256,
        size: info.size,
        packageName: receipt.package,
        generatedAt: typeof receipt.qualifiedAt === "string" ? receipt.qualifiedAt : info.mtime.toISOString(),
        modifiedAt: info.mtimeMs,
        preferred: preferredPath === relativeApk,
      });
    } catch {
      // An invalid or unqualified debug APK is never exposed.
    }
  }
  candidates.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.modifiedAt - a.modifiedAt || b.sha256.localeCompare(a.sha256));
  const discovered = new Map<string, { versionCode: number; generatedAt: string; artifact: FilesystemApkArtifact }>();
  for (const candidate of candidates) {
    if (discovered.has(candidate.version)) continue;
    discovered.set(candidate.version, {
      versionCode: candidate.versionCode,
      generatedAt: candidate.generatedAt,
      artifact: {
        modifiedAt: candidate.modifiedAt,
        repositoryRoot: repoRoot,
        path: relative(repoRoot, candidate.path).split("\\").join("/"),
        sha256: candidate.sha256,
        size: candidate.size,
        filename: `${slug}-${candidate.version}-debug.apk`,
        sourceSha256: candidate.sourceSha256,
        packageName: candidate.packageName,
        origin,
      },
    });
  }
  return discovered;
}

async function mergeFilesystemWeb(
  versions: CatalogueVersion[],
  discovered: Map<string, { versionCode: number; generatedAt: string; artifact: FilesystemWebArtifact }>,
  gitCommit?: string,
): Promise<CatalogueVersion[]> {
  const byVersion = new Map(versions.map((version) => [version.version, version]));
  for (const [versionName, web] of discovered) {
    const catalogueVersion = artifactVersion(versionName, web.artifact.origin, gitCommit);
    let version = byVersion.get(catalogueVersion);
    if (!version) {
      version = { version: catalogueVersion, versionCode: web.versionCode, lifecycle: "FILESYSTEM_BUILD", availability: "unpublished" };
      byVersion.set(catalogueVersion, version);
    }
    if (version.versionCode !== web.versionCode) {
      if (!version.manifest) {
        version.availability = "quarantined";
        version.problem = "web build number does not match release state";
      }
      continue;
    }
    if (!version.manifest && (!version.filesystemWeb || web.artifact.modifiedAt > version.filesystemWeb.modifiedAt)) {
      version.filesystemWeb = web.artifact;
      version.generatedAt = web.generatedAt;
      version.availability = "available";
      version.lifecycle = web.artifact.origin.kind === "worktree" ? "WORKTREE_BUILD" : "FILESYSTEM_BUILD";
      version.gitCommit = gitCommit ?? version.gitCommit;
      version.problem = undefined;
    }
  }
  return [...byVersion.values()].sort((a, b) => Bun.semver.order(b.version, a.version));
}

async function mergeFilesystemApk(
  versions: CatalogueVersion[],
  discovered: Map<string, { versionCode: number; generatedAt: string; artifact: FilesystemApkArtifact }>,
  gitCommit?: string,
): Promise<CatalogueVersion[]> {
  const byVersion = new Map(versions.map((version) => [version.version, version]));
  for (const [versionName, apk] of discovered) {
    const catalogueVersion = artifactVersion(versionName, apk.artifact.origin, gitCommit);
    let version = byVersion.get(catalogueVersion);
    if (!version) {
      version = { version: catalogueVersion, versionCode: apk.versionCode, lifecycle: "FILESYSTEM_BUILD", availability: "unpublished" };
      byVersion.set(catalogueVersion, version);
    }
    if (version.versionCode !== apk.versionCode) {
      if (!version.manifest && !version.filesystemWeb) {
        version.availability = "quarantined";
        version.problem = "APK build number does not match the selected version";
      }
      continue;
    }
    if (!version.manifest && (!version.filesystemApk || apk.artifact.modifiedAt > version.filesystemApk.modifiedAt)) {
      version.filesystemApk = apk.artifact;
      version.generatedAt = version.generatedAt ?? apk.generatedAt;
      if (!version.filesystemWeb) {
        version.lifecycle = apk.artifact.origin.kind === "worktree" ? "WORKTREE_BUILD" : "FILESYSTEM_BUILD";
        version.gitCommit = gitCommit ?? version.gitCommit;
      }
    }
  }
  return [...byVersion.values()].sort((a, b) => Bun.semver.order(b.version, a.version));
}

function artifactVersion(version: string, origin: ArtifactOrigin, gitCommit?: string): string {
  if (origin.kind !== "worktree") return version;
  const branch = (origin.branch ?? origin.label.replace(/^Worktree\s*·\s*/, ""))
    .toLowerCase()
    .replace(/[^0-9a-z-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "detached";
  const revision = gitCommit?.slice(0, 8);
  const base = version.split("+", 1)[0] ?? version;
  const separator = base.includes("-") ? "." : "-";
  return `${base}${separator}worktree.${branch}${revision ? `.${revision}` : ""}`;
}

async function discoverGameIcon(repoRoot: string, slug: string): Promise<CatalogueAsset | undefined> {
  const gameRoot = join(repoRoot, "games", slug);
  const candidates: string[] = [];
  try {
    const store = await readJson(join(gameRoot, "publishing", "play", "store.json")) as StoreMetadata;
    if (typeof store.assets?.icon === "string") candidates.push(store.assets.icon);
  } catch {}
  try {
    const manifest = await readJson(join(gameRoot, "web", "manifest.json")) as WebManifest;
    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    icons.sort((a, b) => Number(text(a.purpose).includes("maskable")) - Number(text(b.purpose).includes("maskable")));
    for (const icon of icons) {
      if (typeof icon.src === "string") candidates.push(join("web", icon.src));
    }
  } catch {}
  candidates.push("web/icons/Icon-192.png", "web/favicon.png");
  for (const candidate of new Set(candidates)) {
    if (!/\.(?:png|jpe?g|webp)$/i.test(candidate)) continue;
    try {
      const canonical = await existingRegularFileInside(gameRoot, candidate);
      return { root: "repository", path: relative(repoRoot, canonical).split("\\").join("/"), repositoryRoot: repoRoot };
    } catch {}
  }
  return undefined;
}

async function discoverGameScreenshot(repoRoot: string, slug: string): Promise<CatalogueAsset | undefined> {
  const gameRoot = join(repoRoot, "games", slug);
  try {
    const store = await readJson(join(gameRoot, "publishing", "play", "store.json")) as StoreMetadata;
    const screenshots = Array.isArray(store.assets?.phoneScreenshots) ? store.assets.phoneScreenshots : [];
    for (const candidate of screenshots) {
      if (typeof candidate !== "string" || !/\.(?:png|jpe?g|webp)$/i.test(candidate)) continue;
      try {
        const canonical = await existingRegularFileInside(gameRoot, candidate);
        return { root: "repository", path: relative(repoRoot, canonical).split("\\").join("/"), repositoryRoot: repoRoot };
      } catch {}
    }
  } catch {}
  return undefined;
}

async function worktreeGitIdentity(repoRoot: string, worktreeRoot: string): Promise<{ branch?: string; gitCommit?: string }> {
  const directBranch = repositoryBranch(worktreeRoot);
  const directCommit = repositoryHead(worktreeRoot);
  if (directBranch || directCommit) return { branch: directBranch, gitCommit: directCommit };
  try {
    const pointer = (await readFile(join(worktreeRoot, ".git"), "utf8")).trim();
    const gitDirectory = pointer.match(/^gitdir:\s*(.+)$/)?.[1];
    const worktreeId = gitDirectory ? basename(gitDirectory) : "";
    if (!/^[A-Za-z0-9._-]+$/.test(worktreeId)) return {};
    const head = (await readFile(join(repoRoot, ".git", "worktrees", worktreeId, "HEAD"), "utf8")).trim();
    const branch = head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : undefined;
    const gitCommit = branch ? repositoryHead(repoRoot, branch) : (/^[0-9a-f]{40}$/.test(head) ? head : undefined);
    return { branch, gitCommit };
  } catch {
    return {};
  }
}

async function discoverBoundWorktrees(repoRoot: string, worktreesRoot?: string): Promise<BoundWorktree[]> {
  if (!worktreesRoot) return [];
  let entries;
  try {
    entries = await readdir(worktreesRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const worktrees: BoundWorktree[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const root = join(worktreesRoot, entry.name);
    try {
      const game = (await readFile(join(root, ".gf", "worktree-game"), "utf8")).trim();
      if (!isSlug(game) || !(await Bun.file(join(root, "games", game, "game.yaml")).exists())) continue;
      const { branch, gitCommit } = await worktreeGitIdentity(repoRoot, root);
      worktrees.push({
        root,
        game,
        gitCommit,
        origin: {
          kind: "worktree",
          label: branch ? `Worktree · ${branch}` : `Worktree · ${basename(root)}`,
          branch,
        },
      });
    } catch {
      // Only healthy, explicitly game-bound worktrees are eligible sources.
    }
  }
  return worktrees.sort((a, b) => a.game.localeCompare(b.game) || a.root.localeCompare(b.root));
}

export async function loadCatalogue(repoRoot: string, catalogueRoot: string, runtimeRoot: string, worktreesRoot?: string): Promise<Catalogue> {
  const gamesRoot = join(repoRoot, "games");
  const games: CatalogueGame[] = [];
  const branch = repositoryBranch(repoRoot);
  const gitCommit = repositoryHead(repoRoot);
  const repositoryOrigin: ArtifactOrigin = {
    kind: "repository",
    label: branch ? `Repository · ${branch}` : "Repository",
    branch,
  };
  for (const entry of await readdir(gamesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isSlug(entry.name)) continue;
    const manifestPath = join(gamesRoot, entry.name, "game.yaml");
    if (!(await Bun.file(manifestPath).exists())) continue;
    try {
      const yaml = Bun.YAML.parse(await Bun.file(manifestPath).text()) as GameYaml;
      if (yaml.id !== entry.name) continue;
      let versions = await loadVersions(repoRoot, catalogueRoot, entry.name);
      const filesystemWeb = await discoverFilesystemWeb(repoRoot, runtimeRoot, entry.name, repositoryOrigin);
      const filesystemApk = await discoverFilesystemApk(repoRoot, entry.name, repositoryOrigin);
      versions = await mergeFilesystemWeb(versions, filesystemWeb, gitCommit);
      versions = await mergeFilesystemApk(versions, filesystemApk, gitCommit);
      games.push({
        slug: entry.name,
        name: text(yaml.play_app_name, entry.name),
        status: text(yaml.status, "unknown"),
        icon: await discoverGameIcon(repoRoot, entry.name),
        screenshot: await discoverGameScreenshot(repoRoot, entry.name),
        versions,
      });
    } catch {
      // Keep malformed manifests outside the public catalogue.
    }
  }
  for (const worktree of await discoverBoundWorktrees(repoRoot, worktreesRoot)) {
    try {
      const yaml = Bun.YAML.parse(await Bun.file(join(worktree.root, "games", worktree.game, "game.yaml")).text()) as GameYaml;
      if (yaml.id !== worktree.game) continue;
      const game = games.find((item) => item.slug === worktree.game);
      if (!game) continue;
      game.screenshot ??= await discoverGameScreenshot(worktree.root, worktree.game);
      const filesystemWeb = await discoverFilesystemWeb(worktree.root, runtimeRoot, worktree.game, worktree.origin);
      const filesystemApk = await discoverFilesystemApk(worktree.root, worktree.game, worktree.origin);
      game.versions = await mergeFilesystemWeb(game.versions, filesystemWeb, worktree.gitCommit);
      game.versions = await mergeFilesystemApk(game.versions, filesystemApk, worktree.gitCommit);
      if (!game.icon) game.icon = await discoverGameIcon(worktree.root, worktree.game);
    } catch {
      // A broken worktree cannot suppress healthy catalogue sources.
    }
  }
  games.sort((a, b) => a.name.localeCompare(b.name));
  return { games, issueUrl: issueUrlFromOrigin(repoRoot) };
}

export function findGame(catalogue: Catalogue, slug: string): CatalogueGame | undefined {
  return catalogue.games.find((game) => game.slug === slug);
}

export function findVersion(game: CatalogueGame, version: string): CatalogueVersion | undefined {
  return game.versions.find((item) => item.version === version);
}

export function defaultVersion(game: CatalogueGame): CatalogueVersion | undefined {
  return game.versions.find((version) => version.availability === "available") ?? game.versions[0];
}
