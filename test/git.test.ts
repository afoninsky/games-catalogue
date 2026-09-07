import { describe, expect, test } from "bun:test";
import { githubRepositoryUrl } from "../src/git.ts";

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
