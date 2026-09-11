# Games catalogue

The catalogue is a persistent artifact registry and browser test bench for Games
Factory builds. Games Factory pushes release declarations, Flutter web archives,
qualified debug APKs, and qualified signed Android App Bundles through the HTTP interface. The catalogue validates
and stores those inputs on its mounted data volume; it does not mount, inspect,
or periodically scan the Games Factory repository or its worktrees.

Only the current Games Factory contracts are supported:

- `web-release.tar.gz`, rooted at `web/` and containing `version.json` plus the
  required Flutter runtime files.
- `app-debug.apk` with its adjacent Games Factory host-qualification receipt.
- `app-release.aab` with its inspected release-build receipt and the exact
  schema-v2 Games Factory release state authorizing `alpha` closed testing.

There is deliberately no generic package format or iOS artifact support yet.
Games Factory stops after upload: Catalogue owns release identity and
publication state, while n8n performs the fixed Google Play API transaction.

## Storage

`CATALOGUE_DATA_ROOT` defaults to `./data` for local runs and `/data` in the
container. All durable state lives below that one root:

```text
data/
├── games/<slug>/game.json
├── games/<slug>/builds/<source-sha256>/
│   ├── release.json
│   ├── web.json
│   ├── android-debug-receipt.json
│   ├── android-debug.json
│   ├── android-play-receipt.json
│   ├── android-play.json
│   └── play-publication.json
├── blobs/artifacts/sha256/<prefix>/<artifact-sha256>
├── blobs/web/<artifact-sha256>/web/...
├── staging/
└── trash/
```

There is no external or embedded database. Metadata files are written through
atomic renames, and artifact content is immutable and addressed by SHA-256.
Multiple builds may refer to one deduplicated blob. Removing a build deletes
blobs only when no other build refers to them.

The initial deployment is intentionally single-instance. One process serializes
metadata mutations on the mounted volume; sharing the same data root between
multiple catalogue processes is unsupported.

Back up the complete data root as one volume. Copying only `games/` or only
`blobs/` does not produce a usable backup.

## Run locally

```sh
bun install --frozen-lockfile
CATALOGUE_WRITE_TOKEN='replace-with-a-long-random-token' bun run start
```

The default address is <http://127.0.0.1:8080>. Reads are anonymous. Build
registration, artifact upload, and removal require
`Authorization: Bearer <CATALOGUE_WRITE_TOKEN>`. If the token is unset, all
writes return `503` while catalogue reads continue to work.

## Publish a Games Factory build

A build is identified by its game slug and the 64-character lowercase Games
Factory source SHA-256. Semantic version is display metadata, so separate source
snapshots with the same version remain separate builds.

Agents and operators should use the repository-owned client instead of calling
the HTTP routes directly:

```sh
export CATALOGUE_URL='https://games.internal.afoninsky.xyz'
export CATALOGUE_TOKEN='replace-with-the-write-token'

game-catalogue help publish
game-catalogue publish --dry-run \
  /absolute/path/to/games-factory/.gf/artifacts/<game>/<source-sha256>
game-catalogue publish \
  /absolute/path/to/games-factory/.gf/artifacts/<game>/<source-sha256>
```

The client derives the game and source identity from the directory, reads the
Games Factory game manifest, validates all available web and qualified Android
artifacts (including an eligible signed AAB when present), computes checksums,
and performs the ordered idempotent uploads. It
also supports `doctor`, `list`, `show`, and `remove`; every command has embedded
instructions through `game-catalogue help <command>`.

Each semantic version is unique within a game. Publishing a new source snapshot
with the same version replaces the older release and cleans up its unreferenced
artifacts after the new release has stored its first valid platform. The new
release is authoritative: if it contains only an APK, it does not inherit a web
artifact from the release it replaces.

The executable lives at `tool/game-catalogue`. On this host it is linked from
`~/.local/bin/game-catalogue`, so it is available from other repositories while
the implementation remains owned here.

## HTTP protocol reference

The remaining examples document the underlying v1 protocol for catalogue
client maintainers. Agents publishing Games Factory builds should not assemble
these requests manually.

