import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { sha256File, treeSha256 } from "./integrity.ts";
import type { PublishedManifest } from "./model.ts";
import { isSemver, isSha256, isSlug, posixCataloguePath } from "./paths.ts";

interface Arguments {
  game: string;
  version: string;
  web: string;
  apk: string;
  repoRoot: string;
  catalogueRoot: string;
}

interface ReleaseState {
  game?: unknown;
  versionName?: unknown;
  versionCode?: unknown;
  candidate?: { gitCommit?: unknown };
}

function fail(message: string): never {
  throw new Error(message);
}

function parseArguments(argv: string[]): Arguments {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || !value) fail("usage: publish --game <slug> --version <semver> --web <web-release.tar.gz> --apk <app-debug.apk> [--repo <path>] [--catalogue-root <path>]");
    values.set(key, value);
  }
  const repoRoot = resolve(values.get("--repo") ?? join(import.meta.dir, "../.."));
  const catalogueRoot = resolve(values.get("--catalogue-root") ?? join(repoRoot, ".gf", "catalogue", "v1"));
  const game = values.get("--game") ?? "";
  const version = values.get("--version") ?? "";
  const web = resolve(values.get("--web") ?? "");
  const apk = resolve(values.get("--apk") ?? "");
  if (!isSlug(game)) fail("invalid game slug");
  if (!isSemver(version)) fail("invalid semantic version");
  if (!values.has("--web") || !values.has("--apk")) fail("--web and --apk are required");
  return { game, version, web, apk, repoRoot, catalogueRoot };
}

async function regularArtifactInsideRepo(repoRoot: string, path: string): Promise<void> {
  const [canonicalRoot, canonicalPath] = await Promise.all([realpath(repoRoot), realpath(path)]);
  const relation = relative(canonicalRoot, canonicalPath);
  if (relation === "" || relation === ".." || relation.startsWith(`..${sep}`) || relation.startsWith(".git" + sep)) {
    fail("artifact must be a file inside the repository and outside .git");
  }
  const info = await stat(canonicalPath);
  if (!info.isFile()) fail(`artifact is not a regular file: ${path}`);
}

async function verifySidecar(path: string, actualSha: string): Promise<void> {
  const sidecar = `${path}.sha256`;
  const line = (await readFile(sidecar, "utf8")).trim();
  const expected = line.split(/\s+/)[0];
  if (!expected || !isSha256(expected) || expected !== actualSha) fail(`checksum sidecar does not match ${basename(path)}`);
}

function spawn(command: string[]): string {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) fail(result.stderr.toString().trim() || `${command[0]} failed`);
  return result.stdout.toString();
}

