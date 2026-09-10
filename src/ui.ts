import { playPublicationAction, type Catalogue, type CatalogueGame, type CatalogueVersion } from "./model.ts";

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[character] ?? character);
}

function icon(name: "game" | "download" | "bug" | "expand" | "reload" | "external" | "arrow" | "trash" | "store"): string {
  const paths = {
    game: '<path d="M8 8h8l3 5v4a2 2 0 0 1 -2 2h-1l-2 -2h-4l-2 2h-1a2 2 0 0 1 -2 -2v-4l3 -5"/><path d="M9 12v3"/><path d="M7.5 13.5h3"/><path d="M15 13.5v.01"/><path d="M17 12.5v.01"/>',
    download: '<path d="M12 3v12"/><path d="M8 11l4 4l4 -4"/><path d="M5 21h14"/>',
    bug: '<path d="M9 9h6v6a3 3 0 0 1 -6 0v-6"/><path d="M12 3v4"/><path d="M8 9l-2 -2"/><path d="M16 9l2 -2"/><path d="M9 13h-4"/><path d="M19 13h-4"/><path d="M10 19l-2 2"/><path d="M14 19l2 2"/>',
    expand: '<path d="M4 8v-4h4"/><path d="M4 4l5 5"/><path d="M20 8v-4h-4"/><path d="M20 4l-5 5"/><path d="M4 16v4h4"/><path d="M4 20l5-5"/><path d="M20 16v4h-4"/><path d="M20 20l-5-5"/>',
    reload: '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/>',
    external: '<path d="M14 4h6v6"/><path d="M10 14l10 -10"/><path d="M20 14v5a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1h5"/>',
    arrow: '<path d="M5 12h14"/><path d="M13 6l6 6l-6 6"/>',
    trash: '<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M5 7l1 14h12l1 -14"/><path d="M9 7v-3h6v3"/>',
    store: '<path d="M4 10h16"/><path d="M5 10l1 -6h12l1 6"/><path d="M6 10v10h12v-10"/><path d="M9 14h6"/>',
  };
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

function gameArtwork(game: CatalogueGame, className: string): string {
  return `<span class="${className} game-monogram-fallback" aria-hidden="true">${escapeHtml(game.name.slice(0, 1).toUpperCase())}</span>`;
}

function dateTime(value?: string, empty = "Date unavailable"): string {
  if (!value) return escapeHtml(empty);
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return escapeHtml(empty);
  const fallback = date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `<time datetime="${escapeHtml(value)}" data-local-date-time>${escapeHtml(fallback)}</time>`;
}

function platforms(version: CatalogueVersion): Array<"web" | "apk"> {
  return [version.web ? "web" : undefined, version.apk ? "apk" : undefined]
    .filter((value): value is "web" | "apk" => Boolean(value));
}

function availabilityLabel(version: CatalogueVersion): string {
  const available = platforms(version);
  if (available.length === 2) return "Web + APK";
  if (available.length === 0) return "No artifact";
  return available[0] === "web" ? "Web only" : "APK only";
}

function newestBuild(game: CatalogueGame): CatalogueVersion | undefined {
  return [...game.versions].sort((left, right) => {
    const byBuildTime = Date.parse(right.builtAt) - Date.parse(left.builtAt);
    return Number.isNaN(byBuildTime) || byBuildTime === 0 ? right.versionCode - left.versionCode : byBuildTime;
  })[0];
}

function buildTimestamp(version?: CatalogueVersion): number {
  const timestamp = Date.parse(version?.builtAt ?? "");
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

type HomeEvent = {
  game: CatalogueGame;
  version: CatalogueVersion;
  kind: "catalogue" | "play";
  at: string;
};

function cataloguePublishedAt(version: CatalogueVersion): string {
  const uploads = [version.web?.uploadedAt, version.apk?.uploadedAt, version.playArtifact?.uploadedAt]
    .filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)));
  return uploads.sort((left, right) => Date.parse(left) - Date.parse(right))[0] ?? version.builtAt;
}

function latestEvents(catalogue: Catalogue, limit = 8): HomeEvent[] {
  return catalogue.games.flatMap((game) => game.versions.flatMap((version): HomeEvent[] => {
    const events: HomeEvent[] = [{ game, version, kind: "catalogue", at: cataloguePublishedAt(version) }];
    if (version.playPublication?.status === "succeeded" && version.playPublication.completedAt) {
      events.push({ game, version, kind: "play", at: version.playPublication.completedAt });
    }
    return events;
  })).sort((left, right) => Date.parse(right.at) - Date.parse(left.at)).slice(0, limit);
}

function homeActivity(catalogue: Catalogue): string {
  const events = latestEvents(catalogue);
  if (events.length === 0) return '<p class="home-activity-empty">Actions appear after the first release.</p>';
  return events.map(({ game, version, kind, at }) => {
    const label = kind === "play" ? "Published to Google Play" : "Release published to catalogue";
    return `<a class="home-event home-event-${kind}" href="/games/${encodeURIComponent(game.slug)}/builds/${version.id}">
        <span class="home-event-top"><strong>${escapeHtml(game.name)}</strong><span>v${escapeHtml(version.version)}</span></span>
        <span class="home-event-action"><span class="home-event-dot" aria-hidden="true"></span>${label}</span>
        <span class="home-event-time">${dateTime(at)}</span>
      </a>`;
  }).join("");
}

