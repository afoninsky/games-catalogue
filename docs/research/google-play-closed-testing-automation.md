# Catalogue-owned Google Play closed-testing publication

**Decision:** Games Factory should upload an immutable, qualified, signed **Android App Bundle (AAB)** and its release evidence to the catalogue, then stop. The catalogue becomes the source of truth for development builds, release candidates, publication intent, and publication history. A deterministic n8n workflow acts as the catalogue's replaceable Google Play worker; it never calls Games Factory.

A signed APK may remain a downloadable development artifact, but the Play publication artifact must be the signed AAB. That matches the current Games Factory release contract and Google Play's bundle upload API.

This is a cleaner boundary than triggering Games Factory from the catalogue. It removes worktree availability, host-runner networking, 1Password access, and repository state reconciliation from the button path.

## Implementation status (2026-09-10)

The Catalogue side is implemented and deployed. The live `program-pulse`
release now points to the exact qualified source `228b387e…` and signed AAB
`c4ab1ed0…`; the former same-version debug build from `3417b842…` was replaced.
Catalogue persists the immutable Play artifact/evidence, publication job,
lease, transition events, and exact readback. Finalized Play candidates cannot
be deleted through the development-build removal path.

The n8n draft `Publish catalogue release to Google Play` (`gVIuNptzVkdI1dHN`)
was created after confirming that no compatible workflow existed. Its
first-upload and already-published reconciliation paths passed pinned n8n test
executions 10 and 11; all HTTP nodes were mocked in those tests. The workflow
is now published with encrypted webhook, Catalogue API, and Android Publisher
credentials. A worker-only egress policy and worker DNS override preserve
verified HTTPS through the ingress controller without opening private-network
access to n8n's editor or webhook pods.

The real Catalogue button path was exercised for Program Pulse publication
`5b895b52-ba58-4108-9430-13ea784bebf4`. Because the exact AAB was already on
the completed alpha track, the workflow took its reconciliation/no-op path and
Catalogue recorded fresh readback of version code 4 as `succeeded` at
2026-09-10T10:31:00Z. It did not upload a duplicate bundle or modify production
or tester configuration. The two edit-cleanup nodes were subsequently adjusted
to accept Google's empty successful DELETE response, and pinned execution 33
passed against the final published workflow version. An independent scoped Play
read verified that alpha remains attached to
`polar-thread-qa@googlegroups.com` and that production, beta, and internal
remain empty.

## Source-of-truth boundary

“Catalogue is the source of truth” should mean:

- **Catalogue** owns which source is a development build, which exact AAB is qualified as a release, which release the user authorized, the desired closed-track state, every publication attempt, and the most recent observed Play state.
- **n8n** owns only execution: credentials, Google API calls, bounded retry/wait behavior, and execution telemetry. It does not become a second release database.
- **Google Play** remains authoritative for external reality—whether a version is actually configured, in review, processing, or available. Catalogue state must be reconciled from Play rather than assumed from a successful HTTP response.
- **Games Factory** is a producer. It builds, signs, qualifies, and uploads once. It is never invoked by the catalogue or n8n.

## Why the previous catalogue model was insufficient

The UI previously hard-coded the button as disabled because a qualified signed
AAB was missing. A catalogue version stored source, semantic version, version
code, optional web output, and a debug APK only. The server had no
release-ingestion, Play-publication, job, or status API.

Development versions and immutable releases also need different semantics. The current system may replace/remove ordinary artifacts. A Play release cannot safely be replaced: Google Play version codes are effectively irreversible, and a second AAB with the same package/version code but a different hash is a conflict.

Current data demonstrates the ambiguity. On 2026-09-10 the live catalogue exposed `program-pulse 0.1.3+4` with source `3417b842…` and a debug APK. The Play-delivered Games Factory candidate for `0.1.3+4` records source `228b387e…` and signed AAB SHA-256 `c4ab1ed0…` ([release state](/home/codex/projects/games-factory-program-pulse/games/program-pulse/docs/releases/0.1.3/release-state.json:1)). Version name/code alone therefore cannot identify the selected release.

## Recommended domain model

Keep three explicit records rather than overloading `CatalogueVersion`:

### Development build

