import { createCatalogueClient, CatalogueClientError } from "./catalogue-http-client.ts";
import { loadGamesFactoryRelease, ReleaseValidationError, type PreparedRelease } from "./games-factory-release.ts";
import { isSha256, isSlug } from "./paths.ts";

const version = "0.1.0";

const rootHelp = `game-catalogue — publish and manage Games Factory releases

Usage:
  game-catalogue <command> [options]

Commands:
  publish RELEASE_DIR       Validate and publish every available platform
  remove GAME SOURCE_SHA    Remove one complete release
  list [GAME]               List games or releases for one game
  show GAME SOURCE_SHA      Show one release
  doctor [RELEASE_DIR]      Check configuration, connectivity, and optionally a release
  help [COMMAND]            Show instructions

Global options:
  --json                    Emit one machine-readable JSON result
  --version                 Print the client version

Environment:
  CATALOGUE_URL             Catalogue base URL; required for network commands
  CATALOGUE_TOKEN           Bearer token; required for publish and remove

Run "game-catalogue help <command>" before using a mutating command.`;

const publishHelp = `Publish a Games Factory release to the catalogue.

Usage:
  game-catalogue publish RELEASE_DIR [--dry-run] [--json]

RELEASE_DIR must match:
  <repository>/.gf/artifacts/<game>/<source-sha256>/

The client reads games/<game>/game.yaml, validates web/web-release.tar.gz and
android/app-debug.apk with its qualification receipt, calculates checksums,
declares the release, and uploads every platform present. All local validation
finishes before the first server mutation. Publishing replaces any existing
release of the same game and semantic version. The new release is authoritative:
platforms absent from it are not inherited from the replaced release. The
operation is safe to rerun.

Options:
  --dry-run                 Validate and describe without contacting the server
  --json                    Emit one machine-readable JSON result

Agent instructions:
  Use the exact artifact directory produced by Games Factory; never guess the
  newest directory. Do not modify the archive, APK, receipt, or checksum files.
  If an upload is interrupted, rerun the exact same command.`;

const removeHelp = `Remove one complete release from the catalogue.

Usage:
  game-catalogue remove GAME SOURCE_SHA [--yes] [--json]

The full 64-character source SHA is required. Removal covers build metadata,
web, APK, and receipt. Shared content-addressed blobs remain while referenced.
Interactive use asks for confirmation; non-interactive agents must pass --yes.`;

const listHelp = `List catalogue games or releases.

Usage:
  game-catalogue list [GAME] [--json]

Reads do not require CATALOGUE_TOKEN. Pass a game slug to list its releases.`;

const showHelp = `Show one catalogue release.

Usage:
  game-catalogue show GAME SOURCE_SHA [--json]

The complete 64-character source SHA is required. Reads do not require a token.`;

const doctorHelp = `Check catalogue configuration and connectivity.

Usage:
  game-catalogue doctor [RELEASE_DIR] [--json]

Reports the server health and whether a write token is configured without
printing it. If RELEASE_DIR is supplied, it also performs the complete local
release preflight without publishing.`;

const helpByCommand: Record<string, string> = {
  publish: publishHelp,
  remove: removeHelp,
  list: listHelp,
  show: showHelp,
  doctor: doctorHelp,
};

class CliError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface CliContext {
  env?: Record<string, string | undefined>;
  stdout?: (value: string) => void;
  stderr?: (value: string) => void;
  confirm?: (question: string) => boolean | Promise<boolean>;
  fetch?: typeof globalThis.fetch;
  stdinIsTty?: boolean;
}

function releaseResult(release: PreparedRelease) {
  const platforms = [release.web ? "web" : undefined, release.apk ? "apk" : undefined].filter((item): item is string => Boolean(item));
  return {
    schemaVersion: 1,
    game: release.game,
    name: release.declaration.game.name,
    sourceSha256: release.sourceSha256,
    version: release.version,
    versionCode: release.versionCode,
    builtAt: release.builtAt,
    platforms,
    directory: release.directory,
  };
}