function gameAccent(slug: string): string {
  const accents = ["coral", "violet", "aqua", "citrus", "rose"];
  const hash = [...slug].reduce((value, character) => (value * 31 + character.charCodeAt(0)) >>> 0, 0);
  return accents[hash % accents.length] ?? accents[0]!;
}

function brand(): string {
  return `<a class="brand" href="/">${icon("game")}<span>Game Factory<small>Artifact catalogue</small></span></a>`;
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
  return game.versions.map((version) => `<a class="release-entry${version.id === selected.id ? " active" : ""}" href="/games/${encodeURIComponent(game.slug)}/builds/${version.id}" ${version.id === selected.id ? 'aria-current="page"' : ""}>
      <span class="release-entry-top"><strong>v${escapeHtml(version.version)}</strong><span>${availabilityLabel(version)}</span></span>
      <span class="release-entry-time">${dateTime(version.builtAt)}</span>
      <span class="release-entry-source"><code>${escapeHtml(version.sourceSha256.slice(0, 12))}</code></span>
    </a>`).join("");
}

function gameShell(game: CatalogueGame, selected: CatalogueVersion, content: string): string {
  const navigation = releaseNavigation(game, selected);
  return document(`<div class="game-layout">
    <aside class="release-sidebar" aria-label="Builds">
      ${brand()}
      <div class="release-sidebar-heading"><span>${escapeHtml(game.name)}</span><strong>Builds</strong></div>
      <nav>${navigation}</nav>
      <div class="sidebar-foot"><span class="status-dot"></span>Persistent catalogue storage</div>
    </aside>
    <main class="catalogue-main">
      <a class="mobile-home" href="/">${icon("arrow")} All games</a>
      <details class="mobile-releases"><summary><span>v${escapeHtml(selected.version)}</span><small>${availabilityLabel(selected)}</small></summary><nav>${navigation}</nav></details>
      ${content}
    </main>
  </div>`, `${game.name} · v${selected.version}`, "game-document");
}

export function renderHome(catalogue: Catalogue): string {
  const totalBuilds = catalogue.games.reduce((count, game) => count + game.versions.length, 0);
  const activity = homeActivity(catalogue);
  const games = catalogue.games
    .map((game) => ({ game, latest: newestBuild(game) }))
    .sort((left, right) => buildTimestamp(right.latest) - buildTimestamp(left.latest))
    .map(({ game, latest }) => {
      const accent = gameAccent(game.slug);
      const body = `<div class="game-card-visual">
          <span class="artifact-state"><span></span>${latest ? "Build ready" : "Awaiting build"}</span>
          ${gameArtwork(game, "game-card-monogram")}
          <span class="cartridge-line line-one"></span><span class="cartridge-line line-two"></span>
          <strong class="version-stamp">${latest ? `v${escapeHtml(latest.version)}` : "No release"}</strong>
        </div>
        <div class="game-card-body">
          <header><div><p class="eyebrow">${escapeHtml(game.status)}</p><h2>${escapeHtml(game.name)}</h2></div><span class="game-arrow">${icon("arrow")}</span></header>
          <div class="platform-list">${latest ? platforms(latest).map((platform) => `<span>${platform === "web" ? "Web build" : "Android APK"}</span>`).join("") || "<span>Metadata only</span>" : "<span>No artifacts</span>"}</div>
          <dl class="game-card-meta"><div><dt>Built</dt><dd>${dateTime(latest?.builtAt, "Not yet")}</dd></div><div><dt>Build</dt><dd>${latest ? escapeHtml(String(latest.versionCode)) : "—"}</dd></div></dl>
          <footer><span>Games Factory</span><code>${latest ? escapeHtml(latest.sourceSha256.slice(0, 10)) : "—"}</code></footer>
        </div>`;
      const content = latest
        ? `<a class="game-card-link" href="/games/${encodeURIComponent(game.slug)}/builds/${latest.id}">${body}</a>`
        : `<div class="game-card-link game-card-disabled">${body}</div>`;
      return `<article class="game-card accent-${accent}" data-game-card data-name="${escapeHtml(game.name.toLocaleLowerCase())}" data-built-at="${escapeHtml(latest?.builtAt ?? "")}">${content}</article>`;
    }).join("");
  const gameLabel = `${catalogue.games.length} ${catalogue.games.length === 1 ? "game" : "games"}`;
  const buildLabel = `${totalBuilds} ${totalBuilds === 1 ? "build" : "builds"}`;
  return document(`<div class="home-layout">
    <aside class="home-sidebar">
      ${brand()}
      <div class="home-sidebar-heading"><p class="eyebrow">Catalogue</p><strong>Games</strong><span>${gameLabel}<br>${buildLabel}</span></div>
      <section class="home-activity" aria-labelledby="latest-actions-title">
        <h2 id="latest-actions-title">Latest actions</h2>
        <nav aria-label="Latest catalogue actions">${activity}</nav>
      </section>
      <div class="sidebar-foot"><span class="status-dot"></span>Persistent catalogue storage</div>
    </aside>
    <main class="home-workspace">
      <header class="home-toolbar"><div><p class="eyebrow">Game library</p><h1>Games</h1><p>${gameLabel} · ${buildLabel}</p></div>
        <label class="sort-control"><span>Sort by</span><select id="game-sort"><option value="newest" selected>Newest build</option><option value="oldest">Oldest build</option><option value="name-asc">Name A–Z</option><option value="name-desc">Name Z–A</option></select></label>
      </header>
      <section class="game-grid" id="game-list" aria-label="Games">${games || '<div class="empty-state"><h2>No artifacts published</h2><p>Publish a Games Factory build through the catalogue HTTP interface.</p></div>'}</section>
    </main>
  </div>`, "Games catalogue", "home-document");
}

