import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

export async function sha256File(path: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(path).stream().getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
  }
  return hash.digest("hex");
}

async function collectRegularFiles(root: string, directory: string, files: string[]): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error(`symbolic link is not allowed: ${path}`);
    if (info.isDirectory()) {
      await collectRegularFiles(root, path, files);
    } else if (info.isFile()) {
      files.push(relative(root, path).split("\\").join("/"));
    } else {
      throw new Error(`special file is not allowed: ${path}`);
    }
  }
}

export async function treeSha256(root: string): Promise<string> {
  const files: string[] = [];
  await collectRegularFiles(root, root, files);
  files.sort();
  const tree = createHash("sha256");
  for (const file of files) {
    tree.update(file);
    tree.update("\0");
    tree.update(await sha256File(join(root, file)));
    tree.update("\n");
  }
  return tree.digest("hex");
}
