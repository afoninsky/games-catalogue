import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { sortVersions } from "./catalogue.ts";
import { sha256File } from "./integrity.ts";
import type {
  BuildDeclaration,
  Catalogue,
  CatalogueGame,
  CatalogueVersion,
  GamesFactoryAabReceipt,
  GamesFactoryApkReceipt,
  GamesFactoryPlayCandidateReceipt,
  PlayPublication,
  StoredApkArtifact,
  StoredPlayArtifact,
  StoredWebArtifact,
} from "./model.ts";
import { existingRegularFileInside, isSemver, isSha256, isSlug, resolveInside } from "./paths.ts";
import { extractWebArchive, readWebVersion, validateWebArchive } from "./web-artifact.ts";

interface StoredGame {
  schemaVersion: 1;
  slug: string;
  name: string;
  status: string;
  packageName?: string;
  issueUrl?: string;
  updatedAt: string;
}

interface StoredRelease extends Omit<BuildDeclaration, "game"> {
  game: string;
  sourceSha256: string;
  updatedAt: string;
}

export type CatalogueErrorKind = "invalid" | "missing" | "conflict";

export class CatalogueError extends Error {
  constructor(readonly kind: CatalogueErrorKind, message: string) {
    super(message);
  }
}

export interface UploadedFile {
  path: string;
  sha256: string;
  size: number;
}

export interface CatalogueStore {
  dataRoot: string;
  catalogue(): Promise<Catalogue>;
  declareBuild(slug: string, sourceSha256: string, value: unknown): Promise<{ created: boolean }>;
  publishWeb(slug: string, sourceSha256: string, upload: UploadedFile): Promise<StoredWebArtifact>;
  publishApkReceipt(slug: string, sourceSha256: string, value: unknown): Promise<GamesFactoryApkReceipt>;
  publishApk(slug: string, sourceSha256: string, upload: UploadedFile): Promise<StoredApkArtifact>;
  publishPlayReceipt(slug: string, sourceSha256: string, value: unknown): Promise<GamesFactoryPlayCandidateReceipt>;
  publishPlayArtifact(slug: string, sourceSha256: string, upload: UploadedFile): Promise<StoredPlayArtifact>;
  requestPlayPublication(slug: string, sourceSha256: string): Promise<{ created: boolean; publication: PlayPublication }>;
  readPlayPublication(id: string): Promise<{ publication: PlayPublication; artifact: StoredPlayArtifact }>;
  claimPlayPublication(id: string): Promise<{ action: "publish" | "noop"; publication: PlayPublication; artifact: StoredPlayArtifact }>;
  succeedPlayPublication(id: string, value: unknown): Promise<PlayPublication>;
  failPlayPublication(id: string, value: unknown): Promise<PlayPublication>;
  removeBuild(slug: string, sourceSha256: string): Promise<boolean>;
  resolveStoredFile(path: string): Promise<string>;
}

function invalid(message: string): never {
  throw new CatalogueError("invalid", message);
}

function requiredText(value: unknown, field: string, maximum = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) invalid(`${field} is invalid`);
  return value;
}

function optionalText(value: unknown, field: string, maximum = 256): string | undefined {
  if (value === undefined) return undefined;
  return requiredText(value, field, maximum);
}

function date(value: unknown, field: string): string {
  const text = requiredText(value, field, 64);
  if (!Number.isFinite(Date.parse(text))) invalid(`${field} is invalid`);
  return text;
}

function normalizeDeclaration(value: unknown): BuildDeclaration {
  if (!value || typeof value !== "object") invalid("build declaration must be an object");
  const item = value as Record<string, unknown>;
  if (item.schemaVersion !== 1) invalid("unsupported build declaration schemaVersion");
  const version = requiredText(item.version, "version", 128);
  if (!isSemver(version)) invalid("version must be valid SemVer");
  const versionCode = Number(item.versionCode);
  if (!Number.isSafeInteger(versionCode) || versionCode < 1) invalid("versionCode is invalid");
  if (!item.game || typeof item.game !== "object") invalid("game is invalid");
  const game = item.game as Record<string, unknown>;
  const packageName = optionalText(game.packageName, "game.packageName", 255);
  if (packageName && !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName)) {
    invalid("game.packageName is invalid");
  }
  const issueUrl = optionalText(game.issueUrl, "game.issueUrl", 2048);
  if (issueUrl) {
    try {
      const parsed = new URL(issueUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") invalid("game.issueUrl is invalid");
    } catch {
      invalid("game.issueUrl is invalid");
    }
  }
  return {
    schemaVersion: 1,
    version,
    versionCode,
    builtAt: date(item.builtAt, "builtAt"),
    game: {
      name: requiredText(game.name, "game.name", 200),
      status: requiredText(game.status, "game.status", 64),
      packageName,
      issueUrl,
    },
  };
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${crypto.randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o644 });
  await rename(temporary, path);
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function relativePath(root: string, path: string): string {
  return relative(root, path).split("\\").join("/");
}

