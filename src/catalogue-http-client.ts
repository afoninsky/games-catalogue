import type { Catalogue, CatalogueGame, CatalogueVersionReadback } from "./model.ts";
import type { PreparedArtifact, PreparedRelease } from "./games-factory-release.ts";

export class CatalogueClientError extends Error {
  readonly code = "E_CATALOGUE_REQUEST";

  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export interface CatalogueClientOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
}

export interface PublishResult {
  game: string;
  sourceSha256: string;
  version: string;
  platforms: Array<"web" | "apk" | "play">;
  url: string;
}

function catalogueUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new CatalogueClientError("CATALOGUE_URL is not a valid URL");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new CatalogueClientError("CATALOGUE_URL must use HTTPS, except for localhost development");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new CatalogueClientError("CATALOGUE_URL must not contain credentials, a query, or a fragment");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}

async function responseMessage(response: Response): Promise<string> {
  const value = await response.json().catch(() => undefined) as { error?: unknown } | undefined;
  return typeof value?.error === "string" ? value.error : `${response.status} ${response.statusText}`.trim();
}

export function createCatalogueClient(options: CatalogueClientOptions) {
  const baseUrl = catalogueUrl(options.baseUrl);
  const rootUrl = baseUrl.href.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const endpoint = (path: string): string => `${rootUrl}/${path.replace(/^\/+/, "")}`;

  const request = async (path: string, init: RequestInit = {}, authenticated = false): Promise<Response> => {
    if (authenticated && !options.token) throw new CatalogueClientError("CATALOGUE_TOKEN is required for this command");
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    headers.set("user-agent", "game-catalogue/0.1.0");
    if (authenticated) headers.set("authorization", `Bearer ${options.token}`);
    let response: Response;
    try {
      response = await fetchImpl(endpoint(path), { ...init, headers, redirect: "error" });
    } catch (error) {
      throw new CatalogueClientError(`could not reach catalogue: ${error instanceof Error ? error.message : "network failure"}`);
    }
    if (!response.ok) throw new CatalogueClientError(await responseMessage(response), response.status);
    return response;
  };

  const upload = async (path: string, artifact: PreparedArtifact, contentType: string): Promise<void> => {
    await request(path, {
      method: "PUT",
      headers: {
        "content-type": contentType,
        "content-length": String(artifact.size),
        "x-checksum-sha256": artifact.sha256,
      },
      body: Bun.file(artifact.path),
    }, true);
  };

  return {
    baseUrl: rootUrl,

    async health(): Promise<{ status: string; games: number; builds: number }> {
      return await (await request("healthz")).json();
    },

    async list(): Promise<Catalogue> {
      return await (await request("api/v1/games")).json();
    },

    async listGame(game: string): Promise<CatalogueGame> {
      return await (await request(`api/v1/games/${encodeURIComponent(game)}/builds`)).json();
    },

    async show(game: string, sourceSha256: string): Promise<CatalogueVersionReadback> {
      const release = await (await request(`api/v1/games/${encodeURIComponent(game)}/builds/${sourceSha256}`)).json() as
        Partial<CatalogueVersionReadback>;
      if (release.playPublicationAction) return release as CatalogueVersionReadback;

      // Backward-compatible readback while an older catalogue server is still
      // rolling: the server-rendered action is authoritative because it already
      // includes both candidate eligibility and publication-worker config.
      const page = await (await request(`games/${encodeURIComponent(game)}/builds/${sourceSha256}`)).text();
      const enabled = page.includes("data-publish-play");
      return {
        ...release,
        playPublicationAction: {
          enabled,
          label: enabled && page.includes("Retry Google Play publication")
            ? "Retry Google Play publication"
            : enabled
              ? "Publish to Google Play"
              : page.includes("Published to Google Play")
                ? "Published to Google Play"
                : "Publishing to Google Play",
          reason: enabled ? null : "Catalogue publication action is disabled",
        },
      } as CatalogueVersionReadback;
    },

    async publish(release: PreparedRelease): Promise<PublishResult> {
      const buildPath = `api/v1/games/${encodeURIComponent(release.game)}/builds/${release.sourceSha256}`;
      await request(buildPath, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(release.declaration),
      }, true);
      if (release.web) await upload(`${buildPath}/web`, release.web, "application/gzip");
      if (release.apk) {
        await request(`${buildPath}/android-debug/receipt`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(release.apk.receipt),
        }, true);
        await upload(`${buildPath}/android-debug/content`, release.apk, "application/vnd.android.package-archive");
      }
      if (release.aab) {
        await request(`${buildPath}/android-play/receipt`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(release.aab.receipt),
        }, true);
        await upload(`${buildPath}/android-play/content`, release.aab, "application/octet-stream");
      }
      const platforms: Array<"web" | "apk" | "play"> = [];
      if (release.web) platforms.push("web");
      if (release.apk) platforms.push("apk");
      if (release.aab) platforms.push("play");
      return {
        game: release.game,
        sourceSha256: release.sourceSha256,
        version: release.version,
        platforms,
        url: endpoint(`games/${encodeURIComponent(release.game)}/builds/${release.sourceSha256}`),
      };
    },

    async remove(game: string, sourceSha256: string): Promise<void> {
      await request(`api/v1/games/${encodeURIComponent(game)}/builds/${sourceSha256}`, { method: "DELETE" }, true);
    },
  };
}

export type CatalogueClient = ReturnType<typeof createCatalogueClient>;
