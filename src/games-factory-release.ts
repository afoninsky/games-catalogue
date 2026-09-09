import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { sha256File } from "./integrity.ts";
import type { BuildDeclaration, GamesFactoryApkReceipt } from "./model.ts";
import { isSha256, isSlug } from "./paths.ts";
import { readWebVersion, validateWebArchive } from "./web-artifact.ts";

export interface PreparedArtifact {
  path: string;
  sha256: string;
  size: number;
}

export interface PreparedRelease {
  directory: string;
  repository: string;
  game: string;
  sourceSha256: string;
  version: string;
  versionCode: number;
  builtAt: string;
  declaration: BuildDeclaration;
  web?: PreparedArtifact;
  apk?: PreparedArtifact & { receipt: GamesFactoryApkReceipt };
}

export class ReleaseValidationError extends Error {
  readonly code = "E_RELEASE_INVALID";
}

function invalid(message: string): never {
  throw new ReleaseValidationError(message);
}

function scalar(manifest: string, key: string): string {
  const matches = manifest.split(/\r?\n/).flatMap((line) => {
    const match = line.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`));
    return match?.[1] === undefined ? [] : [match[1]];
  });
  if (matches.length !== 1 || !matches[0]) invalid(`game.yaml must contain exactly one ${key}`);
  const value = matches[0].trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

async function optionalFile(root: string, relativePath: string): Promise<string | undefined> {
  const candidate = join(root, relativePath);
  if (!(await Bun.file(candidate).exists())) return undefined;
  const [rootPath, filePath, info] = await Promise.all([realpath(root), realpath(candidate), stat(candidate)]);
  const relation = relative(rootPath, filePath);
  if (!info.isFile() || relation === ".." || relation.startsWith(`..${sep}`) || relation.startsWith(sep)) {
    invalid(`${relativePath} must be a regular file inside the release directory`);
  }
  return filePath;
}

async function verifySidecar(path: string, actual: string): Promise<void> {
  const sidecar = `${path}.sha256`;
  if (!(await Bun.file(sidecar).exists())) return;
  const expected = (await readFile(sidecar, "utf8")).trim().split(/\s+/)[0] ?? "";
  if (expected !== actual) invalid(`${basename(sidecar)} does not match ${basename(path)}`);
}

function apkReceipt(value: unknown): GamesFactoryApkReceipt {
  if (!value || typeof value !== "object") invalid("APK qualification receipt is not an object");
  const receipt = value as Record<string, unknown>;
  if (receipt.schemaVersion !== 1 || receipt.kind !== "games-factory-debug-apk-host-qualification") {
    invalid("APK qualification receipt has an unsupported contract");
  }
  for (const key of ["game", "sourceSha256", "artifactSha256", "package", "versionName", "qualifiedAt"] as const) {
    if (typeof receipt[key] !== "string" || !receipt[key]) invalid(`APK qualification receipt ${key} is invalid`);
  }
  if (!Number.isSafeInteger(receipt.versionCode) || Number(receipt.versionCode) < 1) {
    invalid("APK qualification receipt versionCode is invalid");
  }
  if (!Number.isFinite(Date.parse(String(receipt.qualifiedAt)))) invalid("APK qualification receipt qualifiedAt is invalid");
  return receipt as unknown as GamesFactoryApkReceipt;
}

export async function loadGamesFactoryRelease(input: string): Promise<PreparedRelease> {
  const requested = resolve(input);
  const requestedInfo = await lstat(requested).catch(() => invalid(`release directory does not exist: ${input}`));
  if (!requestedInfo.isDirectory() || requestedInfo.isSymbolicLink()) invalid("release directory must be a real directory, not a symlink");
  const directory = await realpath(requested);
  const sourceSha256 = basename(directory);
  const game = basename(dirname(directory));
  const artifactRoot = dirname(dirname(directory));
  const dotGf = dirname(artifactRoot);
  const repository = dirname(dotGf);
  if (basename(artifactRoot) !== "artifacts" || basename(dotGf) !== ".gf" || !isSlug(game) || !isSha256(sourceSha256)) {
    invalid("release directory must match <repository>/.gf/artifacts/<game>/<source-sha256>");
  }
  if (directory !== join(repository, ".gf", "artifacts", game, sourceSha256)) {
    invalid("release directory is not in the canonical Games Factory artifact location");
  }

  const manifestPath = join(repository, "games", game, "game.yaml");
  const manifestInfo = await lstat(manifestPath).catch(() => invalid(`game manifest is missing: games/${game}/game.yaml`));
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) invalid("game manifest must be a regular file, not a symlink");
  const manifest = await readFile(manifestPath, "utf8");
  const name = scalar(manifest, "play_app_name");
  const status = scalar(manifest, "status");
  const packageName = scalar(manifest, "android_application_id");

  const webPath = await optionalFile(directory, "web/web-release.tar.gz");
  const apkPath = await optionalFile(directory, "android/app-debug.apk");
  if (!webPath && !apkPath) invalid("release directory contains neither a web archive nor a debug APK");

  let version: string | undefined;
  let versionCode: number | undefined;
  let builtAt = 0;
  let web: PreparedArtifact | undefined;
  let apk: PreparedRelease["apk"];

  if (webPath) {
    validateWebArchive(webPath);
    const metadata = readWebVersion(webPath);
    version = metadata.version;
    versionCode = metadata.versionCode;
    const [sha256, info] = await Promise.all([sha256File(webPath), stat(webPath)]);
    await verifySidecar(webPath, sha256);
    builtAt = info.mtimeMs;
    web = { path: webPath, sha256, size: info.size };
  }

  if (apkPath) {
    const receiptPath = await optionalFile(directory, "android/app-debug.apk.receipt.json");
    if (!receiptPath) invalid("qualified APK receipt is missing: android/app-debug.apk.receipt.json");
    let rawReceipt: unknown;
    try {
      rawReceipt = JSON.parse(await readFile(receiptPath, "utf8"));
    } catch {
      invalid("APK qualification receipt is not valid JSON");
    }
    const receipt = apkReceipt(rawReceipt);
    const [sha256, info] = await Promise.all([sha256File(apkPath), stat(apkPath)]);
    await verifySidecar(apkPath, sha256);
    if (receipt.game !== game || receipt.sourceSha256 !== sourceSha256) invalid("APK receipt does not match the release directory identity");
    if (receipt.artifactSha256 !== sha256) invalid("APK receipt checksum does not match app-debug.apk");
    if (receipt.package !== packageName) invalid("APK receipt package does not match game.yaml");
    if (version && (receipt.versionName !== version || receipt.versionCode !== versionCode)) {
      invalid("web and Android artifacts do not have the same version and build number");
    }
    version = receipt.versionName;
    versionCode = receipt.versionCode;
    builtAt = Math.max(builtAt, Date.parse(receipt.qualifiedAt));
    apk = { path: apkPath, sha256, size: info.size, receipt };
  }

  if (!version || versionCode === undefined || !Number.isFinite(builtAt)) invalid("release version metadata is incomplete");
  const builtAtIso = new Date(builtAt).toISOString();
  const declaration: BuildDeclaration = {
    schemaVersion: 1,
    version,
    versionCode,
    builtAt: builtAtIso,
    game: { name, status, packageName },
  };
  return { directory, repository, game, sourceSha256, version, versionCode, builtAt: builtAtIso, declaration, web, apk };
}