Set these shell variables for the examples:

```sh
CATALOGUE_URL='http://127.0.0.1:8080'
CATALOGUE_TOKEN='replace-with-a-long-random-token'
GAME='example-game'
SOURCE_SHA='0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
```

For the current NAS deployment, run the upload commands on the Docker host and
load the existing token without printing it:

```sh
CATALOGUE_URL='https://games.internal.afoninsky.xyz'
CATALOGUE_TOKEN="$(docker inspect games-catalogue \
  --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | sed -n 's/^CATALOGUE_WRITE_TOKEN=//p')"
```

Games Factory writes a complete build below
`.gf/artifacts/<game>/<source-sha256>/`. After selecting that directory, the
artifact paths used below are:

```sh
ARTIFACT_ROOT="/absolute/path/to/games-factory/.gf/artifacts/$GAME/$SOURCE_SHA"
WEB="$ARTIFACT_ROOT/web/web-release.tar.gz"
APK="$ARTIFACT_ROOT/android/app-debug.apk"
RECEIPT="$APK.receipt.json"
```

### 1. Declare the build

Create `build.json` from Games Factory-owned metadata:

```json
{
  "schemaVersion": 1,
  "version": "1.2.3",
  "versionCode": 7,
  "builtAt": "2026-09-09T12:00:00Z",
  "game": {
    "name": "Example Game",
    "status": "testing",
    "packageName": "com.example.game",
    "issueUrl": "https://github.com/example/games/issues/new"
  }
}
```

Then register it idempotently:

```sh
curl --fail-with-body \
  -X PUT \
  -H "Authorization: Bearer $CATALOGUE_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary @build.json \
  "$CATALOGUE_URL/api/v1/games/$GAME/builds/$SOURCE_SHA"
```

The same source SHA can be declared again with updated descriptive metadata,
but it cannot be rebound to a different semantic version or Android version
code.

### 2. Upload the web artifact

```sh
WEB='/absolute/path/to/web-release.tar.gz'
WEB_SHA="$(sha256sum "$WEB" | awk '{print $1}')"

curl --fail-with-body \
  -X PUT \
  -H "Authorization: Bearer $CATALOGUE_TOKEN" \
  -H "X-Checksum-Sha256: $WEB_SHA" \
  -H 'Content-Type: application/gzip' \
  --data-binary "@$WEB" \
  "$CATALOGUE_URL/api/v1/games/$GAME/builds/$SOURCE_SHA/web"
```

The archive is rejected unless `web/version.json` matches the declared version
and build number. Paths, entry types, required runtime files, entry count, and
expanded size are checked before the build becomes playable.

### 3. Upload the qualified debug APK

Upload the unmodified Games Factory receipt first, then the APK bytes:

```sh
APK="${APK:-/absolute/path/to/app-debug.apk}"
RECEIPT="${RECEIPT:-$APK.receipt.json}"
APK_SHA="$(sha256sum "$APK" | awk '{print $1}')"

curl --fail-with-body \
  -X PUT \
  -H "Authorization: Bearer $CATALOGUE_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary "@$RECEIPT" \
  "$CATALOGUE_URL/api/v1/games/$GAME/builds/$SOURCE_SHA/android-debug/receipt"

curl --fail-with-body \
  -X PUT \
  -H "Authorization: Bearer $CATALOGUE_TOKEN" \
  -H "X-Checksum-Sha256: $APK_SHA" \
  -H 'Content-Type: application/vnd.android.package-archive' \
  --data-binary "@$APK" \
  "$CATALOGUE_URL/api/v1/games/$GAME/builds/$SOURCE_SHA/android-debug/content"
```

The receipt must bind the same game, source SHA, artifact SHA, package, version,
and build number. Exact artifact retries are idempotent; different content for
an occupied build slot returns `409`.

Web and APK uploads are independent. A build appears after its first valid
artifact, and the second platform may be attached later.

### 4. Upload the qualified signed AAB

