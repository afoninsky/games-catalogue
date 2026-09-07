import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const shaPattern = /^[0-9a-f]{64}$/;

export function isSlug(value: string): boolean {
  return slugPattern.test(value);
}

export function isSemver(value: string): boolean {
  if (!semverPattern.test(value)) return false;
  try {
    return Bun.semver.order(value, value) === 0;
  } catch {
    return false;
  }
}

export function isSha256(value: string): boolean {
  return shaPattern.test(value);
}

export function resolveInside(root: string, candidate: string): string {
  if (isAbsolute(candidate)) {
    throw new Error("catalogue paths must be relative");
  }
  const resolvedRoot = resolve(root);
  const resolved = resolve(resolvedRoot, candidate);
  const relation = relative(resolvedRoot, resolved);
  if (relation === "" || (!relation.startsWith(`..${sep}`) && relation !== ".." && !isAbsolute(relation))) {
    return resolved;
  }
  throw new Error("catalogue path escapes its root");
}

export async function existingRegularFileInside(root: string, candidate: string): Promise<string> {
  const resolved = resolveInside(root, candidate);
  const [canonicalRoot, canonicalFile, info] = await Promise.all([
    realpath(root),
    realpath(resolved),
    stat(resolved),
  ]);
  const relation = relative(canonicalRoot, canonicalFile);
  if (relation.startsWith(`..${sep}`) || relation === ".." || isAbsolute(relation) || !info.isFile()) {
    throw new Error("catalogue file is outside its root or is not regular");
  }
  return canonicalFile;
}

export function posixCataloguePath(...parts: string[]): string {
  return parts.join("/");
}