function buildDirectory(dataRoot: string, slug: string, sourceSha256: string): string {
  if (!isSlug(slug)) invalid("game slug is invalid");
  if (!isSha256(sourceSha256)) invalid("source SHA-256 is invalid");
  return join(dataRoot, "games", slug, "builds", sourceSha256);
}

async function loadRelease(dataRoot: string, slug: string, sourceSha256: string): Promise<StoredRelease> {
  const path = join(buildDirectory(dataRoot, slug, sourceSha256), "release.json");
  if (!(await exists(path))) throw new CatalogueError("missing", "build has not been declared");
  return await readJson(path) as StoredRelease;
}

function normalizeReceipt(value: unknown, slug: string, sourceSha256: string, release: StoredRelease, game: StoredGame): GamesFactoryApkReceipt {
  if (!value || typeof value !== "object") invalid("APK qualification receipt must be an object");
  const receipt = value as Record<string, unknown>;
  const versionCode = Number(receipt.versionCode);
  if (
    receipt.schemaVersion !== 1 || receipt.kind !== "games-factory-debug-apk-host-qualification" ||
    receipt.game !== slug || receipt.sourceSha256 !== sourceSha256 ||
    receipt.artifactPath !== `${slug}/${sourceSha256}/android/app-debug.apk` ||
    typeof receipt.artifactSha256 !== "string" || !isSha256(receipt.artifactSha256) ||
    receipt.versionName !== release.version || versionCode !== release.versionCode ||
    typeof receipt.package !== "string" || !receipt.package ||
    (game.packageName !== undefined && receipt.package !== game.packageName) ||
    typeof receipt.qualifiedAt !== "string" || !Number.isFinite(Date.parse(receipt.qualifiedAt))
  ) {
    invalid("APK qualification receipt does not match the declared Games Factory build");
  }
  return { ...receipt, versionCode } as GamesFactoryApkReceipt;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function normalizePlayReceipt(
  value: unknown,
  slug: string,
  sourceSha256: string,
  release: StoredRelease,
  game: StoredGame,
): GamesFactoryPlayCandidateReceipt {
  const envelope = record(value);
  const build = record(envelope?.buildReceipt);
  const qualification = record(envelope?.qualification);
  const contract = record(qualification?.automationContract);
  const candidate = record(qualification?.candidate);
  const evidence = record(qualification?.evidence);
  const candidateReview = record(evidence?.candidateReview);
  const external = record(qualification?.external);
  const bootstrap = record(external?.playBootstrap);
  const allowedActions = Array.isArray(contract?.allowedActions) ? contract.allowedActions : [];
  const allowedTracks = Array.isArray(contract?.allowedTracks) ? contract.allowedTracks : [];
  const allowedStates = new Set([
    "CANDIDATE_QUALIFIED", "INTERNAL_DRAFT_PREPARED", "INTERNAL_QUALIFIED",
    "CLOSED_TEST_PREPARED", "CLOSED_TEST_STARTED",
  ]);
  const versionCode = Number(build?.versionCode);
  const targetSdk = Number(build?.targetSdk);
  const qualificationSha256 = createHash("sha256").update(JSON.stringify(qualification ?? null)).digest("hex");
  const artifactPath = typeof build?.artifact === "string" ? build.artifact.replaceAll("\\", "/") : "";
  if (
    envelope?.schemaVersion !== 1 || envelope.kind !== "games-factory-google-play-candidate" ||
    envelope.qualificationSha256 !== qualificationSha256 ||
    build?.schemaVersion !== 1 || build.kind !== "games-factory-inspected-android-release-build" ||
    build.game !== slug || build.sourceSha256 !== sourceSha256 ||
    !artifactPath.endsWith(`/${slug}/${sourceSha256}/android-bundle/app-release.aab`) ||
    typeof build.artifactSha256 !== "string" || !isSha256(build.artifactSha256) ||
    build.package !== game.packageName || build.versionName !== release.version || versionCode !== release.versionCode ||
    typeof build.contractSha256 !== "string" || !isSha256(build.contractSha256) ||
    typeof build.uploadCertificateSha256 !== "string" || !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(build.uploadCertificateSha256) ||
    !Number.isSafeInteger(targetSdk) || targetSdk < 35 || build.pageAlignment !== "PAGE_ALIGNMENT_16K" ||
    build.elfLoadAlignment16K !== true || build.debuggable !== false ||
    typeof build.builtAt !== "string" || !Number.isFinite(Date.parse(build.builtAt)) ||
    qualification?.schemaVersion !== 2 || qualification.game !== slug ||
    qualification.versionName !== release.version || qualification.versionCode !== release.versionCode ||
    typeof qualification.state !== "string" || !allowedStates.has(qualification.state) ||
    contract?.active !== true || contract.package !== game.packageName || contract.authorizedThrough !== "CLOSED_TEST_STARTED" ||
    !allowedActions.includes("start_closed_test") || !allowedTracks.includes("alpha") ||
    typeof contract.testerGroup !== "string" || !contract.testerGroup ||
    candidate?.sourceSha256 !== sourceSha256 || candidate.artifactSha256 !== build.artifactSha256 ||
    candidate.reproducible !== true || !isSha256(String(candidate.runtimeReceiptSha256 ?? "")) ||
    !isSha256(String(candidate.runtimeContractSha256 ?? "")) || !isSha256(String(candidateReview?.sha256 ?? "")) ||
    bootstrap?.status !== "recorded" || bootstrap.contractSha256 !== build.contractSha256 || bootstrap.appSigningStatus !== "active"
  ) {
    invalid("Play candidate receipt does not authorize this exact AAB for the alpha closed track");
  }
  return {
    schemaVersion: 1,
    kind: "games-factory-google-play-candidate",
    buildReceipt: { ...build, versionCode, targetSdk } as unknown as GamesFactoryAabReceipt,
    qualification,
    qualificationSha256,
  };
}

async function installBlob(dataRoot: string, upload: UploadedFile): Promise<string> {
  const destination = join(dataRoot, "blobs", "artifacts", "sha256", upload.sha256.slice(0, 2), upload.sha256);
  await mkdir(dirname(destination), { recursive: true });
  if (await exists(destination)) {
    if ((await stat(destination)).size !== upload.size || await sha256File(destination) !== upload.sha256) {
      throw new CatalogueError("conflict", "an existing content-addressed blob is corrupt");
    }
    await rm(upload.path, { force: true });
  } else {
    await rename(upload.path, destination);
  }
  return relativePath(dataRoot, destination);
}

function validStoredGame(value: unknown, slug: string): value is StoredGame {
  const item = value as Partial<StoredGame>;
  return item?.schemaVersion === 1 && item.slug === slug && typeof item.name === "string" &&
    typeof item.status === "string" && typeof item.updatedAt === "string";
}

function validStoredRelease(value: unknown, slug: string, sourceSha256: string): value is StoredRelease {
  const item = value as Partial<StoredRelease>;
  return item?.schemaVersion === 1 && item.game === slug && item.sourceSha256 === sourceSha256 &&
    typeof item.version === "string" && isSemver(item.version) && Number.isSafeInteger(item.versionCode) &&
    typeof item.builtAt === "string";
}

export async function createCatalogueStore(dataRoot: string): Promise<CatalogueStore> {
  await mkdir(join(dataRoot, "games"), { recursive: true });
  const stagingRoot = join(dataRoot, "staging");
  const trashRoot = join(dataRoot, "trash");
  await mkdir(stagingRoot, { recursive: true });
  await mkdir(trashRoot, { recursive: true });
  for (const entry of await readdir(stagingRoot, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.startsWith("upload-")) await rm(join(stagingRoot, entry.name), { force: true });
  }
  for (const entry of await readdir(trashRoot, { withFileTypes: true })) {
    if (entry.isDirectory()) await rm(join(trashRoot, entry.name), { recursive: true, force: true });
  }
  let mutationTail: Promise<void> = Promise.resolve();
  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutationTail.then(operation, operation);
    mutationTail = result.then(() => {}, () => {});
    return result;
  };

  const catalogue = async (): Promise<Catalogue> => {
    const games: CatalogueGame[] = [];
    let gameEntries: Dirent[] = [];
    try {
      gameEntries = await readdir(join(dataRoot, "games"), { withFileTypes: true });
    } catch {}
    for (const gameEntry of gameEntries) {
      if (!gameEntry.isDirectory() || !isSlug(gameEntry.name)) continue;
      try {
        const storedGame = await readJson(join(dataRoot, "games", gameEntry.name, "game.json"));
        if (!validStoredGame(storedGame, gameEntry.name)) continue;
        const game: CatalogueGame = {
          slug: storedGame.slug,
          name: storedGame.name,
          status: storedGame.status,
          packageName: storedGame.packageName,
          issueUrl: storedGame.issueUrl,
          versions: [],
        };
        let buildEntries: Dirent[] = [];
        try {
          buildEntries = await readdir(join(dataRoot, "games", gameEntry.name, "builds"), { withFileTypes: true });
        } catch {}
        for (const buildEntry of buildEntries) {
          if (!buildEntry.isDirectory() || !isSha256(buildEntry.name)) continue;
          try {
            const directory = buildDirectory(dataRoot, gameEntry.name, buildEntry.name);
            const release = await readJson(join(directory, "release.json"));
            if (!validStoredRelease(release, gameEntry.name, buildEntry.name)) continue;
            let web: StoredWebArtifact | undefined;
            let apk: StoredApkArtifact | undefined;
            let playArtifact: StoredPlayArtifact | undefined;
            let playPublication: PlayPublication | undefined;
            try {
              const candidate = await readJson(join(directory, "web.json")) as StoredWebArtifact;
              await existingRegularFileInside(dataRoot, candidate.archivePath);
              await existingRegularFileInside(dataRoot, `${candidate.contentPath}/index.html`);
              web = candidate;
            } catch {}
            try {
              const candidate = await readJson(join(directory, "android-debug.json")) as StoredApkArtifact;
              await existingRegularFileInside(dataRoot, candidate.path);
              apk = candidate;
            } catch {}
            try {
              const candidate = await readJson(join(directory, "android-play.json")) as StoredPlayArtifact;
              await existingRegularFileInside(dataRoot, candidate.path);
              if (candidate.track === "alpha" && candidate.releaseStatus === "completed" && candidate.versionCode === release.versionCode) {
                playArtifact = candidate;
              }
            } catch {}
            try {
              const candidate = await readJson(join(directory, "play-publication.json")) as PlayPublication;
              if (candidate.schemaVersion === 1 && candidate.sourceSha256 === release.sourceSha256 && candidate.artifactSha256 === playArtifact?.sha256) {
                playPublication = candidate;
              }
            } catch {}
            if (!web && !apk && !playArtifact) continue;
            game.versions.push({
              id: release.sourceSha256,
              sourceSha256: release.sourceSha256,
              version: release.version,
              versionCode: release.versionCode,
              builtAt: release.builtAt,
              web,
              apk,
              playArtifact,
              playPublication,
              playEligible: Boolean(playArtifact),
            });
          } catch {
            // A malformed build cannot suppress other stored builds.
          }
        }
        game.versions = sortVersions(game.versions);
        const highestPlayVersionCode = Math.max(0, ...game.versions.flatMap((version) => version.playArtifact ? [version.versionCode] : []));
        for (const version of game.versions) {
          if (!version.playArtifact) {
            version.playEligible = false;
            version.playEligibilityReason = "A qualified signed Android App Bundle is required";
          } else if (version.versionCode < highestPlayVersionCode) {
            version.playEligible = false;
            version.playEligibilityReason = `A newer Play candidate (version code ${highestPlayVersionCode}) exists`;
          }
        }
        games.push(game);
      } catch {
        // A malformed game record is excluded from the public catalogue.
      }
    }
    games.sort((a, b) => a.name.localeCompare(b.name));
    return { games };
  };

  const assertReleaseCanSupersede = async (slug: string, sourceSha256: string, version: string): Promise<void> => {
    const game = (await catalogue()).games.find((candidate) => candidate.slug === slug);
    const finalized = game?.versions.find((candidate) =>
      candidate.sourceSha256 !== sourceSha256 && candidate.version === version && candidate.playArtifact,
    );
    if (finalized) {
      throw new CatalogueError("conflict", `version ${version} is finalized as a Google Play candidate and cannot be replaced`);
    }
  };

  const declareBuild = async (slug: string, sourceSha256: string, value: unknown): Promise<{ created: boolean }> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    const declaration = normalizeDeclaration(value);
    const gamePath = join(dataRoot, "games", slug, "game.json");
    let existingGame: StoredGame | undefined;
    if (await exists(gamePath)) {
      existingGame = await readJson(gamePath) as StoredGame;
      if (existingGame.packageName && declaration.game.packageName && existingGame.packageName !== declaration.game.packageName) {
        throw new CatalogueError("conflict", "the game package name cannot be changed");
      }
    }
    const releasePath = join(directory, "release.json");
    const created = !(await exists(releasePath));
    if (!created) {
      const current = await readJson(releasePath) as StoredRelease;
      if (current.version !== declaration.version || current.versionCode !== declaration.versionCode) {
        throw new CatalogueError("conflict", "the source SHA is already bound to another version identity");
      }
    }
    await assertReleaseCanSupersede(slug, sourceSha256, declaration.version);
    const now = new Date().toISOString();
    const game: StoredGame = {
      schemaVersion: 1,
      slug,
      ...declaration.game,
      packageName: declaration.game.packageName ?? existingGame?.packageName,
      updatedAt: now,
    };
    const release: StoredRelease = {
      schemaVersion: 1,
      game: slug,
      sourceSha256,
      version: declaration.version,
      versionCode: declaration.versionCode,
      builtAt: declaration.builtAt,
      updatedAt: now,
    };
    await atomicJson(gamePath, game);
    await atomicJson(releasePath, release);
    return { created };
  };

  const publishWeb = async (slug: string, sourceSha256: string, upload: UploadedFile): Promise<StoredWebArtifact> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    const release = await loadRelease(dataRoot, slug, sourceSha256);
    await assertReleaseCanSupersede(slug, sourceSha256, release.version);
    const manifestPath = join(directory, "web.json");
    if (await exists(manifestPath)) {
      const current = await readJson(manifestPath) as StoredWebArtifact;
      if (current.sha256 !== upload.sha256) throw new CatalogueError("conflict", "this build already has a different web artifact");
      await rm(upload.path, { force: true });
      await removeSupersededReleases(slug, sourceSha256, release.version);
      return current;
    }
    let metadata;
    try {
      validateWebArchive(upload.path);
      metadata = readWebVersion(upload.path);
    } catch (error) {
      invalid(error instanceof Error ? error.message : "web archive is invalid");
    }
    if (metadata.version !== release.version || metadata.versionCode !== release.versionCode) {
      invalid("web/version.json does not match the declared build");
    }
    let content: string;
    try {
      content = await extractWebArchive(upload.path, dataRoot, upload.sha256);
    } catch (error) {
      invalid(error instanceof Error ? error.message : "web archive extraction failed");
    }
    const archivePath = await installBlob(dataRoot, upload);
    const artifact: StoredWebArtifact = {
      sha256: upload.sha256,
      size: upload.size,
      archivePath,
      contentPath: relativePath(dataRoot, content),
      uploadedAt: new Date().toISOString(),
    };
    await atomicJson(manifestPath, artifact);
    await removeSupersededReleases(slug, sourceSha256, release.version);
    return artifact;
  };

  const publishApkReceipt = async (slug: string, sourceSha256: string, value: unknown): Promise<GamesFactoryApkReceipt> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    const release = await loadRelease(dataRoot, slug, sourceSha256);
    await assertReleaseCanSupersede(slug, sourceSha256, release.version);
    const gameValue = await readJson(join(dataRoot, "games", slug, "game.json"));
    if (!validStoredGame(gameValue, slug)) throw new CatalogueError("missing", "game metadata is missing");
    const receipt = normalizeReceipt(value, slug, sourceSha256, release, gameValue);
    const manifestPath = join(directory, "android-debug.json");
    if (await exists(manifestPath)) {
      const current = await readJson(manifestPath) as StoredApkArtifact;
      if (current.sha256 !== receipt.artifactSha256) {
        throw new CatalogueError("conflict", "this build already has a different APK artifact");
      }
    }
    await atomicJson(join(directory, "android-debug-receipt.json"), receipt);
    return receipt;
  };

  const publishApk = async (slug: string, sourceSha256: string, upload: UploadedFile): Promise<StoredApkArtifact> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    const release = await loadRelease(dataRoot, slug, sourceSha256);
    await assertReleaseCanSupersede(slug, sourceSha256, release.version);
    const receiptPath = join(directory, "android-debug-receipt.json");
    if (!(await exists(receiptPath))) throw new CatalogueError("missing", "upload the APK qualification receipt first");
    const receipt = await readJson(receiptPath) as GamesFactoryApkReceipt;
    if (receipt.artifactSha256 !== upload.sha256) invalid("APK checksum does not match its qualification receipt");
    const manifestPath = join(directory, "android-debug.json");
    if (await exists(manifestPath)) {
      const current = await readJson(manifestPath) as StoredApkArtifact;
      if (current.sha256 !== upload.sha256) throw new CatalogueError("conflict", "this build already has a different APK artifact");
      await rm(upload.path, { force: true });
      await removeSupersededReleases(slug, sourceSha256, release.version);
      return current;
    }
    const path = await installBlob(dataRoot, upload);
    const artifact: StoredApkArtifact = {
      sha256: upload.sha256,
      size: upload.size,
      path,
      filename: `${slug}-${receipt.versionName}-debug.apk`,
      packageName: receipt.package,
      uploadedAt: new Date().toISOString(),
    };
    await atomicJson(manifestPath, artifact);
    await removeSupersededReleases(slug, sourceSha256, release.version);
    return artifact;
  };

  const publishPlayReceipt = async (slug: string, sourceSha256: string, value: unknown): Promise<GamesFactoryPlayCandidateReceipt> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    const release = await loadRelease(dataRoot, slug, sourceSha256);
    await assertReleaseCanSupersede(slug, sourceSha256, release.version);
    const gameValue = await readJson(join(dataRoot, "games", slug, "game.json"));
    if (!validStoredGame(gameValue, slug)) throw new CatalogueError("missing", "game metadata is missing");
    const receipt = normalizePlayReceipt(value, slug, sourceSha256, release, gameValue);
    const manifestPath = join(directory, "android-play.json");
    if (await exists(manifestPath)) {
      const current = await readJson(manifestPath) as StoredPlayArtifact;
      if (current.sha256 !== receipt.buildReceipt.artifactSha256) {
        throw new CatalogueError("conflict", "this build already has a different Play artifact");
      }
    }
    await atomicJson(join(directory, "android-play-receipt.json"), receipt);
    return receipt;
  };

  const publishPlayArtifact = async (slug: string, sourceSha256: string, upload: UploadedFile): Promise<StoredPlayArtifact> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    const release = await loadRelease(dataRoot, slug, sourceSha256);
    await assertReleaseCanSupersede(slug, sourceSha256, release.version);
    const receiptPath = join(directory, "android-play-receipt.json");
    if (!(await exists(receiptPath))) throw new CatalogueError("missing", "upload the Play candidate receipt first");
    const receipt = await readJson(receiptPath) as GamesFactoryPlayCandidateReceipt;
    if (receipt.buildReceipt.artifactSha256 !== upload.sha256) invalid("AAB checksum does not match its Play candidate receipt");
    const manifestPath = join(directory, "android-play.json");
    if (await exists(manifestPath)) {
      const current = await readJson(manifestPath) as StoredPlayArtifact;
      if (current.sha256 !== upload.sha256) throw new CatalogueError("conflict", "this build already has a different Play artifact");
      await rm(upload.path, { force: true });
      await removeSupersededReleases(slug, sourceSha256, release.version);
      return current;
    }
    const occupiedVersionCode = (await catalogue()).games
      .flatMap((catalogueGame) => catalogueGame.versions)
      .find((version) => version.sourceSha256 !== sourceSha256 &&
        version.playArtifact?.packageName === receipt.buildReceipt.package &&
        version.playArtifact.versionCode === receipt.buildReceipt.versionCode);
    if (occupiedVersionCode) {
      throw new CatalogueError("conflict", "this package and version code are already bound to another Play candidate");
    }
    const qualification = receipt.qualification;
    const contract = qualification.automationContract as Record<string, unknown>;
    const path = await installBlob(dataRoot, upload);
    const artifact: StoredPlayArtifact = {
      sha256: upload.sha256,
      size: upload.size,
      path,
      filename: `${slug}-${receipt.buildReceipt.versionName}-release.aab`,
      packageName: receipt.buildReceipt.package,
      versionName: receipt.buildReceipt.versionName,
      versionCode: receipt.buildReceipt.versionCode,
      uploadCertificateSha256: receipt.buildReceipt.uploadCertificateSha256,
      contractSha256: receipt.buildReceipt.contractSha256,
      qualificationSha256: receipt.qualificationSha256,
      qualificationState: String(qualification.state),
      testerGroup: String(contract.testerGroup),
      track: "alpha",
      releaseStatus: "completed",
      uploadedAt: new Date().toISOString(),
    };
    await atomicJson(manifestPath, artifact);
    await removeSupersededReleases(slug, sourceSha256, release.version);
    return artifact;
  };

  const locatePlayPublication = async (id: string): Promise<{
    directory: string;
    publication: PlayPublication;
    artifact: StoredPlayArtifact;
  }> => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new CatalogueError("missing", "Play publication was not found");
    const gamesRoot = join(dataRoot, "games");
    for (const gameEntry of await readdir(gamesRoot, { withFileTypes: true })) {
      if (!gameEntry.isDirectory() || !isSlug(gameEntry.name)) continue;
      const buildsRoot = join(gamesRoot, gameEntry.name, "builds");
      let builds: Dirent[] = [];
      try { builds = await readdir(buildsRoot, { withFileTypes: true }); } catch {}
      for (const buildEntry of builds) {
        if (!buildEntry.isDirectory() || !isSha256(buildEntry.name)) continue;
        const directory = join(buildsRoot, buildEntry.name);
        try {
          const publication = await readJson(join(directory, "play-publication.json")) as PlayPublication;
          if (publication.id !== id) continue;
          const artifact = await readJson(join(directory, "android-play.json")) as StoredPlayArtifact;
          await existingRegularFileInside(dataRoot, artifact.path);
          return { directory, publication, artifact };
        } catch (error) {
          if (error instanceof CatalogueError) throw error;
        }
      }
    }
    throw new CatalogueError("missing", "Play publication was not found");
  };

  const requestPlayPublication = async (slug: string, sourceSha256: string): Promise<{ created: boolean; publication: PlayPublication }> => {
    const snapshot = await catalogue();
    const game = snapshot.games.find((candidate) => candidate.slug === slug);
    const version = game?.versions.find((candidate) => candidate.sourceSha256 === sourceSha256);
    if (!version) throw new CatalogueError("missing", "build was not found");
    if (!version.playArtifact || !version.playEligible) {
      throw new CatalogueError("invalid", version.playEligibilityReason ?? "build is not eligible for Google Play");
    }
    const packageBusy = snapshot.games.flatMap((catalogueGame) => catalogueGame.versions).find((candidate) =>
      candidate.sourceSha256 !== sourceSha256 && candidate.playArtifact?.packageName === version.playArtifact?.packageName &&
      (candidate.playPublication?.status === "queued" || candidate.playPublication?.status === "running"));
    if (packageBusy) throw new CatalogueError("conflict", "another publication for this package is already active");
    const path = join(buildDirectory(dataRoot, slug, sourceSha256), "play-publication.json");
    const now = new Date().toISOString();
    if (await exists(path)) {
      const current = await readJson(path) as PlayPublication;
      if (current.artifactSha256 !== version.playArtifact.sha256) {
        throw new CatalogueError("conflict", "publication is bound to a different Play artifact");
      }
      if (current.status !== "failed") return { created: false, publication: current };
      const retried: PlayPublication = {
        ...current,
        status: "queued",
        attempts: current.attempts + 1,
        requestedAt: now,
        startedAt: undefined,
        leaseExpiresAt: undefined,
        completedAt: undefined,
        error: undefined,
        events: [...(current.events ?? []), { at: now, status: "queued", detail: "retry requested" }],
      };
      await atomicJson(path, retried);
      return { created: false, publication: retried };
    }
    const publication: PlayPublication = {
      schemaVersion: 1,
      id: crypto.randomUUID(),
      status: "queued",
      attempts: 1,
      requestedAt: now,
      sourceSha256,
      artifactSha256: version.playArtifact.sha256,
      packageName: version.playArtifact.packageName,
      versionName: version.version,
      versionCode: version.versionCode,
      track: "alpha",
      releaseStatus: "completed",
      events: [{ at: now, status: "queued" }],
    };
    await atomicJson(path, publication);
    return { created: true, publication };
  };

  const claimPlayPublication = async (id: string): Promise<{ action: "publish" | "noop"; publication: PlayPublication; artifact: StoredPlayArtifact }> => {
    const located = await locatePlayPublication(id);
    const now = Date.now();
    if (located.publication.status === "succeeded" || (
      located.publication.status === "running" && Date.parse(located.publication.leaseExpiresAt ?? "") > now
    )) {
      return { action: "noop", publication: located.publication, artifact: located.artifact };
    }
    if (located.publication.status === "failed") throw new CatalogueError("conflict", "failed publication must be retried from the Catalogue");
    const running: PlayPublication = {
      ...located.publication,
      status: "running",
      startedAt: new Date(now).toISOString(),
      leaseExpiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
      error: undefined,
      events: [...(located.publication.events ?? []), { at: new Date(now).toISOString(), status: "running" }],
    };
    await atomicJson(join(located.directory, "play-publication.json"), running);
    return { action: "publish", publication: running, artifact: located.artifact };
  };

  const succeedPlayPublication = async (id: string, value: unknown): Promise<PlayPublication> => {
    const located = await locatePlayPublication(id);
    if (located.publication.status === "succeeded") return located.publication;
    const body = record(value);
    const observedVersionCodes = Array.isArray(body?.observedVersionCodes)
      ? body.observedVersionCodes.filter((item): item is string => typeof item === "string")
      : [];
    if (!observedVersionCodes.includes(String(located.publication.versionCode))) {
      invalid("Play readback does not contain the requested version code");
    }
    const succeeded: PlayPublication = {
      ...located.publication,
      status: "succeeded",
      completedAt: new Date().toISOString(),
      leaseExpiresAt: undefined,
      observedVersionCodes,
      error: undefined,
      events: [...(located.publication.events ?? []), { at: new Date().toISOString(), status: "succeeded", detail: `observed alpha version code ${located.publication.versionCode}` }],
    };
    await atomicJson(join(located.directory, "play-publication.json"), succeeded);
    return succeeded;
  };

  const failPlayPublication = async (id: string, value: unknown): Promise<PlayPublication> => {
    const located = await locatePlayPublication(id);
    if (located.publication.status === "succeeded") return located.publication;
    const body = record(value);
    const message = requiredText(body?.error, "error", 1000);
    const failed: PlayPublication = {
      ...located.publication,
      status: "failed",
      completedAt: new Date().toISOString(),
      leaseExpiresAt: undefined,
      error: message,
      events: [...(located.publication.events ?? []), { at: new Date().toISOString(), status: "failed", detail: message }],
    };
    await atomicJson(join(located.directory, "play-publication.json"), failed);
    return failed;
  };

  const removeBuild = async (slug: string, sourceSha256: string): Promise<boolean> => {
    const directory = buildDirectory(dataRoot, slug, sourceSha256);
    if (!(await exists(join(directory, "release.json")))) return false;
    let web: StoredWebArtifact | undefined;
    let apk: StoredApkArtifact | undefined;
    let playArtifact: StoredPlayArtifact | undefined;
    try { web = await readJson(join(directory, "web.json")) as StoredWebArtifact; } catch {}
    try { apk = await readJson(join(directory, "android-debug.json")) as StoredApkArtifact; } catch {}
    try { playArtifact = await readJson(join(directory, "android-play.json")) as StoredPlayArtifact; } catch {}
    if (playArtifact) {
      throw new CatalogueError("conflict", "a finalized Google Play candidate cannot be removed from the catalogue");
    }
    const trash = join(dataRoot, "trash", `${slug}-${sourceSha256}-${crypto.randomUUID()}`);
    await mkdir(dirname(trash), { recursive: true });
    await rename(directory, trash);
    const remaining = await catalogue();
    const referencedBlobs = new Set(remaining.games.flatMap((game) => game.versions.flatMap((version) => [
      ...(version.web ? [version.web.sha256] : []),
      ...(version.apk ? [version.apk.sha256] : []),
      ...(version.playArtifact ? [version.playArtifact.sha256] : []),
    ])));
    const referencedWeb = new Set(remaining.games.flatMap((game) => game.versions.flatMap((version) => version.web ? [version.web.sha256] : [])));
    if (web && !referencedBlobs.has(web.sha256)) {
      await rm(resolveInside(dataRoot, web.archivePath), { force: true });
    }
    if (web && !referencedWeb.has(web.sha256)) await rm(resolveInside(dataRoot, dirname(web.contentPath)), { recursive: true, force: true });
    if (apk && !referencedBlobs.has(apk.sha256)) await rm(resolveInside(dataRoot, apk.path), { force: true });
    await rm(trash, { recursive: true, force: true });
    return true;
  };

  const removeSupersededReleases = async (slug: string, sourceSha256: string, version: string): Promise<void> => {
    const game = (await catalogue()).games.find((candidate) => candidate.slug === slug);
    const superseded = game?.versions.filter((candidate) => candidate.sourceSha256 !== sourceSha256 && candidate.version === version) ?? [];
    for (const candidate of superseded) await removeBuild(slug, candidate.sourceSha256);
  };

  return {
    dataRoot,
    catalogue,
    declareBuild: (slug, sourceSha256, value) => exclusive(() => declareBuild(slug, sourceSha256, value)),
    publishWeb: (slug, sourceSha256, upload) => exclusive(() => publishWeb(slug, sourceSha256, upload)),
    publishApkReceipt: (slug, sourceSha256, value) => exclusive(() => publishApkReceipt(slug, sourceSha256, value)),
    publishApk: (slug, sourceSha256, upload) => exclusive(() => publishApk(slug, sourceSha256, upload)),
    publishPlayReceipt: (slug, sourceSha256, value) => exclusive(() => publishPlayReceipt(slug, sourceSha256, value)),
    publishPlayArtifact: (slug, sourceSha256, upload) => exclusive(() => publishPlayArtifact(slug, sourceSha256, upload)),
    requestPlayPublication: (slug, sourceSha256) => exclusive(() => requestPlayPublication(slug, sourceSha256)),
    readPlayPublication: async (id) => {
      const located = await locatePlayPublication(id);
      return { publication: located.publication, artifact: located.artifact };
    },
    claimPlayPublication: (id) => exclusive(() => claimPlayPublication(id)),
    succeedPlayPublication: (id, value) => exclusive(() => succeedPlayPublication(id, value)),
    failPlayPublication: (id, value) => exclusive(() => failPlayPublication(id, value)),
    removeBuild: (slug, sourceSha256) => exclusive(() => removeBuild(slug, sourceSha256)),
    resolveStoredFile: (path: string) => existingRegularFileInside(dataRoot, path),
  };
}
