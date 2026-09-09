import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sha256File } from "./integrity.ts";
import { isSemver, isSha256 } from "./paths.ts";

export interface WebVersionMetadata {
  appName: string;
  version: string;
  versionCode: number;
}

const sidecarVerificationCache = new Map<string, { fingerprint: string; sha256: string }>();

async function artifactFingerprint(path: string): Promise<string> {
  const [artifact, sidecar] = await Promise.all([
    stat(path, { bigint: true }),
    stat(`${path}.sha256`, { bigint: true }),
  ]);
  return [artifact.dev, artifact.ino, artifact.size, artifact.mtimeNs, artifact.ctimeNs,
    sidecar.dev, sidecar.ino, sidecar.size, sidecar.mtimeNs, sidecar.ctimeNs].join(":");
}

function run(command: string[]): string {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString().trim() || `${command[0]} failed`);
  }
  return result.stdout.toString();
}

export async function verifyArtifactSidecar(path: string): Promise<string> {
  const fingerprint = await artifactFingerprint(path);
  const cached = sidecarVerificationCache.get(path);
  if (cached?.fingerprint === fingerprint) return cached.sha256;
  const actual = await sha256File(path);
  const expected = (await readFile(`${path}.sha256`, "utf8")).trim().split(/\s+/)[0];
  if (!expected || !isSha256(expected) || expected !== actual) {
    throw new Error("web archive checksum mismatch");
  }
  sidecarVerificationCache.set(path, { fingerprint, sha256: actual });
  return actual;
}

export function validateWebArchive(path: string): void {
  const entries = run(["tar", "-tzf", path]).split("\n").filter(Boolean);
  if (entries.length === 0) throw new Error("web archive is empty");
  for (const entry of entries) {
    const normalized = entry.replace(/^\.\//, "");
    if (!(normalized === "web" || normalized === "web/" || normalized.startsWith("web/"))) {
      throw new Error(`web archive path is outside web/: ${entry}`);
    }
    if (normalized.startsWith("/") || normalized.includes("\\") || normalized.split("/").includes("..")) {
      throw new Error(`web archive path is unsafe: ${entry}`);
    }
  }
  for (const line of run(["tar", "-tvzf", path]).split("\n").filter(Boolean)) {
    if (line[0] !== "-" && line[0] !== "d") throw new Error("web archive contains a link or special file");
  }
  for (const required of ["web/index.html", "web/flutter_bootstrap.js", "web/main.dart.js", "web/version.json"]) {
    if (!entries.includes(required)) throw new Error(`web archive is missing ${required}`);
  }
}

export function readWebVersion(path: string): WebVersionMetadata {
  const value = JSON.parse(run(["tar", "-xOf", path, "web/version.json"])) as Record<string, unknown>;
  const version = typeof value.version === "string" ? value.version : "";
  const versionCode = Number(value.build_number);
  const appName = typeof value.app_name === "string" ? value.app_name : "";
  if (!isSemver(version) || !Number.isSafeInteger(versionCode) || versionCode < 1 || !appName) {
    throw new Error("web version metadata is invalid");
  }
  return { appName, version, versionCode };
}

export async function extractWebArchive(path: string, runtimeRoot: string, sha256: string): Promise<string> {
  const destination = join(runtimeRoot, "blobs", "web", sha256, "web");
  if (await Bun.file(join(destination, "index.html")).exists()) return destination;
  await mkdir(runtimeRoot, { recursive: true });
  const staging = await mkdtemp(join(runtimeRoot, ".extract-"));
  try {
    run(["tar", "-xzf", path, "-C", staging, "--no-same-owner", "--no-same-permissions"]);
    for (const required of ["index.html", "flutter_bootstrap.js", "main.dart.js", "version.json"]) {
      if (!(await stat(join(staging, "web", required))).isFile()) {
        throw new Error(`extracted web build is missing ${required}`);
      }
    }
    await mkdir(dirname(destination), { recursive: true });
    await rename(join(staging, "web"), destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return destination;
}
