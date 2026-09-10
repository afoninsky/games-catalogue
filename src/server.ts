import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { defaultVersion, findGame, findVersion } from "./catalogue.ts";
import { CatalogueError, createCatalogueStore, type CatalogueStore, type UploadedFile } from "./catalogue-store.ts";
import { isSha256, isSlug } from "./paths.ts";
import { playPublicationAction } from "./model.ts";
import { renderGame, renderHome, renderNotFound } from "./ui.ts";

export interface AppOptions {
  dataRoot: string;
  store?: CatalogueStore;
  writeToken?: string;
  automationToken?: string;
  playPublisher?: PlayPublicationDispatcher;
  maxWebBytes?: number;
  maxApkBytes?: number;
  maxAabBytes?: number;
}

export interface PlayPublicationDispatcher {
  dispatch(publicationId: string): Promise<void>;
}

const htmlHeaders = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'self'; base-uri 'none'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

const playHeaders = {
  "cache-control": "public, max-age=31536000, immutable",
  "content-security-policy": "default-src 'self' blob: data:; base-uri 'self'; connect-src 'self' https://fonts.gstatic.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' blob: data:; media-src 'self' blob: data:; object-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-ancestors 'self'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: htmlHeaders });
}

function redirect(path: string): Response {
  return new Response(null, { status: 302, headers: { location: path, "cache-control": "no-store" } });
}

function decode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function tokenMatches(actual: string, expected: string): boolean {
  const actualHash = createHash("sha256").update(actual).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash);
}

function requireWriteAccess(request: Request, writeToken?: string): void {
  if (!writeToken) throw new RequestError(503, "catalogue writes are disabled");
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token || !tokenMatches(token, writeToken)) throw new RequestError(401, "unauthorized");
}

function requireAutomationAccess(request: Request, automationToken?: string): void {
  if (!automationToken) throw new RequestError(503, "catalogue automation is disabled");
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token || !tokenMatches(token, automationToken)) throw new RequestError(401, "unauthorized");
}

function requireSameOrigin(request: Request): void {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const allowedOrigins = new Set([url.origin]);
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim();
  const forwardedHost = (request.headers.get("x-forwarded-host") ?? request.headers.get("host"))?.split(",", 1)[0]?.trim();
  if ((forwardedProto === "https" || forwardedProto === "http") && forwardedHost && !/[\s/@]/.test(forwardedHost)) {
    try { allowedOrigins.add(new URL(`${forwardedProto}://${forwardedHost}`).origin); } catch {}
  }
  if ((!origin && fetchSite !== "same-origin") || (origin && !allowedOrigins.has(origin)) || (fetchSite && fetchSite !== "same-origin")) {
    throw new RequestError(403, "cross-origin publication requests are not allowed");
  }
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    throw new RequestError(415, "publication requests must use application/json");
  }
}

function n8nPublisher(urlValue: string, token: string): PlayPublicationDispatcher {
  const url = new URL(urlValue);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("CATALOGUE_N8N_PUBLISH_URL must use HTTPS, except for localhost development");
  }
  return {
    async dispatch(publicationId: string): Promise<void> {
      const response = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ publicationId }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`n8n rejected publication dispatch (${response.status})`);
    },
  };
}

async function jsonBody(request: Request): Promise<unknown> {
  const maximum = 256 * 1024;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maximum) throw new RequestError(413, "JSON body is too large");
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > maximum) throw new RequestError(413, "JSON body is too large");
  try {
    return JSON.parse(body);
  } catch {
    throw new RequestError(400, "request body is not valid JSON");
  }
}