function bytes(value: number): string {
  const units = ["B", "KiB", "MiB", "GiB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function describeRelease(release: PreparedRelease): string {
  const lines = [
    `Game       ${release.declaration.game.name} (${release.game})`,
    `Release    v${release.version} · build ${release.versionCode}`,
    `Source     ${release.sourceSha256.slice(0, 12)}`,
  ];
  if (release.web) lines.push(`Web        web-release.tar.gz · ${bytes(release.web.size)}`);
  if (release.apk) lines.push(`Android    app-debug.apk · ${bytes(release.apk.size)} · qualified`);
  return lines.join("\n");
}

function takeFlag(args: string[], flag: string): boolean {
  const index = args.indexOf(flag);
  if (index < 0) return false;
  args.splice(index, 1);
  return true;
}

function connection(env: Record<string, string | undefined>, fetchImpl?: typeof globalThis.fetch) {
  const baseUrl = env.CATALOGUE_URL;
  if (!baseUrl) throw new CliError("E_CONFIG", "CATALOGUE_URL is required");
  return createCatalogueClient({ baseUrl, token: env.CATALOGUE_TOKEN, fetch: fetchImpl });
}

function identity(game: string | undefined, source: string | undefined): asserts game is string {
  if (!game || !isSlug(game)) throw new CliError("E_USAGE", "GAME must be a lowercase Games Factory slug");
  if (!source || !isSha256(source)) throw new CliError("E_USAGE", "SOURCE_SHA must be a complete lowercase 64-character SHA-256");
}

export async function runCli(argv: string[], context: CliContext = {}): Promise<number> {
  const env = context.env ?? process.env;
  const stdout = context.stdout ?? ((value) => console.log(value));
  const stderr = context.stderr ?? ((value) => console.error(value));
  const args = [...argv];
  const json = takeFlag(args, "--json");
  try {
    if (takeFlag(args, "--version")) {
      if (args.length > 0) throw new CliError("E_USAGE", "--version does not accept a command");
      stdout(version);
      return 0;
    }
    const command = args.shift();
    if (!command || command === "help" || command === "--help" || command === "-h") {
      const topic = command === "help" ? args.shift() : undefined;
      if (args.length > 0 || (topic && !helpByCommand[topic])) throw new CliError("E_USAGE", `unknown help topic: ${topic ?? args[0]}`);
      stdout(topic ? helpByCommand[topic]! : rootHelp);
      return 0;
    }

    if (command === "publish") {
      const dryRun = takeFlag(args, "--dry-run");
      if (args.length !== 1 || args[0]!.startsWith("--")) throw new CliError("E_USAGE", "usage: game-catalogue publish RELEASE_DIR [--dry-run] [--json]");
      const release = await loadGamesFactoryRelease(args[0]!);
      if (dryRun) {
        stdout(json ? JSON.stringify({ schemaVersion: 1, ok: true, command, dryRun: true, release: releaseResult(release) }) : `Preflight successful\n${describeRelease(release)}`);
        return 0;
      }
      if (!json) stderr(`Preflight\n${describeRelease(release)}\n\nPublishing`);
      const result = await connection(env, context.fetch).publish(release);
      stdout(json
        ? JSON.stringify({ schemaVersion: 1, ok: true, command, ...result })
        : `Published ${release.declaration.game.name} v${release.version}\n${result.url}`);
      return 0;
    }

    if (command === "remove") {
      const yes = takeFlag(args, "--yes");
      if (args.length !== 2) throw new CliError("E_USAGE", "usage: game-catalogue remove GAME SOURCE_SHA [--yes] [--json]");
      const [game, source] = args;
      identity(game, source);
      if (!yes) {
        const tty = context.stdinIsTty ?? Boolean(process.stdin.isTTY);
        if (!tty) throw new CliError("E_CONFIRMATION", "non-interactive removal requires --yes");
        const confirm = context.confirm ?? ((question: string) => prompt(question) === `${game}/${source}`);
        if (!await confirm(`Type ${game}/${source} to permanently remove this release:`)) {
          throw new CliError("E_CONFIRMATION", "removal cancelled");
        }
      }
      await connection(env, context.fetch).remove(game, source!);
      stdout(json
        ? JSON.stringify({ schemaVersion: 1, ok: true, command, game, sourceSha256: source })
        : `Removed ${game}/${source}`);
      return 0;
    }

    if (command === "list") {
      if (args.length > 1) throw new CliError("E_USAGE", "usage: game-catalogue list [GAME] [--json]");
      const client = connection(env, context.fetch);
      if (args[0]) {
        if (!isSlug(args[0])) throw new CliError("E_USAGE", "GAME must be a lowercase Games Factory slug");
        const game = await client.listGame(args[0]);
        stdout(json ? JSON.stringify({ schemaVersion: 1, ok: true, command, game }) : game.versions.map((item) => `${item.sourceSha256}  v${item.version}  ${item.builtAt}  ${item.web ? "web" : ""}${item.web && item.apk ? "+" : ""}${item.apk ? "apk" : ""}`).join("\n") || "No releases");
      } else {
        const catalogue = await client.list();
        stdout(json ? JSON.stringify({ schemaVersion: 1, ok: true, command, catalogue }) : catalogue.games.map((game) => `${game.slug}  ${game.name}  ${game.versions.length} release${game.versions.length === 1 ? "" : "s"}`).join("\n") || "No games");
      }
      return 0;
    }

    if (command === "show") {
      if (args.length !== 2) throw new CliError("E_USAGE", "usage: game-catalogue show GAME SOURCE_SHA [--json]");
      const [game, source] = args;
      identity(game, source);
      const release = await connection(env, context.fetch).show(game, source!);
      stdout(json ? JSON.stringify({ schemaVersion: 1, ok: true, command, game, sourceSha256: source, release }) : JSON.stringify(release, null, 2));
      return 0;
    }

    if (command === "doctor") {
      if (args.length > 1) throw new CliError("E_USAGE", "usage: game-catalogue doctor [RELEASE_DIR] [--json]");
      const client = connection(env, context.fetch);
      const [health, release] = await Promise.all([client.health(), args[0] ? loadGamesFactoryRelease(args[0]) : undefined]);
      const result = { schemaVersion: 1, ok: true, command, url: client.baseUrl, tokenConfigured: Boolean(env.CATALOGUE_TOKEN), health, release: release ? releaseResult(release) : undefined };
      stdout(json ? JSON.stringify(result) : [`Catalogue  ${client.baseUrl}`, `Health     ${health.status} · ${health.games} games · ${health.builds} builds`, `Token      ${env.CATALOGUE_TOKEN ? "configured" : "not configured"}`, release ? `Release    valid · ${release.game} v${release.version}` : ""].filter(Boolean).join("\n"));
      return 0;
    }

    throw new CliError("E_USAGE", `unknown command: ${command}`);
  } catch (error) {
    const code = error instanceof CliError || error instanceof ReleaseValidationError || error instanceof CatalogueClientError ? error.code : "E_UNEXPECTED";
    const message = error instanceof Error ? error.message : "unexpected failure";
    stderr(json ? JSON.stringify({ schemaVersion: 1, ok: false, code, error: message }) : `error[${code}]: ${message}`);
    return code === "E_USAGE" || code === "E_CONFIG" || code === "E_CONFIRMATION" || code === "E_RELEASE_INVALID" ? 2 : 1;
  }
}
