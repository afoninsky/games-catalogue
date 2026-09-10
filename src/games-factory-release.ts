import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { sha256File } from "./integrity.ts";
import type {
  BuildDeclaration,
  GamesFactoryAabReceipt,
  GamesFactoryApkReceipt,
  GamesFactoryPlayCandidateReceipt,
} from "./model.ts";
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
  aab?: PreparedArtifact & { receipt: GamesFactoryPlayCandidateReceipt };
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

function object(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(message);
  return value as Record<string, unknown>;
}

function aabReceipt(value: unknown): GamesFactoryAabReceipt {
  const receipt = object(value, "AAB build receipt is not an object");
  if (receipt.schemaVersion !== 1 || receipt.kind !== "games-factory-inspected-android-release-build") {
    invalid("AAB build receipt has an unsupported contract");
  }
  for (const key of [
    "game", "sourceSha256", "artifact", "artifactSha256", "contractSha256", "package",
    "versionName", "uploadCertificateSha256", "builtAt",
  ] as const) {
    if (typeof receipt[key] !== "string" || !receipt[key]) invalid(`AAB build receipt ${key} is invalid`);
  }
  if (!Number.isSafeInteger(receipt.versionCode) || Number(receipt.versionCode) < 1) {
    invalid("AAB build receipt versionCode is invalid");
  }
  if (!Number.isSafeInteger(receipt.targetSdk) || Number(receipt.targetSdk) < 35) {
    invalid("AAB build receipt targetSdk is invalid");
  }
  if (receipt.pageAlignment !== "PAGE_ALIGNMENT_16K" || receipt.elfLoadAlignment16K !== true || receipt.debuggable !== false) {
    invalid("AAB is not a non-debuggable 16 KB-aligned release build");
  }
  if (!Number.isFinite(Date.parse(String(receipt.builtAt)))) invalid("AAB build receipt builtAt is invalid");
  if (!isSha256(String(receipt.artifactSha256)) || !isSha256(String(receipt.contractSha256))) {
    invalid("AAB build receipt digest is invalid");
  }
  return receipt as unknown as GamesFactoryAabReceipt;
}

function playCandidateReceipt(
  value: unknown,
  qualificationSha256: string,
  buildReceipt: GamesFactoryAabReceipt,
): GamesFactoryPlayCandidateReceipt {
  const state = object(value, "release qualification is not an object");
  const contract = object(state.automationContract, "release qualification automationContract is missing");
  const candidate = object(state.candidate, "release qualification candidate is missing");
  const evidence = object(state.evidence, "release qualification evidence is missing");
  const candidateReview = object(evidence.candidateReview, "release qualification candidate review is missing");
  const external = object(state.external, "release qualification external state is missing");
  const playBootstrap = object(external.playBootstrap, "release qualification Play bootstrap is missing");
  const allowedStates = new Set([
    "CANDIDATE_QUALIFIED", "INTERNAL_DRAFT_PREPARED", "INTERNAL_QUALIFIED",
    "CLOSED_TEST_PREPARED", "CLOSED_TEST_STARTED",
  ]);
  const allowedActions = Array.isArray(contract.allowedActions) ? contract.allowedActions : [];
  const allowedTracks = Array.isArray(contract.allowedTracks) ? contract.allowedTracks : [];
  if (
    state.schemaVersion !== 2 || state.game !== buildReceipt.game ||
    state.versionName !== buildReceipt.versionName || state.versionCode !== buildReceipt.versionCode ||
    typeof state.state !== "string" || !allowedStates.has(state.state) ||
    contract.active !== true || contract.package !== buildReceipt.package ||
    contract.authorizedThrough !== "CLOSED_TEST_STARTED" ||
    !allowedActions.includes("start_closed_test") || !allowedTracks.includes("alpha") ||
    candidate.sourceSha256 !== buildReceipt.sourceSha256 || candidate.artifactSha256 !== buildReceipt.artifactSha256 ||
    candidate.reproducible !== true || !isSha256(String(candidate.runtimeReceiptSha256 ?? "")) ||
    !isSha256(String(candidate.runtimeContractSha256 ?? "")) ||
    !isSha256(String(candidateReview.sha256 ?? "")) ||
    playBootstrap.status !== "recorded" || playBootstrap.contractSha256 !== buildReceipt.contractSha256 ||
    playBootstrap.appSigningStatus !== "active" ||
    typeof contract.testerGroup !== "string" || !contract.testerGroup
  ) {
    invalid("release qualification does not authorize this exact AAB for the alpha closed track");
  }
  return {
    schemaVersion: 1,
    kind: "games-factory-google-play-candidate",
    buildReceipt,
    qualification: state,
    qualificationSha256,
  };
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
  const aabPath = await optionalFile(directory, "android-bundle/app-release.aab");
  if (!webPath && !apkPath && !aabPath) invalid("release directory contains no supported artifact");

  let version: string | undefined;
  let versionCode: number | undefined;
  let builtAt = 0;
  let web: PreparedArtifact | undefined;
  let apk: PreparedRelease["apk"];
  let aab: PreparedRelease["aab"];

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

  if (aabPath) {
    const receiptPath = await optionalFile(directory, "android-bundle/app-release.aab.receipt.json");
    if (!receiptPath) invalid("signed AAB receipt is missing: android-bundle/app-release.aab.receipt.json");
    let rawReceipt: unknown;
    try {
      rawReceipt = JSON.parse(await readFile(receiptPath, "utf8"));
    } catch {
      invalid("AAB build receipt is not valid JSON");
    }
    const buildReceipt = aabReceipt(rawReceipt);
    const [sha256, info] = await Promise.all([sha256File(aabPath), stat(aabPath)]);
    await verifySidecar(aabPath, sha256);
    if (buildReceipt.game !== game || buildReceipt.sourceSha256 !== sourceSha256) {
      invalid("AAB build receipt does not match the release directory identity");
    }
    if (buildReceipt.artifactSha256 !== sha256) invalid("AAB build receipt checksum does not match app-release.aab");
    if (buildReceipt.package !== packageName) invalid("AAB build receipt package does not match game.yaml");
    if (version && (buildReceipt.versionName !== version || buildReceipt.versionCode !== versionCode)) {
      invalid("web, APK, and AAB artifacts do not have the same version and build number");
    }
    const qualificationPath = await optionalFile(repository, `games/${game}/docs/releases/${buildReceipt.versionName}/release-state.json`);
    if (!qualificationPath) invalid("release qualification is missing for the signed AAB");
    let rawQualification: unknown;
    try {
      rawQualification = JSON.parse(await readFile(qualificationPath, "utf8"));
    } catch {
      invalid("release qualification is not valid JSON");
    }
    const qualificationSha256 = createHash("sha256").update(JSON.stringify(rawQualification)).digest("hex");
    const receipt = playCandidateReceipt(rawQualification, qualificationSha256, buildReceipt);
    version = buildReceipt.versionName;
    versionCode = buildReceipt.versionCode;
    builtAt = Math.max(builtAt, Date.parse(buildReceipt.builtAt));
    aab = { path: aabPath, sha256, size: info.size, receipt };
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
  return { directory, repository, game, sourceSha256, version, versionCode, builtAt: builtAtIso, declaration, web, apk, aab };
}
