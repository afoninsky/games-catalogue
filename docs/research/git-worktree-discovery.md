# Git worktree discovery from Bun/TypeScript

## Decision summary

Implementation decision (2026-09-09): retain the Git CLI already present in the
runtime image and use `git worktree list --porcelain -z --expire=now`. The
library investigation below is retained as background, but its original
no-shell recommendation was superseded in favor of the simpler existing
dependency.

[`@scolladon/tsgit`](https://github.com/scolladon/tsgit) provides the required no-shell interface. Its structured `repo.worktree.list()` result includes the registered path, administrative ID, full HEAD, branch or detached state, lock state, and prunable state. Its implementation reads linked-worktree administrative data from the common Git directory and reports a missing external directory as prunable without needing to open that directory ([worktree command](https://github.com/scolladon/tsgit/blob/main/src/application/commands/worktree.ts), [list implementation](https://github.com/scolladon/tsgit/blob/main/src/application/primitives/list-worktrees.ts)). It is pure TypeScript with no runtime dependencies and declares Bun support ([package metadata](https://github.com/scolladon/tsgit/blob/main/package.json), [project documentation](https://github.com/scolladon/tsgit)).

A local acceptance probe on 2026-09-09 used the catalogue's exact Bun 1.3.14 runtime and `@scolladon/tsgit` 3.6.0. With a linked worktree directory moved away from its registered path, `repo.worktree.list()` still returned its original path, administrative ID, HEAD, branch, and structured prunable reason. A second probe enumerated the real Games Factory worktrees and used `repo.readFileAt(head, path)` to read `vault-expedition`'s committed `game.yaml` directly from the shared object database. The decisive probe ran as the non-root `bun` user in an ephemeral `oven/bun:1.3.14-debian` container with only the main repository mounted read-only and no Git executable: the library still returned the inaccessible worktree's path, ID, branch, and HEAD and read its committed manifest.

Original library recommendation:

1. Use pinned `@scolladon/tsgit` behind a small repository module and remove the runtime Git CLI after migrating the other reads in `src/git.ts`.
2. Keep canonical Git only as a development/test oracle for parity fixtures; do not ship a dormant CLI fallback in the production image.
3. Treat the package's age as the main risk: it was first published in May 2026. Pin the exact version and cover worktree, ref, config, and changelog behavior with repository fixtures before removing Git from the image.
4. Do not add `simple-git`: it adds a wrapper dependency without removing Git from the image.

Do not use "prunable" as a synonym for "unavailable". A missing but locked worktree is deliberately not prunable. Availability should be a separate `stat`/read check against the container-mapped path.

## Library comparison

| Candidate | Maintained | Enumerates linked worktrees without Git CLI | Required metadata | Operational fit |
| --- | --- | --- | --- | --- |
| [`@scolladon/tsgit`](https://github.com/scolladon/tsgit) | Yes; 3.6.0 was published in August 2026 | Yes | Structured path, admin ID, HEAD, branch/detached, bare, locked and prunable fields | Best functional fit. Pure TypeScript, zero runtime dependencies, documented Bun support, and locally verified under Bun 1.3.14 with a missing linked directory. Its short publication history requires an exact pin and parity tests. |
| [`es-git`](https://github.com/toss/es-git) | Yes; 0.7.0 is current | Partially | Path, validity, prunability and lock reason; no per-worktree HEAD/branch API | Strongest no-shell/Bun candidate. It uses napi-rs/Node-API and publishes Linux glibc/musl targets ([package configuration](https://github.com/toss/es-git/blob/main/package.json), [Rust dependencies](https://github.com/toss/es-git/blob/main/Cargo.toml)). Bun says most Node-API extensions work, but not all ([Bun compatibility](https://bun.sh/docs/runtime/node-api)). Even if runtime-compatible, the missing HEAD/branch API is a functional blocker. |
| [`isomorphic-git`](https://github.com/isomorphic-git/isomorphic-git) | Yes; releases are current | No | No worktree API appears in its [documented command surface](https://github.com/isomorphic-git/isomorphic-git/blob/main/README.md#supported-git-commands) | Pure JS and Bun-friendly, but cannot satisfy discovery. Implementing the missing behavior on its internals would be custom Git metadata parsing, not supported library functionality. |
| [`nodegit`](https://github.com/nodegit/nodegit) and maintained forks such as [`@swimlane/nodegit`](https://www.npmjs.com/package/@swimlane/nodegit) | Upstream has an active alpha line; the Swimlane fork has recent 2.x releases | Yes, through bundled libgit2/native bindings | Upstream generated docs expose the needed composition, except a porcelain-style prune reason | `Worktree.list/lookup/path/isLocked/isPrunable` plus `Repository.headForWorktree/headDetachedForWorktree` is a near-complete functional match ([worktree](https://www.nodegit.org/api/worktree/), [repository](https://www.nodegit.org/api/repository/)). However, these packages use NAN/V8 native bindings rather than Node-API ([upstream package](https://github.com/nodegit/nodegit/blob/master/package.json)); Bun documents native compatibility around Node-API. This is not a credible production Bun choice without maintaining/testing an ABI-specific integration. |
| [`simple-git`](https://github.com/steveukx/git-js) | Yes; releases are current | No | Yes, only by passing the Git command through `raw()` and parsing it | Its own README says Git is a [system dependency](https://github.com/steveukx/git-js#system-dependencies) and `raw()` executes arbitrary arguments supported by the Git binary ([API](https://github.com/steveukx/git-js#complex-requests)). It does not meet the image-dependency goal. |
| Direct Bun FFI to libgit2 | libgit2 itself is actively maintained | Yes | Yes | Not a stronger library option: it creates custom native bindings and still requires shipping/building libgit2. More maintenance than NodeGit for this small read-only feature. |
| Directly parse `.git/worktrees/*` in TypeScript | N/A | Yes | Mostly | Small at first, but relies on repository internals, must handle relative worktrees, ref backends and future layout changes. Git explicitly advises using Git commands rather than reading `$GIT_DIR` directly for worktree refs ([Git worktree refs](https://git-scm.com/docs/git-worktree#_refs)). Not recommended where a stable interface exists. |

### What the libraries can retrieve

`@scolladon/tsgit` exposes `repo.worktree.list()` as a structured read. Each entry includes `id`, `path`, `head`, `branch`, `detached`, `bare`, `locked`, `prunable`, and `main` as applicable ([types and command](https://github.com/scolladon/tsgit/blob/main/src/application/commands/worktree.ts)). The implementation derives linked entries from `<commonDir>/worktrees/<id>`, resolves each worktree's HEAD through its administrative context, and probes the registered `gitdir` only to determine prunability ([implementation](https://github.com/scolladon/tsgit/blob/main/src/application/primitives/list-worktrees.ts)). It therefore retains identity and revision metadata when that external path is unavailable. `repo.readFileAt()` can read a committed manifest from the worktree HEAD without opening its directory ([implementation](https://github.com/scolladon/tsgit/blob/main/src/application/commands/read-file-at.ts)).

`es-git` exposes `repo.worktrees(): string[]`, `findWorktree(name)`, and then `path()`, `validate()`, `isLocked()` (including an optional reason), and `isPrunable()` ([implementation and generated API docs](https://github.com/toss/es-git/blob/main/src/worktree.rs)). Its declaration surface has no `headForWorktree` equivalent ([TypeScript declarations](https://github.com/toss/es-git/blob/main/index.d.ts)). `openRepositoryFromWorktree()` exists, but it opens that worktree as a repository rather than reading its HEAD through the accessible main repository ([implementation](https://github.com/toss/es-git/blob/main/src/repository.rs#L3584-L3604)); it therefore cannot supply HEAD/branch when the linked directory is absent.

NodeGit exposes the libgit2 worktree APIs as follows:

- `Worktree.list(repo)` returns registered linked-worktree names; `Worktree.lookup(repo, name)` opens the registration; `worktree.path()` returns its registered filesystem path; `isLocked()`, `isPrunable()` and `validate()` expose state ([NodeGit Worktree API](https://www.nodegit.org/api/worktree/)).
- `repo.headForWorktree(name)` returns that worktree's `Reference`, while `headDetachedForWorktree(name)` distinguishes a detached HEAD ([NodeGit Repository API](https://www.nodegit.org/api/repository/)). The reference exposes its full name/symbolic target and OID target ([NodeGit Reference API](https://www.nodegit.org/api/reference/)).
- Underneath, libgit2 documents `git_worktree_path`, `git_worktree_validate`, and `git_worktree_is_prunable` ([worktree header](https://github.com/libgit2/libgit2/blob/main/include/git2/worktree.h)), plus `git_repository_head_for_worktree` and `git_repository_head_detached_for_worktree` ([repository header](https://github.com/libgit2/libgit2/blob/main/include/git2/repository.h)). These APIs are the native capability a Bun-compatible binding would need to expose.

The APIs are sufficient for path, HEAD OID, branch/detached state, lock state, and a validity/prunability signal. They do not expose the same structured prunable reason that Git porcelain prints. More importantly, a locked missing worktree reports locked/not-prunable; the application must still test whether the translated directory can be read.

## Missing or unmounted worktrees

Git keeps each linked worktree's private administrative data under the main repository's `$GIT_DIR/worktrees/<id>` ([repository layout](https://git-scm.com/docs/gitrepository-layout#Documentation/gitrepository-layout.txt-worktreesltidgt)). Consequently, both libgit2 and `git worktree list` can report the registered path and HEAD while the linked directory itself is absent. Git's porcelain example explicitly shows a prunable worktree together with its path, full HEAD, detached/branch state, and reason ([porcelain format](https://git-scm.com/docs/git-worktree#_porcelain_format)).

Two states must be modeled separately:

- **Registered:** present in Git's worktree registry.
- **Accessible:** the registered host path maps to a mounted container path whose manifest/artifacts can be read.

`locked` and `prunable` are Git lifecycle annotations, not accessibility. Git documents locking specifically for worktrees on removable or intermittently unavailable storage, and a lock prevents pruning ([worktree lock](https://git-scm.com/docs/git-worktree#Documentation/git-worktree.txt-lock)).

Git registration contains no Games Factory binding, game slug, release version, or artifact inventory. `@scolladon/tsgit` can read committed files from the registered HEAD, but the current `.gf/worktree-game` binding is ignored and exists only inside the external directory. If an inaccessible worktree has never been scanned, the catalogue therefore cannot reliably select the relevant game from Git alone.

A grey unavailable release can be shown when identity/version metadata is available outside that directory, for example:

- a persisted last-known-good catalogue record, keyed by repository/worktree identity; or
- an explicit game/worktree registry stored in the accessible primary repository.

The preferred contract is to mirror the game binding into a small file under the worktree's accessible administrative directory when `./tool/gf worktree bind` runs. The catalogue can then use the administrative ID returned by `repo.worktree.list()`, read the binding, and load the committed `game.yaml`, `pubspec.yaml`, or release state through `repo.readFileAt()`. Last-known verified artifact metadata may be retained separately for display, but must never authorize serving a file while the mapped worktree directory is inaccessible.

Without an administrative binding or a persisted prior record, the honest UI is an unavailable-worktree diagnostic rather than an invented release page. An unavailable release must keep download/play actions disabled and state that the source worktree is registered but not mounted/readable.

## Git CLI contingency contract

If the pinned library fails its repository parity tests or a future repository format it cannot read, the fallback is:

```text
git worktree list --porcelain -z --expire=now
```

The official contract guarantees that:

- porcelain output is stable across Git versions and user configuration;
- `-z` NUL-terminates fields so paths and reasons containing newlines are unambiguous;
- each record starts with `worktree`; it may include full `HEAD`, `branch` or `detached`, `bare`, `locked [reason]`, and `prunable [reason]` fields;
- the main worktree is listed first, followed by linked worktrees ([Git worktree documentation](https://git-scm.com/docs/git-worktree#_list_output_format)).

Pass `--expire=now` for discovery. `list --expire <time>` only annotates missing registrations older than the supplied time; Git's normal worktree-prune grace period is three months ([option](https://git-scm.com/docs/git-worktree#Documentation/git-worktree.txt---expirelttimegt), [default](https://git-scm.com/docs/git-config#Documentation/git-config.txt-gcworktreePruneExpire)). Without `--expire=now`, a newly unmounted directory can remain registered without a `prunable` annotation.

Even with `--expire=now`, independently compute `accessible`: a locked missing worktree is intentionally protected and will not be prunable. Unknown porcelain fields should be ignored for forward compatibility, while the required `worktree` field and record boundaries should be validated.

## Acceptance gate for `@scolladon/tsgit`

Before adding the production dependency and removing Git from the image:

1. Run the library under Bun in the multi-stage image as its non-root runtime user.
2. Verify normal, detached, locked, missing, and mapped linked worktrees against canonical Git fixtures.
3. Port every current `src/git.ts` read: remote origin, current branch, revision resolution, commit validation, and game-scoped changelog. Worktree discovery alone is insufficient because leaving those calls in place would retain the Git executable dependency.
4. Verify that `repo.readFileAt()` can load the bound game's committed metadata from an inaccessible worktree HEAD.
5. Confirm the final image contains no Git executable and record image size and startup-memory changes.

Failure of the functional parity checks justifies the documented Git CLI contingency. Package age alone warrants pinning and tests, not rejecting an implementation that passed the required Bun/worktree probe.

## Secondary acceptance spike for `es-git`

If `es-git` adds per-worktree HEAD support, run a spike in the production multi-stage Docker build, not only on the host:

1. Install with Bun in the dependency stage without preinstalling Git or compiler packages.
2. Import the addon under Bun as the non-root runtime user.
3. Create a fixture with normal, detached, locked, and deleted/unmounted linked worktrees.
4. From the main repository only, verify path, full HEAD OID, branch/detached state, lock status, and application-level `accessible` for every fixture. Do not accept a design that calls `openRepositoryFromWorktree`, because that loses the inaccessible-directory case.
5. Verify the final image has no `git` executable and compare image size/startup memory with the current image.

Failure of any of steps 1–4 is enough to choose the Git CLI fallback; this feature is too small to justify maintaining custom native bindings or Git repository-layout parsing.
