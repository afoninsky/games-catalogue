import type { ChangeEntry } from "./model.ts";

function runGit(repoRoot: string, args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repoRoot, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString().trim() || `git ${args[0]} failed`);
  }
  return result.stdout.toString().trim();
}

export function githubRepositoryUrl(origin: string): string | undefined {
  const trimmed = origin.trim();
  let host = "";
  let path = "";
  const scp = trimmed.match(/^(?:[^@]+@)?([^:]+):(.+)$/);
  if (scp && !trimmed.includes("://")) {
    host = scp[1] ?? "";
    path = scp[2] ?? "";
  } else {
    try {
      const url = new URL(trimmed);
      host = url.hostname;
      path = url.pathname.replace(/^\//, "");
    } catch {
      return undefined;
    }
  }
  if (host.toLowerCase() !== "github.com") return undefined;
  path = path.replace(/\.git$/, "").replace(/\/$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)) return undefined;
  return `https://github.com/${path}`;
}

export function issueUrlFromOrigin(repoRoot: string): string | undefined {
  try {
    const origin = runGit(repoRoot, ["config", "--get", "remote.origin.url"]);
    const repository = githubRepositoryUrl(origin);
    return repository ? `${repository}/issues/new` : undefined;
  } catch {
    return undefined;
  }
}

export function repositoryBranch(repoRoot: string): string | undefined {
  try {
    return runGit(repoRoot, ["branch", "--show-current"]) || undefined;
  } catch {
    return undefined;
  }
}

export function repositoryHead(repoRoot: string, revision = "HEAD"): string | undefined {
  try {
    const head = runGit(repoRoot, ["rev-parse", revision]);
    return /^[0-9a-f]{40}$/.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

export function isCommit(repoRoot: string, commit: string): boolean {
  if (!/^[0-9a-f]{40}$/.test(commit)) return false;
  try {
    runGit(repoRoot, ["cat-file", "-e", `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export function changelog(
  repoRoot: string,
  game: string,
  selectedCommit: string,
  previousCommit?: string,
): ChangeEntry[] {
  if (!isCommit(repoRoot, selectedCommit)) return [];
  const range = previousCommit && isCommit(repoRoot, previousCommit)
    ? `${previousCommit}..${selectedCommit}`
    : selectedCommit;
  let output: string;
  try {
    output = runGit(repoRoot, [
      "log",
      "--max-count=30",
      "--format=%H%x1f%s%x1f%an%x1f%aI%x1e",
      range,
      "--",
      `games/${game}`,
    ]);
  } catch {
    return [];
  }
  if (!output) return [];
  return output
    .split("\u001e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [hash = "", subject = "", author = "", date = ""] = record.split("\u001f");
      return { hash, subject, author, date };
    });
}
