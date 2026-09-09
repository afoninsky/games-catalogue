import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isSemver } from "./paths.ts";

export interface WebVersionMetadata {
  appName: string;
  version: string;
  versionCode: number;
}

function run(command: string[]): string {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString().trim() || `${command[0]} failed`);
  }
  return result.stdout.toString();
}

export function validateWebArchive(path: string): void {
  const entries = run(["tar", "-tzf", path]).split("\n").filter(Boolean);
  if (entries.length === 0) throw new Error("web archive is empty");
  if (entries.length > 20_000) throw new Error("web archive contains too many entries");
  for (const entry of entries) {
    const normalized = entry.replace(/^\.\//, "");
    if (!(normalized === "web" || normalized === "web/" || normalized.startsWith("web/"))) {
      throw new Error(`web archive path is outside web/: ${entry}`);
    }
    if (normalized.startsWith("/") || normalized.includes("\\") || normalized.split("/").includes("..")) {
      throw new Error(`web archive path is unsafe: ${entry}`);
    }
  }
  let expandedBytes = 0;
  for (const line of run(["tar", "-tvzf", path]).split("\n").filter(Boolean)) {
    if (line[0] !== "-" && line[0] !== "d") throw new Error("web archive contains a link or special file");
    const size = line.match(/^\S+\s+\S+\s+(\d+)\s+/)?.[1];
    if (!size) throw new Error("web archive listing is invalid");
    expandedBytes += Number(size);
    if (!Number.isSafeInteger(expandedBytes) || expandedBytes > 2 * 1024 * 1024 * 1024) {
      throw new Error("web archive expands beyond the 2 GiB limit");
    }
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