export function renderGame(
  _catalogue: Catalogue,
  game: CatalogueGame,
  selected: CatalogueVersion,
  options: { playPublishingConfigured?: boolean } = {},
): string {
  const availablePlatforms = platforms(selected);
  const download = selected.apk
    ? `<a class="btn btn-primary" href="/downloads/${encodeURIComponent(game.slug)}/${selected.id}/apk">${icon("download")} Download APK</a>`
    : "";
  const issue = game.issueUrl
    ? `<a class="btn btn-outline-secondary" href="${escapeHtml(game.issueUrl)}" target="_blank" rel="noopener noreferrer">${icon("bug")} Report a bug</a>`
    : "";
  const action = playPublicationAction(selected, Boolean(options.playPublishingConfigured));
  let playPublish: string;
  if (!action.enabled) {
    playPublish = `<button class="btn btn-outline-secondary" type="button" disabled title="${escapeHtml(action.reason ?? "Publication is unavailable")}">${icon("store")} ${escapeHtml(action.label)}${action.label === "Publishing to Google Play" ? "…" : ""}</button>`;
  } else {
    playPublish = `<button class="btn btn-outline-secondary" type="button" data-publish-play data-publish-url="/api/v1/games/${encodeURIComponent(game.slug)}/builds/${selected.id}/play-publications">${icon("store")} ${escapeHtml(action.label)}</button>`;
  }
  const remove = selected.playArtifact
    ? `<button class="btn btn-outline-danger" type="button" disabled title="Finalized Google Play candidates are immutable">${icon("trash")} Remove artifact</button>`
    : `<button class="btn btn-outline-danger" type="button" data-remove-build data-delete-url="/api/v1/games/${encodeURIComponent(game.slug)}/builds/${selected.id}">${icon("trash")} Remove artifact</button>`;
  const tags = [game.status, "Games Factory", ...availablePlatforms.map((platform) => platform === "web" ? "Web build" : "Android APK"), ...(selected.playArtifact ? ["Google Play AAB"] : []), `Build ${selected.versionCode}`];
  const separateWindow = selected.web
    ? `<a class="new-window-link" href="/play/${encodeURIComponent(game.slug)}/${selected.id}/" target="_blank" rel="noopener noreferrer" title="Open game in a separate window">${icon("external")} Open in new window</a>`
    : "";
  const player = selected.web
    ? `<iframe id="game-player" title="Play ${escapeHtml(game.name)} version ${escapeHtml(selected.version)}" src="/play/${encodeURIComponent(game.slug)}/${selected.id}/" sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"></iframe>`
    : `<div class="player-unavailable"><span class="unavailable-icon">!</span><h2>Browser build unavailable</h2><p>This Games Factory build currently contains only a qualified Android APK.</p></div>`;
  return gameShell(game, selected, `<header class="game-header"><div class="game-identity">${gameArtwork(game, "game-page-icon")}<div><p class="eyebrow">v${escapeHtml(selected.version)} · Built ${dateTime(selected.builtAt)}</p><h1>${escapeHtml(game.name)}</h1><div class="tag-list">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div></div></div><div class="header-actions">${download}${playPublish}${remove}${issue}</div></header>
    <section class="player-card card"><div class="player-toolbar"><span>Browser build · v${escapeHtml(selected.version)}</span><div class="player-actions">${separateWindow}<button class="icon-button" id="reload-player" type="button" aria-label="Reload game" ${selected.web ? "" : "disabled"}>${icon("reload")}</button><button class="icon-button" id="expand-player" type="button" aria-label="Enter fullscreen" ${selected.web ? "" : "disabled"}>${icon("expand")}</button></div></div><div class="player-frame">${player}</div></section>`);
}

export function renderNotFound(_catalogue: Catalogue): string {
  return document(`<div class="home-layout"><aside class="home-sidebar">${brand()}<div class="sidebar-foot"><span class="status-dot"></span>Persistent catalogue storage</div></aside><main class="home-workspace"><div class="not-found"><div class="eyebrow">404</div><h1>That artifact is not in the catalogue</h1><p>Return to the catalogue and choose an available Games Factory build.</p><a class="btn btn-primary" href="/">Back to catalogue</a></div></main></div>`, "Artifact not found", "home-document");
}
