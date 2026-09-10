import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sha256File } from "../src/integrity.ts";

export async function createReleaseFixture(): Promise<{ root: string; release: string; sourceSha256: string }> {
  const root = await mkdtemp(join(tmpdir(), "catalogue-release-fixture-"));
  const sourceSha256 = "a".repeat(64);
  const release = join(root, ".gf", "artifacts", "test-game", sourceSha256);
  await mkdir(join(root, "games", "test-game"), { recursive: true });
  await mkdir(join(release, "web"), { recursive: true });
  await mkdir(join(release, "android"), { recursive: true });
  await mkdir(join(release, "android-bundle"), { recursive: true });
  await mkdir(join(root, "games", "test-game", "docs", "releases", "1.2.3"), { recursive: true });
  await writeFile(join(root, "games", "test-game", "game.yaml"), [
    "id: test-game",
    "status: prototype",
    "play_app_name: Test Game",
    "android_application_id: example.test.game",
    "",
  ].join("\n"));

  const webSource = join(root, "web-source", "web");
  await mkdir(webSource, { recursive: true });
  await writeFile(join(webSource, "index.html"), '<!doctype html><base href="/">');
  await writeFile(join(webSource, "flutter_bootstrap.js"), "_flutter.buildConfig = {};");
  await writeFile(join(webSource, "main.dart.js"), "console.log('fixture')");
  await writeFile(join(webSource, "version.json"), JSON.stringify({ app_name: "test_game", version: "1.2.3", build_number: "7" }));
  const web = join(release, "web", "web-release.tar.gz");
  const tar = Bun.spawnSync(["tar", "-czf", web, "-C", join(root, "web-source"), "web"], { stderr: "pipe" });
  if (tar.exitCode !== 0) throw new Error(tar.stderr.toString());
  await writeFile(`${web}.sha256`, `${await sha256File(web)}  web-release.tar.gz\n`);

  const apk = join(release, "android", "app-debug.apk");
  await writeFile(apk, "qualified apk fixture");
  const apkSha256 = await sha256File(apk);
  await writeFile(`${apk}.sha256`, `${apkSha256}\n`);
  await writeFile(`${apk}.receipt.json`, JSON.stringify({
    schemaVersion: 1,
    kind: "games-factory-debug-apk-host-qualification",
    producer: "gf-device-host",
    game: "test-game",
    sourceSha256,
    artifactPath: `test-game/${sourceSha256}/android/app-debug.apk`,
    artifactSha256: apkSha256,
    package: "example.test.game",
    versionName: "1.2.3",
    versionCode: 7,
    qualifiedAt: "2030-01-02T03:04:05Z",
  }, null, 2));

  const aab = join(release, "android-bundle", "app-release.aab");
  await writeFile(aab, "signed release bundle fixture");
  const aabSha256 = await sha256File(aab);
  const contractSha256 = "b".repeat(64);
  await writeFile(`${aab}.sha256`, `${aabSha256}\n`);
  await writeFile(`${aab}.receipt.json`, JSON.stringify({
    schemaVersion: 1,
    kind: "games-factory-inspected-android-release-build",
    game: "test-game",
    sourceSha256,
    artifact: aab,
    artifactSha256: aabSha256,
    contractSha256,
    package: "example.test.game",
    versionName: "1.2.3",
    versionCode: 7,
    uploadCertificateSha256: Array(32).fill("AA").join(":"),
    targetSdk: 36,
    pageAlignment: "PAGE_ALIGNMENT_16K",
    elfLoadAlignment16K: true,
    debuggable: false,
    builtAt: "2030-01-02T03:04:05Z",
  }, null, 2));
  await writeFile(join(root, "games", "test-game", "docs", "releases", "1.2.3", "release-state.json"), JSON.stringify({
    schemaVersion: 2,
    game: "test-game",
    versionName: "1.2.3",
    versionCode: 7,
    state: "CANDIDATE_QUALIFIED",
    automationContract: {
      active: true,
      package: "example.test.game",
      authorizedThrough: "CLOSED_TEST_STARTED",
      allowedActions: ["start_closed_test"],
      allowedTracks: ["alpha"],
      testerGroup: "testers@example.test",
    },
    candidate: {
      sourceSha256,
      artifactSha256: aabSha256,
      reproducible: true,
      runtimeReceiptSha256: "c".repeat(64),
      runtimeContractSha256: "d".repeat(64),
    },
    evidence: { candidateReview: { sha256: "e".repeat(64) } },
    external: {
      playBootstrap: {
        status: "recorded",
        contractSha256,
        appSigningStatus: "active",
      },
    },
  }, null, 2));
  return { root, release, sourceSha256 };
}
