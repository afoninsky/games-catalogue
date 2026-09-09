import { describe, expect, test } from "bun:test";
import { githubRepositoryUrl, parseWorktreeList } from "../src/git.ts";

describe("Git origin conversion", () => {
  test.each([
    ["git@github.com:afoninsky/game-factory.git", "https://github.com/afoninsky/game-factory"],
    ["ssh://git@github.com/afoninsky/game-factory.git", "https://github.com/afoninsky/game-factory"],
    ["https://github.com/afoninsky/game-factory.git", "https://github.com/afoninsky/game-factory"],
  ])("converts %s", (origin, expected) => {
    expect(githubRepositoryUrl(origin)).toBe(expected);
  });

  test("does not invent an issue URL for another forge", () => {
    expect(githubRepositoryUrl("git@gitlab.com:team/game.git")).toBeUndefined();
  });
});

describe("Git worktree porcelain parsing", () => {
  test("parses branches, detached heads, and unavailable registrations", () => {
    const output = [
      "worktree /repo", "HEAD " + "a".repeat(40), "branch refs/heads/main", "",
      "worktree /host/worktrees/game one", "HEAD " + "b".repeat(40), "detached", "locked removable disk", "prunable gitdir file points to non-existent location", "",
    ].join("\0");

    expect(parseWorktreeList(output)).toEqual([{
      path: "/repo",
      head: "a".repeat(40),
      branch: "main",
      detached: false,
      bare: false,
    }, {
      path: "/host/worktrees/game one",
      head: "b".repeat(40),
      detached: true,
      bare: false,
      locked: "removable disk",
      prunable: "gitdir file points to non-existent location",
    }]);
  });
});