Removable, source-addressed artifacts used for preview and debugging:

```text
DevelopmentBuild
  gameSlug
  sourceSha256
  versionName
  versionCode
  webArtifact?
  debugApk?
```

### Release candidate

Immutable after finalization:

```text
ReleaseCandidate
  releaseId
  gameSlug
  sourceSha256
  packageName
  versionName
  versionCode
  aabSha256
  aabSize
  aabBlobKey
  qualificationReceiptSha256
  releasePlanSha256
  qualifiedAt
  lifecycle = ingesting | ready | rejected
```

Enforce uniqueness on `(packageName, versionCode)`. Repeating an identical manifest/AAB hash is an idempotent no-op; repeating the version code with any different identity is a terminal conflict. A finalized release and its referenced blob cannot use the ordinary remove-build route.

### Play publication

Append-only attempt/history data owned by the catalogue:

```text
PlayPublication
  publicationId
  releaseId
  idempotencyKey
  target = closed
  resolvedTrack = alpha
  desiredStatus = completed
  state
  leaseOwner?
  leaseExpiresAt?
  observedVersionCode?
  observedAabSha256?
  lastObservedAt?
  createdAt
  updatedAt
```

The implemented job states are `queued`, `running`, `succeeded`, and `failed`,
with an append-only transition event list and a 30-minute worker lease. Success
requires a fresh readback containing the exact completed alpha version code;
a transient HTTP success never becomes publication success by itself.

The button is enabled only when the selected development build is linked to a
qualified Play artifact with the same source/package/version identity and no
newer Play version code exists. The live `program-pulse` record now satisfies
that rule because its old debug-only build was replaced by the exact qualified
source and AAB.

## Games Factory handoff

The implemented Games Factory client uses release-upload operations parallel to
the current debug APK upload:

```text
PUT /api/v1/games/{slug}/builds/{sourceSha256}
PUT /api/v1/games/{slug}/builds/{sourceSha256}/android-play/receipt
PUT /api/v1/games/{slug}/builds/{sourceSha256}/android-play/content
```

The qualification envelope declares package, version name/code, AAB hash,
qualification hash, and release-contract hash. Content upload uses the existing
streaming/checksum pattern. Accepting the matching AAB finalizes and freezes the
Play candidate.

Prefer an authenticated, signed qualification receipt produced by Games Factory. At minimum, the catalogue must verify:

- request source SHA equals every receipt source SHA;
- the uploaded AAB SHA-256 and size match the declaration;
- package/version name/version code agree across the release manifest and receipt;
- the receipt describes a signed release AAB and a qualified candidate—not a debug APK;
- `(packageName, versionCode)` is unused or already points to the identical candidate; and
- the candidate's source is the exact source displayed for the release in the catalogue.

Games Factory receives `201 Created` or an idempotent `200` and has no further
role in publication.

## Button and catalogue API

The browser sends only the selected source-addressed release identity:

```text
POST /api/v1/games/{slug}/builds/{sourceSha256}/play-publications
```

The POST body is empty. Catalogue resolves package, version code, AAB hash, fixed track, and status from protected server-side data. It atomically creates or returns an operation keyed by:

```text
play-closed:{packageName}:{versionCode}:{sourceSha256}:{aabSha256}:completed
```

It then invokes a private authenticated n8n webhook with only `publicationId`. n8n must fetch the canonical job/release envelope from the catalogue. This prevents a forged webhook body from changing package, track, tester group, or artifact.

Return `202 Accepted` after n8n accepts the dispatch. Duplicate clicks return
the same publication ID. Page reloads render the persisted state, so n8n
restarts do not lose the operation.

The current private-LAN deployment requires same-origin JSON for the one-click
POST, which prevents cross-site browser submission without exposing a token to
the page. If Catalogue is ever exposed beyond that trusted boundary, add a real
authenticated management session before enabling publication.

## n8n as the mechanical publisher

Use one reusable, cohesive workflow:

1. **Publish catalogue release to Google Play** — authenticated webhook, claim
   the Catalogue lease, perform/reconcile the Play edit, persist success or
   failure back to Catalogue, and return immediately to the dispatcher.

