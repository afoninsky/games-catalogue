import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { changelog } from "./git.ts";
import { defaultVersion, findGame, findVersion } from "./catalogue.ts";
import { createCatalogueIndex, type CatalogueIndex } from "./catalogue-index.ts";
import type { Catalogue } from "./model.ts";
import { existingRegularFileInside, isSemver, isSlug } from "./paths.ts";
import { renderGame, renderHome, renderNotFound } from "./ui.ts";

export interface AppOptions {
  repoRoot: string;
  worktreesRoot?: string;
  catalogueRoot: string;
  runtimeRoot: string;
  catalogue?: Catalogue;
  catalogueIndex?: CatalogueIndex;
  worktreesHostRoot?: string;
  refreshIntervalMs?: number;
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

async function clientBundle(): Promise<Blob> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "client.ts")],
    target: "browser",
    minify: true,
  });
  if (!result.success || !result.outputs[0]) throw new Error("could not bundle catalogue client");
  return result.outputs[0];
}

export async function createApp(options: AppOptions): Promise<(request: Request) => Promise<Response>> {
  const index = options.catalogueIndex ?? (options.catalogue
    ? {
      current: () => options.catalogue!,
      status: () => ({ lastSuccessfulRefreshAt: new Date().toISOString(), lastRefreshDurationMs: 0 }),
      reconcile: async () => false,
      dispose: () => {},
    }
    : await createCatalogueIndex(options));
  const bundledClient = await clientBundle();
  const tablerCss = resolve(import.meta.dir, "../node_modules/@tabler/core/dist/css/tabler.min.css");
  const catalogueCss = join(import.meta.dir, "catalogue.css");

  const handleRequest = async (request: Request): Promise<Response> => {
    const catalogue = index.current();
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    const methodAllowed = request.method === "GET" || request.method === "HEAD";
    if (!methodAllowed) return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });

    if (url.pathname === "/healthz") {
      const playable = catalogue.games.reduce((sum, game) => sum + game.versions.filter((version) => version.availability === "available").length, 0);
      return Response.json({ status: "ok", games: catalogue.games.length, playableVersions: playable, refresh: index.status() }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=3600" } });
    }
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
      const artwork = segments[2] === "icon" ? game.icon : segments[2] === "screenshot" ? game.screenshot : undefined;
      if (segments.length === 3 && artwork) {
        try {
          const roots = {
            repository: artwork.repositoryRoot ?? options.repoRoot,
            runtime: options.runtimeRoot,
            catalogue: options.catalogueRoot,
          };
          const path = await existingRegularFileInside(roots[artwork.root], artwork.path);
          const file = Bun.file(path);
          if (!new Set(["image/png", "image/jpeg", "image/webp"]).has(file.type)) {
            return new Response("Not found", { status: 404 });
          }
          return new Response(request.method === "HEAD" ? null : file, {
            headers: {
              "content-type": file.type,
              "cache-control": "public, max-age=3600",
              "x-content-type-options": "nosniff",
            },
          });
        } catch {
          return new Response("Not found", { status: 404 });
        }
      }
      if (segments.length === 2) {
        const selected = defaultVersion(game);
        return selected ? redirect(`/games/${slug}/versions/${encodeURIComponent(selected.id)}`) : html(renderNotFound(catalogue), 404);
      }
      if (segments.length === 4 && segments[2] === "versions") {
        const versionName = decode(segments[3] ?? "");
        if (!versionName || !isSemver(versionName)) return html(renderNotFound(catalogue), 404);
        const selected = findVersion(game, versionName);
        if (!selected) return html(renderNotFound(catalogue), 404);
        const selectedIndex = game.versions.findIndex((version) => version.id === selected.id);
        const previous = [...game.versions].slice(selectedIndex + 1).find((version) => {
          if (!version.gitCommit || version.source.kind !== selected.source.kind) return false;
          if (selected.source.kind === "repository") return true;
          return version.source.registeredPath === selected.source.registeredPath;
        })?.gitCommit;
        const changes = selected.gitCommit ? changelog(options.repoRoot, slug, selected.gitCommit, previous) : [];
        return html(renderGame(catalogue, game, selected, changes));
      }
    }

    if (segments[0] === "downloads" && segments.length === 4 && segments[3] === "apk") {
      const slug = decode(segments[1] ?? "");
      const versionName = decode(segments[2] ?? "");
      if (!slug || !versionName || !isSlug(slug) || !isSemver(versionName)) return new Response("Not found", { status: 404 });
      const game = findGame(catalogue, slug);
      const version = game && findVersion(game, versionName);
      const apk = version?.manifest?.apk ?? version?.filesystemApk;
      if (!version || !apk || !version.source.reachable) return new Response("Not found", { status: 404 });
      try {
        const root = version.manifest ? options.catalogueRoot : version.filesystemApk?.repositoryRoot;
        if (!root) return new Response("Not found", { status: 404 });
        const path = await existingRegularFileInside(root, apk.path);
        const file = Bun.file(path);
        if (file.size !== apk.size) return new Response("Artifact quarantined", { status: 404 });
        return new Response(request.method === "HEAD" ? null : file, {
          headers: {
            "content-type": "application/vnd.android.package-archive",
            "content-length": String(file.size),
            "content-disposition": `attachment; filename="${apk.filename}"`,
            "cache-control": version.manifest ? "public, max-age=31536000, immutable" : "no-store",
            "x-content-type-options": "nosniff",
          },
        });
      } catch {
        return new Response("Artifact quarantined", { status: 404 });
      }
    }

    if (segments[0] === "play" && segments.length >= 3) {
      const slug = decode(segments[1] ?? "");
      const versionName = decode(segments[2] ?? "");
      if (!slug || !versionName || !isSlug(slug) || !isSemver(versionName)) return new Response("Not found", { status: 404 });
      const game = findGame(catalogue, slug);
      const version = game && findVersion(game, versionName);
      if (!version || !version.source.reachable || version.availability !== "available" || (!version.manifest && !version.filesystemWeb)) return new Response("Not found", { status: 404 });
      const requested = segments.slice(3).map((segment) => decode(segment)).join("/") || "index.html";
      if (requested.includes("..") || requested.includes("\\") || requested.includes("\0")) return new Response("Not found", { status: 404 });
      try {
        const contentRoot = version.filesystemWeb ? options.runtimeRoot : options.catalogueRoot;
        const contentPath = version.filesystemWeb?.contentPath ?? version.manifest?.web.contentPath;
        if (!contentPath) return new Response("Not found", { status: 404 });
        const path = await existingRegularFileInside(contentRoot, `${contentPath}/${requested}`);
        const file = Bun.file(path);
        const headers = new Headers(playHeaders);
        if (version.filesystemWeb) headers.set("cache-control", "no-store");
        headers.set("content-type", file.type || "application/octet-stream");
        if (requested === "index.html") {
          const base = `/play/${encodeURIComponent(slug)}/${encodeURIComponent(versionName)}/`;
          const source = await file.text();
          const transformed = source.replace(/<base\s+href=(['"])[^'"]*\1\s*\/?>/i, `<base href="${base}">`);
          headers.set("content-type", "text/html; charset=utf-8");
          headers.set("cache-control", "no-store");
          return new Response(request.method === "HEAD" ? null : transformed, { headers });
        }
        if (requested === "flutter_bootstrap.js") {
          const source = await file.text();
          const transformed = source.replace(
            "_flutter.buildConfig = {",
            '_flutter.buildConfig = {"useLocalCanvasKit":true,',
          );
          headers.set("content-type", "text/javascript; charset=utf-8");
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
      console.error(error instanceof Error ? error.message : "unexpected request failure");
      return new Response("Internal server error", {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }
  };
}

if (import.meta.main) {
  const repoRoot = resolve(process.env.GF_REPO_ROOT ?? join(import.meta.dir, "../../games-factory"));
  const worktreesRoot = process.env.GF_WORKTREES_ROOT ? resolve(process.env.GF_WORKTREES_ROOT) : undefined;
  const worktreesHostRoot = process.env.GF_WORKTREES_HOST_ROOT ? resolve(process.env.GF_WORKTREES_HOST_ROOT) : undefined;
  const catalogueRoot = resolve(process.env.GF_CATALOGUE_ROOT ?? join(repoRoot, ".gf", "catalogue", "v1"));
  const runtimeBase = resolve(process.env.GF_CATALOGUE_RUNTIME_ROOT ?? tmpdir());
  const runtimeRoot = await mkdtemp(join(runtimeBase, "games-catalogue-"));
  const fetch = await createApp({ repoRoot, worktreesRoot, worktreesHostRoot, catalogueRoot, runtimeRoot });
  const port = Number(process.env.PORT ?? "8080");
  const hostname = process.env.HOST ?? "127.0.0.1";
  Bun.serve({ hostname, port, fetch });
  console.log(`Games catalogue: http://${hostname}:${port}`);
  console.log(`Repository: ${repoRoot} (read-only at runtime)`);
  if (worktreesRoot) console.log(`Bound worktrees: ${worktreesRoot} (read-only at runtime)`);
}
