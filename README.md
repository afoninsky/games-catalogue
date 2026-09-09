# Games catalogue

The catalogue is an independent, read-only Bun web service for retained Games Factory
builds. It discovers games from `games/*/game.yaml`, discovers browser and debug
APK versions from verified artifacts in `.gf/artifacts`, and reads changelogs
directly from Git. Registered worktrees come from `git worktree list` rather
than directory-name conventions. Their host paths are translated from
`GF_WORKTREES_HOST_ROOT` to the read-only `GF_WORKTREES_ROOT` container mount.
Worktree-only games are eligible, and multiple builds of the same semantic
version remain separate release entries. A valid web build is enough to make a
version playable:
Google Play state, a release contract, and catalogue publication are not
required.

The filesystem gate is intentionally narrow. The service accepts
`.gf/artifacts/<game>/<source-sha>/web/web-release.tar.gz` only when its adjacent
`.sha256` sidecar is valid, its paths are safe, and its `web/version.json`
contains a valid SemVer and build number. It extracts accepted archives into
ephemeral runtime storage and never writes to the repository. The catalogue
reconciles Git and artifact metadata after each completed one-minute interval.
Unchanged inputs do not trigger artifact verification, so large APKs are not
repeatedly hashed.

Debug APKs are exposed directly from the same read-only repository or worktree
only when the checksum sidecar and Games Factory host-qualification receipt
match the artifact, game, source hash, package, SemVer, and build number. A
reachable worktree must contain `.gf/worktree-game` and the matching game
manifest before the catalogue considers it a source. `gf worktree bind` and
successful builds mirror display-only metadata into the shared Git directory.
If the worktree later becomes unreachable, its releases remain visible in gray
while play and download routes stay disabled.

The displayed version is SemVer (`0.1.2`). Android `versionCode` remains visible
as build detail and is verified during publication. Catalogue URLs use a stable
release identity so equal semantic versions from different worktrees remain
independently selectable. The Report a bug action is derived from the repository's GitHub
`origin` and links to its new-issue page. The collapsed Changes row keeps the
newest commit visible; expanding it shows only commits that touched the selected
game's `games/<slug>` directory. Releases are ordered by semantic version and
then by build time when versions match. Each build shows its timestamp in the
tester's local timezone. App icons come from
the repository's declared Play asset when present, then the Flutter web manifest;
a letter fallback is used when neither exists. The player toolbar can open the
bare game in a separate resizable window for viewport and device-size testing.

## Run locally

```sh
cd ~/projects/catalogue
bun install --frozen-lockfile
bun test
GF_REPO_ROOT=../games-factory GF_WORKTREES_ROOT=.. bun run start
```

The local default is <http://127.0.0.1:8080>. Set `HOST=0.0.0.0` only when the
service must be reachable from another machine.

## Optionally publish an immutable artifact pair

Publication is needed only to bind a browser build and APK to an immutable
release-state-backed version. A host-qualified debug APK in a bound worktree is
already downloadable without publication. Publication is an offline preparation
step and the only command that writes catalogue state. Both input artifacts must
live inside the repository, have valid `.sha256` sidecars, and match the selected
release state. APK identity is checked with the pinned Android `aapt2`; the web
archive receives the same strict safety and completeness checks as automatic
filesystem discovery.

```sh
bun run publish -- \
  --game program-pulse \
  --version 0.1.2 \
  --web /absolute/path/to/web-release.tar.gz \
  --apk /absolute/path/to/app-debug.apk \
  --repo /home/codex/projects/games-factory
```

Once a SemVer is published it cannot be rebound to different artifacts. A
broken or missing APK publication does not suppress a separately verified
filesystem web build; it only removes the APK download from that version.

## Run with Docker

From the repository root:

```sh
docker build -t games-catalogue .
docker run --rm --read-only --cap-drop ALL \
  --security-opt no-new-privileges \
  --tmpfs /tmp:size=2g,mode=1777 \
  -v /home/codex/projects/games-factory:/repo:ro \
  -v /home/codex/projects:/worktrees:ro \
  -e GF_WORKTREES_ROOT=/worktrees \
  -e GF_WORKTREES_HOST_ROOT=/home/codex/projects \
  -p 127.0.0.1:8080:8080 \
  games-catalogue
```

The container receives the whole repository as a read-only bind because Git
history is the changelog source. It exposes only allow-listed manifest fields
and files from verified web builds, APK manifests, and declared game icons; it
never serves the repository tree.

The temporary filesystem holds extracted browser builds. Its 2 GiB limit allows
multiple retained versions; a full temporary filesystem prevents additional
builds from appearing in the catalogue. Multiple worktrees that build the same
application version remain separate release entries. Within one worktree,
the newest verified file wins for each platform.

Docker Compose binds to loopback by default. To expose the catalogue on one
specific trusted LAN interface, set the address explicitly instead of opening
every host interface:

```sh
GF_CATALOGUE_BIND_ADDRESS=192.168.1.110 \
GF_PRIMARY_REPO_HOST_ROOT=/home/codex/projects/games-factory \
GF_WORKTREES_HOST_ROOT=/home/codex/projects \
  docker compose -f compose.yaml up -d --build
```

The catalogue is then available at <http://192.168.1.110:8080>. There is no
authentication in this MVP, so do not forward this port from the router or bind
it to an untrusted/public interface.

Playable responses keep a restrictive content policy. Flutter CanvasKit may
fetch its framework-managed glyph fallback files directly from
`fonts.gstatic.com`, so that exact origin is allowed for font fetches; other
remote script, media, image, and connection origins remain blocked.

## Kubernetes ingress

`k8s/ingress.yaml` exposes the NAS-hosted service through the cluster's nginx
ingress at <https://games.internal.afoninsky.xyz>. Its selectorless Service and
EndpointSlice point to `192.168.1.110:8080`; TLS uses the existing DNS-01 issuer,
and nginx accepts clients only from `192.168.1.0/24`.

```sh
kubectl apply --server-side -f k8s/ingress.yaml
```
