import type { Catalogue, CatalogueGame, CatalogueVersion, ChangeEntry } from "./model.ts";

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[character] ?? character);
}

function icon(name: "game" | "download" | "bug" | "expand" | "reload" | "external"): string {
  const paths = {
    game: '<path d="M8 8h8l3 5v4a2 2 0 0 1 -2 2h-1l-2 -2h-4l-2 2h-1a2 2 0 0 1 -2 -2v-4l3 -5"/><path d="M9 12v3"/><path d="M7.5 13.5h3"/><path d="M15 13.5v.01"/><path d="M17 12.5v.01"/>',
    download: '<path d="M12 3v12"/><path d="M8 11l4 4l4 -4"/><path d="M5 21h14"/>',
    bug: '<path d="M9 9h6v6a3 3 0 0 1 -6 0v-6"/><path d="M12 3v4"/><path d="M8 9l-2 -2"/><path d="M16 9l2 -2"/><path d="M9 13h-4"/><path d="M19 13h-4"/><path d="M10 19l-2 2"/><path d="M14 19l2 2"/>',
    expand: '<path d="M4 8v-4h4"/><path d="M4 4l5 5"/><path d="M20 8v-4h-4"/><path d="M20 4l-5 5"/><path d="M4 16v4h4"/><path d="M4 20l5-5"/><path d="M20 16v4h-4"/><path d="M20 20l-5-5"/>',
    reload: '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/>',
    external: '<path d="M14 4h6v6"/><path d="M10 14l10 -10"/><path d="M20 14v5a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1h5"/>',
  };
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

function gameArtwork(game: CatalogueGame, className: string): string {
  if (game.icon) {
    return `<img class="${className}" src="/games/${encodeURIComponent(game.slug)}/icon" alt="">`;
  }
  return `<span class="${className} game-monogram-fallback" aria-hidden="true">${escapeHtml(game.name.slice(0, 1).toUpperCase())}</span>`;
}

function generatedTime(version: CatalogueVersion): string {
  if (!version.generatedAt) return "Generation time unavailable";
  const value = new Date(version.generatedAt);
  const fallback = value.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
  return `Generated <time datetime="${escapeHtml(version.generatedAt)}" data-local-date-time>${escapeHtml(fallback)}</time>`;
}

function gameNav(catalogue: Catalogue, selectedSlug?: string): string {
  return catalogue.games.map((game) => {
    const available = game.versions.filter((version) => version.availability === "available").length;
    return `<a class="catalogue-game ${game.slug === selectedSlug ? "active" : ""}" href="/games/${encodeURIComponent(game.slug)}">
      ${gameArtwork(game, "game-nav-icon")}
      <span class="game-label"><strong>${escapeHtml(game.name)}</strong><small>${available} playable ${available === 1 ? "version" : "versions"}</small></span>
    </a>`;
  }).join("");
}

function shell(catalogue: Catalogue, selectedSlug: string | undefined, content: string): string {
  const navigation = gameNav(catalogue, selectedSlug);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${selectedSlug ? "Game test bench" : "Games catalogue"}</title>
  <link rel="stylesheet" href="/assets/tabler.css">
  <link rel="stylesheet" href="/assets/catalogue.css">
</head>
<body>
  <div class="catalogue-layout">
    <aside class="catalogue-sidebar" aria-label="Games catalogue">
      <a class="brand" href="/">${icon("game")}<span>Game Factory<small>Test catalogue</small></span></a>
      <nav>${navigation}</nav>
      <div class="sidebar-foot"><span class="status-dot"></span>Repository connected</div>
    </aside>
    <main class="catalogue-main">
      <details class="mobile-games">
        <summary>${icon("game")} Games</summary>
        <nav>${navigation}</nav>
      </details>
      ${content}
    </main>
  </div>
  <script type="module" src="/assets/app.js"></script>
</body>
</html>`;
}

export function renderHome(catalogue: Catalogue): string {
  const cards = catalogue.games.map((game) => {
    const playable = game.versions.filter((version) => version.availability === "available");
    const latest = playable[0];
    const screenshot = game.screenshot
      ? `<div class="game-card-media"><img src="/games/${encodeURIComponent(game.slug)}/screenshot" alt="${escapeHtml(game.name)} gameplay screenshot"></div>`
      : "";
    return `<article class="card game-card">
      ${screenshot}
      <div class="card-body">
        <div class="eyebrow">${escapeHtml(game.status)}</div>
        <h2>${escapeHtml(game.name)}</h2>
        <p>${game.versions.length} discovered ${game.versions.length === 1 ? "build" : "builds"}, ${playable.length} ready for browser testing.</p>
        <a class="btn btn-primary" href="/games/${encodeURIComponent(game.slug)}${latest ? `/versions/${encodeURIComponent(latest.version)}` : ""}">Open game</a>
      </div>
    </article>`;
  }).join("");
  return shell(catalogue, undefined, `<header class="page-intro"><div><div class="eyebrow">QA workspace</div><h1>Choose a game to test</h1><p>Play a retained build, inspect what changed, or download its matching APK.</p></div></header><section class="game-grid">${cards}</section>`);
}

function availabilityLabel(version: CatalogueVersion): string {
  const prefix = artifactOriginKind(version) === "worktree" ? "Pre-release · " : "";
  if (version.manifest) return "Published · Web + APK";
  if (version.filesystemWeb && version.filesystemApk) return `${prefix}Web + APK`;
  if (version.filesystemWeb) return `${prefix}Web only`;
  if (version.filesystemApk) return `${prefix}APK only`;
  if (version.availability === "quarantined") return "Quarantined";
  return "Not published";
}

function artifactOriginKind(version: CatalogueVersion): "repository" | "worktree" | undefined {
  return version.filesystemWeb?.origin.kind ?? version.filesystemApk?.origin.kind;
}

function artifactOrigin(version: CatalogueVersion): string | undefined {
  return version.filesystemWeb?.origin.label ?? version.filesystemApk?.origin.label;
}

function artifactSources(version: CatalogueVersion): string {
  const sources = [
    version.filesystemWeb ? `web ${version.filesystemWeb.sourceSha256.slice(0, 8)}` : undefined,
    version.filesystemApk ? `APK ${version.filesystemApk.sourceSha256.slice(0, 8)}` : undefined,
  ].filter((value): value is string => Boolean(value));
  return sources.length > 0 ? ` · ${sources.map(escapeHtml).join(" · ")}` : "";
}

function renderChanges(changes: ChangeEntry[], version: CatalogueVersion): string {
  if (!version.gitCommit) return `<div class="empty-state"><h3>No Git commit is linked</h3><p>This filesystem web build is playable, but has no matching release commit for its changelog.</p></div>`;
  if (changes.length === 0) return `<div class="empty-state"><h3>No game-specific commits found</h3><p>The retained build points to commit <code>${escapeHtml(version.gitCommit.slice(0, 12))}</code>.</p></div>`;
  return `<ol class="change-list">${changes.map((change) => `<li><span class="commit-mark"></span><div><strong>${escapeHtml(change.subject)}</strong><p><code>${escapeHtml(change.hash.slice(0, 8))}</code> · ${escapeHtml(change.author)} · <time datetime="${escapeHtml(change.date)}">${escapeHtml(new Date(change.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))}</time></p></div></li>`).join("")}</ol>`;
}

export function renderGame(catalogue: Catalogue, game: CatalogueGame, selected: CatalogueVersion, changes: ChangeEntry[]): string {
  const options = game.versions.map((version) => {
    const origin = artifactOrigin(version);
    return `<option value="${escapeHtml(version.version)}" ${version.version === selected.version ? "selected" : ""}>v${escapeHtml(version.version)} — ${availabilityLabel(version)}${origin ? ` — ${escapeHtml(origin)}` : ""}</option>`;
  }).join("");
  const issue = catalogue.issueUrl
    ? `<a class="btn btn-outline-secondary" href="${escapeHtml(catalogue.issueUrl)}" target="_blank" rel="noopener noreferrer">${icon("bug")} Report a bug</a>`
    : `<button class="btn btn-outline-secondary" disabled title="Git origin is not a supported GitHub repository">${icon("bug")} Report a bug</button>`;
  const download = selected.manifest || selected.filesystemApk
    ? `<a class="btn btn-primary" href="/downloads/${encodeURIComponent(game.slug)}/${encodeURIComponent(selected.version)}/apk">${icon("download")} Download APK</a>`
    : "";
  const actions = `${download}${issue}`;
  const player = selected.availability === "available"
    ? `<iframe id="game-player" title="Play ${escapeHtml(game.name)} version ${escapeHtml(selected.version)}" src="/play/${encodeURIComponent(game.slug)}/${encodeURIComponent(selected.version)}/" sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"></iframe>`
    : `<div class="player-unavailable"><span class="unavailable-icon">!</span><h2>Browser build unavailable</h2><p>${escapeHtml(selected.problem ?? (selected.filesystemApk ? "The verified APK is ready to download, but this build has no verified web artifact." : "No verified browser build has been published for this version."))}</p></div>`;
  const separateWindow = selected.availability === "available"
    ? `<a class="new-window-link" href="/play/${encodeURIComponent(game.slug)}/${encodeURIComponent(selected.version)}/" target="_blank" rel="noopener noreferrer" title="Open game in a separate window">${icon("external")} Open in new window</a>`
    : "";
  const latestChange = changes[0];
  const origin = artifactOrigin(selected);
  const changeSummary = latestChange
    ? `<span class="latest-change"><code>${escapeHtml(latestChange.hash.slice(0, 8))}</code> ${escapeHtml(latestChange.subject)}</span><span>${changes.length} ${changes.length === 1 ? "commit" : "commits"}</span>`
    : `<span>${changes.length} commits${selected.gitCommit ? ` · <code>${escapeHtml(selected.gitCommit.slice(0, 12))}</code>` : ""}</span>`;
  return shell(catalogue, game.slug, `
    <header class="game-header">
      <div class="game-identity">${gameArtwork(game, "game-page-icon")}<div><div class="eyebrow">${escapeHtml(game.status)} · ${escapeHtml(game.slug)}</div><h1>${escapeHtml(game.name)}</h1></div></div>
      <div class="header-actions">${actions}</div>
    </header>
    <section class="version-bar card" aria-label="Build selection">
      <label for="version-select">Test version</label>
      <select id="version-select" class="form-select" data-game="${escapeHtml(game.slug)}">${options}</select>
      <span class="version-state state-${selected.availability}">${availabilityLabel(selected)}</span>
      <span class="build-detail">Build ${selected.versionCode} · ${origin ? `${escapeHtml(origin)} · ` : ""}${generatedTime(selected)}${artifactSources(selected)}</span>
    </section>
    <section class="player-card card">
      <div class="player-toolbar"><span>Browser build · v${escapeHtml(selected.version)}${origin ? ` · ${escapeHtml(origin)}` : ""}</span><div class="player-actions">${separateWindow}
        <button class="icon-button" id="reload-player" type="button" aria-label="Reload game" ${selected.availability !== "available" ? "disabled" : ""}>${icon("reload")}</button>
        <button class="icon-button" id="expand-player" type="button" aria-label="Enter fullscreen" ${selected.availability !== "available" ? "disabled" : ""}>${icon("expand")}</button>
      </div></div>
      <div class="player-frame">${player}</div>
    </section>
    <details class="card changes-card">
      <summary><span><span class="eyebrow">Game-specific Git history</span><strong>Changes in v${escapeHtml(selected.version)}</strong></span><span class="changes-meta">${changeSummary}</span></summary>
      <div class="card-body">${renderChanges(changes, selected)}</div>
    </details>
  `);
}

export function renderNotFound(catalogue: Catalogue): string {
  return shell(catalogue, undefined, `<div class="not-found"><div class="eyebrow">404</div><h1>That build is not in the catalogue</h1><p>Choose one of the games on the left.</p><a class="btn btn-primary" href="/">Back to catalogue</a></div>`);
}