Keeping the transaction in one workflow makes all HTTP side effects pinnable in
n8n tests and avoids a sub-workflow boundary carrying binary data or executing
unmocked during parent workflow tests. Four canvas notes document intake, Play
transaction, fresh readback, and failure handling.

Do not use an n8n Data Table as the publication ledger. The catalogue is the cross-system source of truth; n8n execution history is secondary telemetry. Catalogue should provide atomic internal endpoints to claim/renew/release a package-scoped lease and append state transitions.

The workflows should contain no AI Agent or LLM node. The operation is a fixed state machine.

### Mechanical Play transaction

For each claimed publication:

1. Fetch the immutable release envelope from catalogue through a service-authenticated internal endpoint.
2. Insert a Google Play edit.
3. Read bundles and the target track. If the exact AAB/version is already present as a completed release, discard the edit, persist verified `configured`, and return a no-op.
4. Fetch the AAB from the catalogue's private content endpoint into n8n binary data.
5. Recompute/verify SHA-256 where practical, upload the AAB, and require Play's returned version code and SHA-256 to match the catalogue release.
6. Update only the allow-listed closed track (`alpha`) with `status: "completed"` and no `userFraction`. Preserve older version codes only when the release policy deliberately requires them for device compatibility.
7. Validate the edit.
8. Commit with `changesInReviewBehavior=ERROR_IF_IN_REVIEW`.
9. Open a fresh edit/readback and persist observed package, bundle hash, version code, track, and status in catalogue.
10. Release the catalogue package lease.