The repository client detects
`android-bundle/app-release.aab`, its adjacent inspected-build receipt, and
`games/{game}/docs/releases/{version}/release-state.json`. It refuses the AAB
unless all three bind the same source, package, version, contract, runtime
qualification, candidate review, and active Play bootstrap. The server stores
the original evidence envelope before accepting the checksum-addressed bytes:

```text
PUT /api/v1/games/{slug}/builds/{sourceSha256}/android-play/receipt
PUT /api/v1/games/{slug}/builds/{sourceSha256}/android-play/content
```

The resolved publication target is always `alpha` with release status
`completed`; neither value comes from the browser or n8n webhook. A finalized
Play candidate is immutable and cannot be removed through the ordinary build
deletion route.

## Read and remove builds

Use the client for normal reads and removal:

```sh
game-catalogue list
game-catalogue list <game>
game-catalogue show <game> <source-sha256>
game-catalogue help remove
game-catalogue remove <game> <source-sha256> --yes
```

Removal requires an exact full source SHA. Non-interactive agents must supply
`--yes`; there is deliberately no force-replacement option.

Machine-readable routes are available without authentication:

```text
GET /api/v1/games
GET /api/v1/games/{slug}/builds
GET /api/v1/games/{slug}/builds/{sourceSha256}
```

The build page contains **Remove artifact**. It confirms the destructive action,
prompts for the write token, and keeps that token only in browser session
storage. The equivalent route is:

```text
DELETE /api/v1/games/{slug}/builds/{sourceSha256}
```

Removal deletes the whole selected build—web, APK, receipt, and metadata—and
then deletes each underlying blob if it is not shared by another build. This is
not recoverable except from a volume backup.

**Publish to Google Play** is enabled only for the newest exact qualified AAB
and only when the n8n dispatcher is configured. A click creates or reuses one
durable Catalogue publication job and sends only its opaque ID to n8n; it never
calls Games Factory. Queued/running jobs disable the button, failed jobs can be
retried, and verified alpha readback changes the label to **Published to Google
Play**. Same-origin JSON requests are required so another website cannot submit
the action from a browser.

The n8n worker uses these service-authenticated endpoints:

```text
POST /api/v1/internal/play-publications/{publicationId}/claim
GET  /api/v1/internal/play-publications/{publicationId}/content
POST /api/v1/internal/play-publications/{publicationId}/succeeded
POST /api/v1/internal/play-publications/{publicationId}/failed
```

The workflow is `Publish catalogue release to Google Play` in n8n. Configure
its webhook header credential, a templated Catalogue bearer credential, and a
Google Service Account API credential with HTTP Request enabled and only the
`https://www.googleapis.com/auth/androidpublisher` scope. The service account
must be restricted in Play Console to app visibility and testing-track release
permission; it must not receive production-release permission.

## Docker Compose

```sh
export CATALOGUE_WRITE_TOKEN='replace-with-a-long-random-token'
export CATALOGUE_AUTOMATION_TOKEN='replace-with-a-separate-long-random-token'
export CATALOGUE_N8N_WEBHOOK_TOKEN='replace-with-a-third-long-random-token'
export CATALOGUE_N8N_PUBLISH_URL='https://hooks.example/webhook/catalogue-google-play-publish'
docker compose up -d --build
```

Compose creates the `catalogue-data` named volume and mounts it at `/data`. No
Games Factory repository or worktree mount is needed. To expose the catalogue
on one trusted LAN address:

```sh
CATALOGUE_BIND_ADDRESS=192.168.1.110 docker compose up -d --build
```

Do not expose the HTTP listener to an untrusted network. Reads are public, and
the bearer token must be protected in transit by the existing trusted ingress or
another TLS-terminating proxy.

## Kubernetes ingress

`k8s/ingress.yaml` continues to expose the NAS-hosted container at
<https://games.internal.afoninsky.xyz>. It disables request buffering and allows
request bodies up to 512 MiB so web and APK uploads can stream to catalogue
storage. The ingress remains limited to the trusted LAN and k3s pod ranges.

```sh
kubectl apply --server-side --field-manager=games-factory -f k8s/ingress.yaml
```

## Verification

```sh
bun test
bun run typecheck
docker build -t games-catalogue .
```
