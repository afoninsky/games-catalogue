const versionSelect = document.querySelector<HTMLSelectElement>("#version-select");
versionSelect?.addEventListener("change", () => {
  const game = versionSelect.dataset.game;
  if (game) window.location.assign(`/games/${encodeURIComponent(game)}/versions/${encodeURIComponent(versionSelect.value)}`);
});

const player = document.querySelector<HTMLIFrameElement>("#game-player");
document.querySelector("#reload-player")?.addEventListener("click", () => {
  if (player) player.src = player.src;
});
document.querySelector("#expand-player")?.addEventListener("click", async () => {
  if (player?.requestFullscreen) await player.requestFullscreen();
});

for (const element of Array.from(document.querySelectorAll<HTMLTimeElement>("time[data-local-date-time]"))) {
  const date = new Date(element.dateTime);
  if (!Number.isNaN(date.valueOf())) {
    element.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
    element.title = `Local time · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  }
}