async function receiveArtifact(request: Request, dataRoot: string, maximum: number): Promise<UploadedFile> {
  const expected = request.headers.get("x-checksum-sha256") ?? "";
  if (!isSha256(expected)) throw new RequestError(400, "X-Checksum-Sha256 must contain a lowercase SHA-256 digest");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maximum) throw new RequestError(413, "artifact exceeds the configured size limit");
  if (!request.body) throw new RequestError(400, "artifact body is required");
  const staging = join(dataRoot, "staging", `upload-${crypto.randomUUID()}`);
  await mkdir(join(dataRoot, "staging"), { recursive: true });
  const handle = await open(staging, "wx", 0o600);
  const reader = request.body.getReader();
  const hash = new Bun.CryptoHasher("sha256");
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new RequestError(413, "artifact exceeds the configured size limit");
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const result = await handle.write(value, offset, value.byteLength - offset);
        if (result.bytesWritten === 0) throw new Error("could not persist artifact upload");
        offset += result.bytesWritten;
      }
    }
    await handle.sync();
  } catch (error) {
    await reader.cancel().catch(() => {});
    await handle.close().catch(() => {});
    await rm(staging, { force: true });
    throw error;
  }
  await handle.close();
  const sha256 = hash.digest("hex");
  if (sha256 !== expected) {
    await rm(staging, { force: true });
    throw new RequestError(422, "artifact checksum does not match X-Checksum-Sha256");
  }
  return { path: staging, sha256, size };
}

async function clientBundle(): Promise<Blob> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "client.ts")],
    target: "browser",
    minify: true,
  });
  if (!result.success || !result.outputs[0]) throw new Error("could not bundle catalogue client");
  return result.outputs[0];
}