Android Publisher edits are transactional: changes are inert until commit ([edits overview](https://developers.google.com/android-publisher/edits), [validate](https://developers.google.com/android-publisher/api-ref/rest/v3/edits/validate), [commit](https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit)). A completed testing-track release assigns the uploaded version code to the track ([tracks guide](https://developers.google.com/android-publisher/tracks), [track update](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update)). Bundle responses expose version code and SHA-256 for exact verification ([bundle resource](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles)).

Play edit concurrency requires a package-scoped lease. Console changes can invalidate API edits, and committing one edit can invalidate others or submit unrelated pending Console changes ([concurrency guidance](https://developers.google.com/android-publisher/concurrency-considerations)). `ERROR_IF_IN_REVIEW` is therefore safer than the default behavior, which can cancel an existing review and resubmit changes ([commit behavior](https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit)).

### Binary handling

The AAB remains permanently in catalogue storage. n8n handles it only transiently as `$binary`; never encode it into workflow JSON or a Data Table. n8n's current deployment uses database-backed binary storage ([deployment values](/home/codex/projects/k3s/services/n8n/values.yaml:158)), so configure this workflow not to retain successful execution data containing AABs and keep failure retention/pruning bounded. If release sizes or frequency make PostgreSQL binary churn material, enable n8n external binary storage or add a narrow catalogue streaming relay for Google resumable upload rather than duplicating the artifact permanently.

The catalogue content endpoint should be private, service-authenticated, checksum-addressed, and scoped to the claimed publication. A short-lived capability URL is acceptable if it is single-purpose and never stored in workflow descriptions or execution-visible fields.

The deployment now has a separate additive NetworkPolicy selecting only n8n
workers and allowing TCP 443 only to the ingress service and its three
host-network endpoints. A post-sync worker DNS patch maps the Catalogue's
public TLS hostname to the ingress ClusterIP inside n8n worker pods. This avoids
the kube-vip hairpin failure while retaining normal certificate and hostname
verification. The editor and webhook processors retain the general RFC1918
denial ([worker policy](/home/codex/projects/k3s/services/n8n/support-chart/templates/catalogue-egress.yaml:1),
[DNS patch](/home/codex/projects/k3s/services/n8n/patch-worker-catalogue-dns.sh:1)).

### Credentials

Store the Google service account and catalogue service authentication only in n8n credentials, never workflow fields. The Play account should have app-level **View app information** and **Release apps to testing tracks** permissions, not production-release permission. n8n documents Google Service Account credentials usable with authenticated HTTP Request nodes ([n8n credential documentation](https://docs.n8n.io/integrations/builtin/credentials/google/service-account/)); Google documents enabling the Android Publisher API and granting Play Console app permissions ([getting started](https://developers.google.com/android-publisher/getting_started)).

## Tester and availability boundary

Routine release publication should not call `testers.update`. Provision the Google Group once in the catalogue's Play-app bootstrap profile and verify it separately. The API tester `PUT` represents the whole set of Google Groups and can remove an existing group if used carelessly ([testers resource](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.testers), [update](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.testers/update)).

“Subscribers” must mean members of that group who have opted into the closed test. New users cannot be silently enrolled; they must join the group and opt in ([testing help](https://support.google.com/googleplay/android-developer/answer/9845334?hl=en)). Existing eligible testers then receive subsequent releases through the same track without per-release interaction.

Google review and propagation are external waits. Managed publishing must be off, or approval still requires a person to select **Publish changes** ([managed publishing](https://support.google.com/googleplay/android-developer/answer/9859654?hl=en)). Use `configured` after exact API readback. Use `available` only when Play exposes sufficient evidence or a controlled opted-in tester-device probe confirms installation availability.

## Retry and reconciliation policy

The Google API has no caller-provided idempotency key, so every retry begins with Play readback:

| Outcome | Catalogue/n8n behavior |
|---|---|
| Exact completed version already present | Idempotent `configured`/no-op. |
| `CHANGES_ALREADY_IN_REVIEW` | Persist `waiting_for_play`; wait with backoff; reconcile later. Do not cancel review. |
| Edit expired/invalidated or 409 | Discard edit; back off; rebuild a new edit from catalogue state. |
| 429, 5xx, transient network error before commit | Bounded exponential backoff with jitter. |
| Timeout/lost response during commit | Read live Play state first; never repeat commit blindly. |
| 400 validation, package/version/hash mismatch, 401/403 | Persist `blocked`, `needs_auth`, or terminal `failed`; do not agentically repair. |
| Stale `running` catalogue lease | A reconciliation run claims it after lease expiry and resumes from observed Play state. |

n8n's production workflow uses per-node error outputs, structured Catalogue
failure callbacks, bounded retries only where replay is safe, and no automatic
repair. All canonical status changes are written to Catalogue. A failed
callback is recoverable through the expiring Catalogue lease.

## Bootstrap remains separate

The one-click routine path requires a catalogue `PlayAppProfile` marked ready:

```text
packageName
playAppId
closedTrack = alpha
testerGroup
testerConfigurationVerifiedAt
managedPublishing = false
serviceAccountAccessVerifiedAt
consoleDeclarationsComplete
```

Google's Publishing API does not cover every first-app legal/Console step. App creation, required declarations, initial tester enrollment, and any MFA/authentication repair remain one-time administrative setup. A non-ready profile disables the button with the exact missing prerequisite; the workflow must not open browser automation or summon an agent.

## Implementation checklist

1. **Done:** immutable signed-AAB/evidence storage, package/version uniqueness,
   blob retention, and non-removable finalized candidates.
2. **Done:** repository client ingestion of the existing Games Factory AAB,
   release-build receipt, and qualified release-state envelope.
3. **Done:** Catalogue claim/status/content APIs and same-origin button endpoint.
4. **Done:** live n8n library search, validated draft creation, pinned first-run
   and reconciliation tests, bounded execution retention.
5. **Done:** encrypted credentials, worker-only Catalogue HTTPS routing,
   published workflow, and configured Catalogue dispatcher.
6. **Done:** real Program Pulse no-op reconciliation with exact Play readback;
   the live UI now renders **Published to Google Play**.

Acceptance criteria:

- Catalogue contains the exact signed AAB and qualification evidence before the button is enabled.
- Games Factory is not reachable or required from the publication path.
- Package/version code/source/AAB hash identity is immutable and conflicts fail closed.
- Duplicate clicks and lost responses produce one external effect.
- Concurrent releases for one package are serialized.
- The routine path cannot target production or change testers, listing, package, audience, or price.
- Existing review is never cancelled automatically.
- Catalogue retains the complete desired/observed publication history across n8n restarts.
- Auth/bootstrap failures stop with a visible state and no agentic remediation.
- An opted-in tester verifies availability before the UI makes that stronger claim.

The workflow draft is intentionally not published until credentials and the
narrow network path are present; publishing it now would expose an
unauthenticated, non-functional webhook.
