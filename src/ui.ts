import type { Catalogue, CatalogueGame, CatalogueVersion, ChangeEntry } from "./model.ts";

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[character] ?? character);
}

function icon(name: "game" | "download" | "bug" | "expand" | "reload" | "external" | "arrow" | "branch"): string {
  const paths = {
    game: '<path d="M8 8h8l3 5v4a2 2 0 0 1 -2 2h-1l-2 -2h-4l-2 2h-1a2 2 0 0 1 -2 -2v-4l3 -5"/><path d="M9 12v3"/><path d="M7.5 13.5h3"/><path d="M15 13.5v.01"/><path d="M17 12.5v.01"/>',
    download: '<path d="M12 3v12"/><path d="M8 11l4 4l4 -4"/><path d="M5 21h14"/>',
    bug: '<path d="M9 9h6v6a3 3 0 0 1 -6 0v-6"/><path d="M12 3v4"/><path d="M8 9l-2 -2"/><path d="M16 9l2 -2"/><path d="M9 13h-4"/><path d="M19 13h-4"/><path d="M10 19l-2 2"/><path d="M14 19l2 2"/>',
    expand: '<path d="M4 8v-4h4"/><path d="M4 4l5 5"/><path d="M20 8v-4h-4"/><path d="M20 4l-5 5"/><path d="M4 16v4h4"/><path d="M4 20l5-5"/><path d="M20 16v4h-4"/><path d="M20 20l-5-5"/>',
    reload: '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/>',
    external: '<path d="M14 4h6v6"/><path d="M10 14l10 -10"/><path d="M20 14v5a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1h5"/>',
    arrow: '<path d="M5 12h14"/><path d="M13 6l6 6l-6 6"/>',
    branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1 -9 9"/>',
  };
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

function gameArtwork(game: CatalogueGame, className: string): string {
  if (game.icon) return `<img class="${className}" src="/games/${encodeURIComponent(game.slug)}/icon" alt="">`;
  return `<span class="${className} game-monogram-fallback" aria-hidden="true">${escapeHtml(game.name.slice(0, 1).toUpperCase())}</span>`;
}

function dateTime(value?: string, empty = "Date unavailable"): string {
  if (!value) return escapeHtml(empty);
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return escapeHtml(empty);
  const fallback = date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `<time datetime="${escapeHtml(value)}" data-local-date-time>${escapeHtml(fallback)}</time>`;
}

function releaseDate(version: CatalogueVersion): string | undefined {
  return version.manifest?.publishedAt ?? version.builtAt;
}

function platforms(version: CatalogueVersion): Array<"web" | "apk"> {
  return [
    version.manifest || version.filesystemWeb || version.knownPlatforms?.includes("web") ? "web" : undefined,
    version.manifest || version.filesystemApk || version.knownPlatforms?.includes("apk") ? "apk" : undefined,
  ].filter((value): value is "web" | "apk" => Boolean(value));
}

function availabilityLabel(version: CatalogueVersion): string {
  if (!version.source.reachable || version.availability === "unreachable") return "Unavailable";
  if (version.availability === "quarantined") return "Quarantined";
  const available = platforms(version);
  if (available.length === 2) return "Web + APK";
  if (available[0] === "web") return "Web only";
  if (available[0] === "apk") return "APK only";
  return "Not published";
}

function sourceName(version: CatalogueVersion): string | undefined {
  if (version.source.kind !== "worktree") return undefined;
  return version.source.branch ?? version.source.label.replace(/^Worktree\s*·\s*/, "");
}

function brand(): string {
  return `<a class="brand" href="/">${icon("game")}<span>Game Factory<small>Build catalogue</small></span></a>`;
}

function document(content: string, title: string, layoutClass: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/assets/tabler.css">
  <link rel="stylesheet" href="/assets/catalogue.css">
</head>
<body class="${layoutClass}">${content}<script type="module" src="/assets/app.js"></script></body>
</html>`;
}

function releaseNavigation(game: CatalogueGame, selected: CatalogueVersion): string {
  return game.versions.map((version) => {
    const worktree = sourceName(version);
    const unavailable = !version.source.reachable || version.availability === "unreachable";
    return `<a class="release-entry${version.id === selected.id ? " active" : ""}${unavailable ? " unavailable" : ""}" href="/games/${encodeURIComponent(game.slug)}/versions/${encodeURIComponent(version.id)}" ${version.id === selected.id ? 'aria-current="page"' : ""}>
      <span class="release-entry-top"><strong>v${escapeHtml(version.version)}</strong><span>${availabilityLabel(version)}</span></span>
      <span class="release-entry-time">${dateTime(releaseDate(version))}</span>
      ${worktree ? `<span class="release-entry-worktree">${icon("branch")}${escapeHtml(worktree)}</span>` : ""}
    </a>`;
  }).join("");
}

function gameShell(game: CatalogueGame, selected: CatalogueVersion, content: string): string {
  const navigation = releaseNavigation(game, selected);
  return document(`<div class="game-layout">
    <aside class="release-sidebar" aria-label="Releases">
      ${brand()}
      <div class="release-sidebar-heading"><span>${escapeHtml(game.name)}</span><strong>Releases</strong></div>
      <nav>${navigation}</nav>
      <div class="sidebar-foot"><span class="status-dot"></span>Updates every minute</div>
    </aside>
    <main class="catalogue-main">
      <a class="mobile-home" href="/">${icon("arrow")} All games</a>
      <details class="mobile-releases">
        <summary><span>v${escapeHtml(selected.version)}</span><small>${availabilityLabel(selected)}</small></summary>
        <nav>${navigation}</nav>
      </details>
      ${content}
    </main>
  </div>`, `${game.name} · v${selected.version}`, "game-document");
}

export function renderHome(catalogue: Catalogue): string {
  const games = catalogue.games.map((game) => {
    const latest = game.versions[0];
    const unavailable = latest && (!latest.source.reachable || latest.availability === "unreachable");
    const release = latest
      ? `<span class="game-release"><small>Latest release</small><strong>v${escapeHtml(latest.version)}</strong></span><span class="game-release-date"><small>${latest.manifest ? "Released" : "Built"}</small>${dateTime(releaseDate(latest))}</span>`
      : `<span class="game-release empty"><small>Latest release</small><strong>No builds</strong></span>`;
    const href = latest ? `/games/${encodeURIComponent(game.slug)}/versions/${encodeURIComponent(latest.id)}` : `/games/${encodeURIComponent(game.slug)}`;
    return `<article class="game-row${unavailable ? " unavailable" : ""}"><a class="game-row-link" href="${href}">
      <span class="game-row-identity">${gameArtwork(game, "game-list-icon")}<span><strong>${escapeHtml(game.name)}</strong><small>${escapeHtml(game.status)}</small></span></span>
      ${release}${unavailable ? '<span class="game-availability">Unavailable</span>' : ""}<span class="game-open">Open game ${icon("arrow")}</span>
    </a></article>`;
  }).join("");
  return document(`<main class="home-main"><header class="home-header">${brand()}<div><p class="eyebrow">Test bench</p><h1>Playable builds, in order.</h1><p>Open the latest release or step back through any retained build.</p></div></header><section class="game-list" aria-label="Games">${games || '<div class="empty-state"><h2>No games discovered</h2><p>Build a game to add it to the catalogue.</p></div>'}</section></main>`, "Games catalogue", "home-document");
}

function renderChanges(changes: ChangeEntry[], version: CatalogueVersion): string {
  if (!version.gitCommit) return `<div class="empty-state"><h3>No Git commit is linked</h3><p>This build has no revision for its history.</p></div>`;
  if (changes.length === 0) return `<div class="empty-state"><h3>No game-specific commits found</h3><p>The build points to <code>${escapeHtml(version.gitCommit.slice(0, 12))}</code>.</p></div>`;
  return `<ol class="change-list">${changes.map((change) => `<li><span class="commit-mark"></span><div><strong>${escapeHtml(change.subject)}</strong><p><code>${escapeHtml(change.hash.slice(0, 8))}</code> · ${escapeHtml(change.author)} · ${dateTime(change.date)}</p></div></li>`).join("")}</ol>`;
}

export function renderGame(catalogue: Catalogue, game: CatalogueGame, selected: CatalogueVersion, changes: ChangeEntry[]): string {
  const availablePlatforms = platforms(selected);
  const webAvailable = selected.source.reachable && selected.availability === "available" && Boolean(selected.manifest || selected.filesystemWeb);
  const apkKnown = availablePlatforms.includes("apk");
  const apkAvailable = selected.source.reachable && Boolean(selected.manifest || selected.filesystemApk);
  const issue = catalogue.issueUrl
    ? `<a class="btn btn-outline-secondary" href="${escapeHtml(catalogue.issueUrl)}" target="_blank" rel="noopener noreferrer">${icon("bug")} Report a bug</a>`
    : `<button class="btn btn-outline-secondary" disabled title="Git origin is not a supported GitHub repository">${icon("bug")} Report a bug</button>`;
  const download = apkAvailable
    ? `<a class="btn btn-primary" href="/downloads/${encodeURIComponent(game.slug)}/${encodeURIComponent(selected.id)}/apk">${icon("download")} Download APK</a>`
    : apkKnown ? `<button class="btn btn-primary" disabled title="The source worktree is unavailable">${icon("download")} Download APK</button>` : "";
  const tags = [game.status, selected.source.kind === "worktree" ? "Worktree" : "Published", ...availablePlatforms.map((platform) => platform === "web" ? "Web build" : "Android APK"), `Build ${selected.versionCode}`, selected.gitCommit?.slice(0, 8)].filter((value): value is string => Boolean(value));
  const separateWindow = webAvailable
    ? `<a class="new-window-link" href="/play/${encodeURIComponent(game.slug)}/${encodeURIComponent(selected.id)}/" target="_blank" rel="noopener noreferrer" title="Open game in a separate window">${icon("external")} Open in new window</a>`
    : "";
  const player = webAvailable
    ? `<iframe id="game-player" title="Play ${escapeHtml(game.name)} version ${escapeHtml(selected.version)}" src="/play/${encodeURIComponent(game.slug)}/${encodeURIComponent(selected.id)}/" sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"></iframe>`
    : `<div class="player-unavailable"><span class="unavailable-icon">!</span><h2>Browser build unavailable</h2><p>${escapeHtml(selected.problem ?? (selected.filesystemApk ? "The verified APK is ready, but this release has no web build." : "No verified browser build is available for this release."))}</p></div>`;
  const latestChange = changes[0];
  const changeSummary = latestChange
    ? `<span class="latest-change"><code>${escapeHtml(latestChange.hash.slice(0, 8))}</code> ${escapeHtml(latestChange.subject)}</span><span>${changes.length} ${changes.length === 1 ? "commit" : "commits"}</span>`
    : `<span>${changes.length} commits${selected.gitCommit ? ` · <code>${escapeHtml(selected.gitCommit.slice(0, 12))}</code>` : ""}</span>`;

  return gameShell(game, selected, `<header class="game-header"><div class="game-identity">${gameArtwork(game, "game-page-icon")}<div><p class="eyebrow">v${escapeHtml(selected.version)} · ${selected.manifest ? "Released" : "Built"} ${dateTime(releaseDate(selected))}</p><h1>${escapeHtml(game.name)}</h1><div class="tag-list">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div></div></div><div class="header-actions">${download}${issue}</div></header>
    <section class="player-card card"><div class="player-toolbar"><span>Browser build · v${escapeHtml(selected.version)}${sourceName(selected) ? ` · ${escapeHtml(sourceName(selected)!)}` : ""}</span><div class="player-actions">${separateWindow}<button class="icon-button" id="reload-player" type="button" aria-label="Reload game" ${webAvailable ? "" : "disabled"}>${icon("reload")}</button><button class="icon-button" id="expand-player" type="button" aria-label="Enter fullscreen" ${webAvailable ? "" : "disabled"}>${icon("expand")}</button></div></div><div class="player-frame">${player}</div></section>
    <details class="card changes-card"><summary><span><span class="eyebrow">Game-specific Git history</span><strong>Changes in v${escapeHtml(selected.version)}</strong></span><span class="changes-meta">${changeSummary}</span></summary><div class="card-body">${renderChanges(changes, selected)}</div></details>`);
}

export function renderNotFound(_catalogue: Catalogue): string {
  return document(`<main class="home-main"><header class="home-header">${brand()}</header><div class="not-found"><div class="eyebrow">404</div><h1>That build is not in the catalogue</h1><p>Return to the catalogue and choose an available release.</p><a class="btn btn-primary" href="/">Back to catalogue</a></div></main>`, "Build not found", "home-document");
}