function errorResponse(error: unknown): Response {
  if (error instanceof RequestError) {
    return Response.json({ error: error.message }, { status: error.status, headers: { "cache-control": "no-store" } });
  }
  if (error instanceof CatalogueError) {
    const status = error.kind === "missing" ? 404 : error.kind === "conflict" ? 409 : 422;
    return Response.json({ error: error.message }, { status, headers: { "cache-control": "no-store" } });
  }
  console.error(error instanceof Error ? error.message : "unexpected request failure");
  return new Response("Internal server error", {
    status: 500,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export async function createApp(options: AppOptions): Promise<(request: Request) => Promise<Response>> {
  const store = options.store ?? await createCatalogueStore(options.dataRoot);
  const bundledClient = await clientBundle();
  const tablerCss = resolve(import.meta.dir, "../node_modules/@tabler/core/dist/css/tabler.min.css");
  const catalogueCss = join(import.meta.dir, "catalogue.css");
  const maxWebBytes = options.maxWebBytes ?? 512 * 1024 * 1024;
  const maxApkBytes = options.maxApkBytes ?? 512 * 1024 * 1024;
  const maxAabBytes = options.maxAabBytes ?? 512 * 1024 * 1024;

  const handleApi = async (request: Request, segments: string[]): Promise<Response | undefined> => {
    if (segments[0] !== "api" || segments[1] !== "v1") return undefined;
    if (request.method === "GET" && segments.length === 3 && segments[2] === "games") {
      return Response.json(await store.catalogue(), { headers: { "cache-control": "no-store" } });
    }
    if (segments[2] === "internal" && segments[3] === "play-publications") {
      requireAutomationAccess(request, options.automationToken);
      const publicationId = decode(segments[4] ?? "");
      if (!publicationId) return Response.json({ error: "not found" }, { status: 404 });
      if (request.method === "POST" && segments.length === 6 && segments[5] === "claim") {
        const result = await store.claimPlayPublication(publicationId);
        return Response.json(result, { headers: { "cache-control": "no-store" } });
      }
      if (request.method === "GET" && segments.length === 6 && segments[5] === "content") {
        const result = await store.readPlayPublication(publicationId);
        const path = await store.resolveStoredFile(result.artifact.path);
        const file = Bun.file(path);
        if (file.size !== result.artifact.size) return Response.json({ error: "artifact unavailable" }, { status: 404 });
        return new Response(file, {
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(file.size),
            "content-disposition": `attachment; filename="${result.artifact.filename}"`,
            "x-checksum-sha256": result.artifact.sha256,
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
      if (request.method === "POST" && segments.length === 6 && segments[5] === "succeeded") {
        return Response.json(await store.succeedPlayPublication(publicationId, await jsonBody(request)), { headers: { "cache-control": "no-store" } });
      }
      if (request.method === "POST" && segments.length === 6 && segments[5] === "failed") {
        return Response.json(await store.failPlayPublication(publicationId, await jsonBody(request)), { headers: { "cache-control": "no-store" } });
      }
      return Response.json({ error: "method or route not found" }, { status: 404 });
    }
    if (segments[2] !== "games") return Response.json({ error: "not found" }, { status: 404 });
    const slug = decode(segments[3] ?? "");
    if (!slug || !isSlug(slug)) return Response.json({ error: "not found" }, { status: 404 });
    if (request.method === "GET" && segments.length === 5 && segments[4] === "builds") {
      const game = findGame(await store.catalogue(), slug);
      return game ? Response.json(game, { headers: { "cache-control": "no-store" } }) : Response.json({ error: "not found" }, { status: 404 });
    }
    if (segments[4] !== "builds") return Response.json({ error: "not found" }, { status: 404 });
    const sourceSha256 = decode(segments[5] ?? "");
    if (!sourceSha256 || !isSha256(sourceSha256)) return Response.json({ error: "not found" }, { status: 404 });
    if (request.method === "GET" && segments.length === 6) {
      const game = findGame(await store.catalogue(), slug);
      const build = game && findVersion(game, sourceSha256);
      return build
        ? Response.json({
          ...build,
          playPublicationAction: playPublicationAction(build, Boolean(options.playPublisher)),
        }, { headers: { "cache-control": "no-store" } })
        : Response.json({ error: "not found" }, { status: 404 });
    }
    if (request.method === "POST" && segments.length === 7 && segments[6] === "play-publications") {
      requireSameOrigin(request);
      if (!options.playPublisher) throw new RequestError(503, "Google Play publishing is not configured");
      await jsonBody(request);
      const result = await store.requestPlayPublication(slug, sourceSha256);
      if (result.publication.status === "queued") {
        try {
          await options.playPublisher.dispatch(result.publication.id);
        } catch (error) {
          await store.failPlayPublication(result.publication.id, {
            error: error instanceof Error ? error.message : "could not dispatch publication",
          });
          throw new RequestError(502, "could not dispatch publication to n8n");
        }
      }
      return Response.json(result.publication, { status: result.created ? 202 : 200, headers: { "cache-control": "no-store" } });
    }
    requireWriteAccess(request, options.writeToken);
    if (request.method === "PUT" && segments.length === 6) {
      const result = await store.declareBuild(slug, sourceSha256, await jsonBody(request));
      return Response.json({ game: slug, sourceSha256, created: result.created }, { status: result.created ? 201 : 200 });
    }
    if (request.method === "PUT" && segments.length === 7 && segments[6] === "web") {
      const upload = await receiveArtifact(request, options.dataRoot, maxWebBytes);
      try {
        return Response.json(await store.publishWeb(slug, sourceSha256, upload), { status: 201 });
      } finally {
        await rm(upload.path, { force: true });
      }
    }
    if (request.method === "PUT" && segments.length === 8 && segments[6] === "android-debug" && segments[7] === "receipt") {
      return Response.json(await store.publishApkReceipt(slug, sourceSha256, await jsonBody(request)), { status: 201 });
    }
    if (request.method === "PUT" && segments.length === 8 && segments[6] === "android-debug" && segments[7] === "content") {
      const upload = await receiveArtifact(request, options.dataRoot, maxApkBytes);
      try {
        return Response.json(await store.publishApk(slug, sourceSha256, upload), { status: 201 });
      } finally {
        await rm(upload.path, { force: true });
      }
    }
    if (request.method === "PUT" && segments.length === 8 && segments[6] === "android-play" && segments[7] === "receipt") {
      return Response.json(await store.publishPlayReceipt(slug, sourceSha256, await jsonBody(request)), { status: 201 });
    }
    if (request.method === "PUT" && segments.length === 8 && segments[6] === "android-play" && segments[7] === "content") {
      const upload = await receiveArtifact(request, options.dataRoot, maxAabBytes);
      try {
        return Response.json(await store.publishPlayArtifact(slug, sourceSha256, upload), { status: 201 });
      } finally {
        await rm(upload.path, { force: true });
      }
    }
    if (request.method === "DELETE" && segments.length === 6) {
      return await store.removeBuild(slug, sourceSha256)
        ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
        : Response.json({ error: "not found" }, { status: 404 });
    }
    return Response.json({ error: "method or route not found" }, { status: 404 });
  };

  const handleRequest = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    const api = await handleApi(request, segments);
    if (api) return api;
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const catalogue = await store.catalogue();
    if (url.pathname === "/healthz") {
      const builds = catalogue.games.reduce((sum, game) => sum + game.versions.length, 0);
      return Response.json({ status: "ok", games: catalogue.games.length, builds }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=3600" } });
    if (url.pathname === "/assets/app.js") {
      return new Response(request.method === "HEAD" ? null : bundledClient, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" } });
    }
    if (url.pathname === "/assets/tabler.css" || url.pathname === "/assets/catalogue.css") {
      const file = Bun.file(url.pathname.endsWith("tabler.css") ? tablerCss : catalogueCss);
      return new Response(request.method === "HEAD" ? null : file, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" } });
    }
    if (url.pathname === "/") return html(renderHome(catalogue));

    if (segments[0] === "games" && segments.length >= 2) {
      const slug = decode(segments[1] ?? "");
      if (!slug || !isSlug(slug)) return html(renderNotFound(catalogue), 404);
      const game = findGame(catalogue, slug);
      if (!game) return html(renderNotFound(catalogue), 404);
      if (segments.length === 2) {
        const selected = defaultVersion(game);
        return selected ? redirect(`/games/${slug}/builds/${selected.id}`) : html(renderNotFound(catalogue), 404);
      }
      if (segments.length === 4 && segments[2] === "builds") {
        const sourceSha256 = decode(segments[3] ?? "");
        const selected = sourceSha256 && isSha256(sourceSha256) ? findVersion(game, sourceSha256) : undefined;
        return selected
          ? html(renderGame(catalogue, game, selected, { playPublishingConfigured: Boolean(options.playPublisher) }))
          : html(renderNotFound(catalogue), 404);
      }
    }

    if (segments[0] === "downloads" && segments.length === 4 && segments[3] === "apk") {
      const slug = decode(segments[1] ?? "");
      const sourceSha256 = decode(segments[2] ?? "");
      if (!slug || !sourceSha256 || !isSlug(slug) || !isSha256(sourceSha256)) return new Response("Not found", { status: 404 });
      const game = findGame(catalogue, slug);
      const version = game && findVersion(game, sourceSha256);
      if (!version?.apk) return new Response("Not found", { status: 404 });
      try {
        const path = await store.resolveStoredFile(version.apk.path);
        const file = Bun.file(path);
        if (file.size !== version.apk.size) return new Response("Artifact unavailable", { status: 404 });
        return new Response(request.method === "HEAD" ? null : file, {
          headers: {
            "content-type": "application/vnd.android.package-archive",
            "content-length": String(file.size),
            "content-disposition": `attachment; filename="${version.apk.filename}"`,
            "cache-control": "public, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          },
        });
      } catch {
        return new Response("Artifact unavailable", { status: 404 });
      }
    }

    if (segments[0] === "play" && segments.length >= 3) {
      const slug = decode(segments[1] ?? "");
      const sourceSha256 = decode(segments[2] ?? "");
      if (!slug || !sourceSha256 || !isSlug(slug) || !isSha256(sourceSha256)) return new Response("Not found", { status: 404 });
      const game = findGame(catalogue, slug);
      const version = game && findVersion(game, sourceSha256);
      if (!version?.web) return new Response("Not found", { status: 404 });
      const requestedParts = segments.slice(3).map((segment) => decode(segment));
      if (requestedParts.some((part) => part === undefined)) return new Response("Not found", { status: 404 });
      const requested = requestedParts.join("/") || "index.html";
      if (requested.includes("..") || requested.includes("\\") || requested.includes("\0")) return new Response("Not found", { status: 404 });
      try {
        const path = await store.resolveStoredFile(`${version.web.contentPath}/${requested}`);
        const file = Bun.file(path);
        const headers = new Headers(playHeaders);
        headers.set("content-type", file.type || "application/octet-stream");
        headers.set("content-length", String(file.size));
        if (requested === "index.html") {
          const base = `/play/${encodeURIComponent(slug)}/${encodeURIComponent(sourceSha256)}/`;
          const transformed = (await file.text()).replace(/<base\s+href=(['"])[^'"]*\1\s*\/?>/i, `<base href="${base}">`);
          headers.set("content-type", "text/html; charset=utf-8");
          headers.set("content-length", String(Buffer.byteLength(transformed)));
          headers.set("cache-control", "no-store");
          return new Response(request.method === "HEAD" ? null : transformed, { headers });
        }
        if (requested === "flutter_bootstrap.js") {
          const transformed = (await file.text()).replace("_flutter.buildConfig = {", '_flutter.buildConfig = {"useLocalCanvasKit":true,');
          headers.set("content-type", "text/javascript; charset=utf-8");
          headers.set("content-length", String(Buffer.byteLength(transformed)));
          headers.set("cache-control", "no-store");
          return new Response(request.method === "HEAD" ? null : transformed, { headers });
        }
        return new Response(request.method === "HEAD" ? null : file, { headers });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }
    return html(renderNotFound(catalogue), 404);
  };

  return async (request: Request): Promise<Response> => {
    try {
      return await handleRequest(request);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

if (import.meta.main) {
  const dataRoot = resolve(process.env.CATALOGUE_DATA_ROOT ?? join(import.meta.dir, "../data"));
  const maxWebBytes = Number(process.env.CATALOGUE_MAX_WEB_BYTES ?? 512 * 1024 * 1024);
  const maxApkBytes = Number(process.env.CATALOGUE_MAX_APK_BYTES ?? 512 * 1024 * 1024);
  const maxAabBytes = Number(process.env.CATALOGUE_MAX_AAB_BYTES ?? 512 * 1024 * 1024);
  const publisherUrl = process.env.CATALOGUE_N8N_PUBLISH_URL;
  const publisherToken = process.env.CATALOGUE_N8N_WEBHOOK_TOKEN;
  const automationToken = process.env.CATALOGUE_AUTOMATION_TOKEN;
  const fetch = await createApp({
    dataRoot,
    writeToken: process.env.CATALOGUE_WRITE_TOKEN,
    automationToken,
    playPublisher: publisherUrl && publisherToken && automationToken ? n8nPublisher(publisherUrl, publisherToken) : undefined,
    maxWebBytes,
    maxApkBytes,
    maxAabBytes,
  });
  const port = Number(process.env.PORT ?? "8080");
  const hostname = process.env.HOST ?? "127.0.0.1";
  // Bun rejects bodies above 128 MiB before fetch runs unless this listener-level
  // limit is raised alongside Catalogue's streamed artifact limits.
  const server = Bun.serve({ hostname, port, fetch, maxRequestBodySize: Math.max(maxWebBytes, maxApkBytes, maxAabBytes) });
  const shutdown = (): void => {
    server.stop(true);
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  console.log(`Games catalogue: http://${hostname}:${port}`);
  console.log(`Catalogue data: ${dataRoot}`);
  console.log(process.env.CATALOGUE_WRITE_TOKEN ? "Catalogue writes: enabled" : "Catalogue writes: disabled (CATALOGUE_WRITE_TOKEN is unset)");
  console.log(publisherUrl && publisherToken && automationToken
    ? "Google Play publishing: configured"
    : "Google Play publishing: disabled (n8n URL and credentials are required)");
}