async function validateWebArchive(path: string): Promise<void> {
  const entries = spawn(["tar", "-tzf", path]).split("\n").filter(Boolean);
  if (entries.length === 0) fail("web archive is empty");
  for (const entry of entries) {
    const normalized = entry.replace(/^\.\//, "");
    if (!(normalized === "web" || normalized === "web/" || normalized.startsWith("web/"))) fail(`web archive path is outside web/: ${entry}`);
    if (normalized.startsWith("/") || normalized.includes("\\") || normalized.split("/").includes("..")) fail(`web archive path is unsafe: ${entry}`);
  }
  for (const line of spawn(["tar", "-tvzf", path]).split("\n").filter(Boolean)) {
    if (line[0] !== "-" && line[0] !== "d") fail("web archive contains a link or special file");
  }
}

async function findAapt2(): Promise<string> {
  const roots = [process.env.ANDROID_HOME, "/opt/android-sdk"].filter((value): value is string => Boolean(value));
  for (const root of roots) {
    const buildTools = join(root, "build-tools");
    try {
      const versions = (await readdir(buildTools)).sort().reverse();
      for (const version of versions) {
        const candidate = join(buildTools, version, "aapt2");
        try {
          if ((await stat(candidate)).isFile()) return candidate;
        } catch {}
      }
    } catch {}
  }
  return fail("aapt2 was not found; install the pinned Android build tools before publishing an APK");
}

async function apkIdentity(apk: string): Promise<{ packageName: string; version: string; versionCode: number }> {
  const badging = spawn([await findAapt2(), "dump", "badging", apk]);
  const match = badging.match(/^package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'/m);
  if (!match?.[1] || !match[2] || !match[3]) fail("could not read APK package identity");
  return { packageName: match[1], versionCode: Number(match[2]), version: match[3] };
}

function assertCommit(repoRoot: string, commit: string): void {
  if (!/^[0-9a-f]{40}$/.test(commit)) fail("release state does not identify an immutable Git commit");
  const result = Bun.spawnSync(["git", "-C", repoRoot, "cat-file", "-e", `${commit}^{commit}`], { stdout: "ignore", stderr: "pipe", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  if (result.exitCode !== 0) fail("release commit is not present in the repository");
}

async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${crypto.randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644, flag: "wx" });
  await rename(temporary, path);
}

async function publish(args: Arguments): Promise<PublishedManifest> {
  await regularArtifactInsideRepo(args.repoRoot, args.web);
  await regularArtifactInsideRepo(args.repoRoot, args.apk);
  const gameYaml = Bun.YAML.parse(await Bun.file(join(args.repoRoot, "games", args.game, "game.yaml")).text()) as Record<string, unknown>;
  const releasePath = join(args.repoRoot, "games", args.game, "docs", "releases", args.version, "release-state.json");
  const release = JSON.parse(await Bun.file(releasePath).text()) as ReleaseState;
  const versionCode = Number(release.versionCode);
  const commit = typeof release.candidate?.gitCommit === "string" ? release.candidate.gitCommit : "";
  if (gameYaml.id !== args.game || release.game !== args.game || release.versionName !== args.version || !Number.isSafeInteger(versionCode) || versionCode < 1) fail("game manifest and release state do not match the requested version");
  assertCommit(args.repoRoot, commit);

  const [webSha, apkSha] = await Promise.all([sha256File(args.web), sha256File(args.apk)]);
  await Promise.all([verifySidecar(args.web, webSha), verifySidecar(args.apk, apkSha)]);
  await validateWebArchive(args.web);
  const identity = await apkIdentity(args.apk);
  if (identity.version !== args.version || identity.versionCode !== versionCode || identity.packageName !== gameYaml.android_application_id) {
    fail(`APK identity ${identity.packageName} ${identity.version}+${identity.versionCode} does not match release state`);
  }

  await mkdir(args.catalogueRoot, { recursive: true });
  const webRelative = posixCataloguePath("blobs", "web", webSha, "web");
  const webDestination = join(args.catalogueRoot, webRelative);
  if (!(await Bun.file(join(webDestination, "index.html")).exists())) {
    const staging = await mkdtemp(join(args.catalogueRoot, ".publish-"));
    try {
      spawn(["tar", "-xzf", args.web, "-C", staging, "--no-same-owner", "--no-same-permissions"]);
      for (const required of ["index.html", "flutter_bootstrap.js", "main.dart.js"]) {
        if (!(await Bun.file(join(staging, "web", required)).exists())) fail(`web archive is missing ${required}`);
      }
      await mkdir(dirname(webDestination), { recursive: true });
      await rename(join(staging, "web"), webDestination);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  const webTreeSha = await treeSha256(webDestination);

  const apkRelative = posixCataloguePath("blobs", "apk", `${apkSha}.apk`);
  const apkDestination = join(args.catalogueRoot, apkRelative);
  await mkdir(dirname(apkDestination), { recursive: true });
  if (!(await Bun.file(apkDestination).exists())) await copyFile(args.apk, apkDestination);
  if (await sha256File(apkDestination) !== apkSha) fail("existing catalogue APK blob is corrupt");
  const apkSize = (await stat(apkDestination)).size;

  const manifest: PublishedManifest = {
    schemaVersion: 1,
    game: args.game,
    version: args.version,
    android: { versionCode, packageName: identity.packageName },
    gitCommit: commit,
    publishedAt: new Date().toISOString(),
    web: { archiveSha256: webSha, treeSha256: webTreeSha, contentPath: webRelative },
    apk: { sha256: apkSha, size: apkSize, path: apkRelative, filename: `${args.game}-${args.version}.apk` },
  };
  const manifestPath = join(args.catalogueRoot, "games", args.game, args.version, "manifest.json");
  if (await Bun.file(manifestPath).exists()) {
    const existing = JSON.parse(await Bun.file(manifestPath).text()) as PublishedManifest;
    const identityFields = (item: PublishedManifest) => JSON.stringify({ ...item, publishedAt: undefined });
    if (identityFields(existing) !== identityFields(manifest)) fail("this semantic version is already bound to different artifacts");
    return existing;
  }
  await atomicJson(manifestPath, manifest);
  return manifest;
}

if (import.meta.main) {
  try {
    const manifest = await publish(parseArguments(process.argv.slice(2)));
    console.log(`published: ${manifest.game} ${manifest.version}`);
    console.log(`commit: ${manifest.gitCommit}`);
    console.log(`web: ${manifest.web.archiveSha256}`);
    console.log(`apk: ${manifest.apk.sha256}`);
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

export { parseArguments, publish };
