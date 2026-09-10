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

const gameSort = document.querySelector<HTMLSelectElement>("#game-sort");
const gameList = document.querySelector<HTMLElement>("#game-list");
gameSort?.addEventListener("change", () => {
  if (!gameList) return;
  const cards = Array.from(gameList.querySelectorAll<HTMLElement>("[data-game-card]"));
  const direction = gameSort.value === "oldest" || gameSort.value === "name-asc" ? 1 : -1;
  cards.sort((left, right) => {
    if (gameSort.value.startsWith("name")) {
      return direction * (left.dataset.name ?? "").localeCompare(right.dataset.name ?? "");
    }
    const leftTime = Date.parse(left.dataset.builtAt ?? "") || 0;
    const rightTime = Date.parse(right.dataset.builtAt ?? "") || 0;
    return direction * (leftTime - rightTime);
  });
  gameList.append(...cards);
});

document.querySelector<HTMLButtonElement>("[data-remove-build]")?.addEventListener("click", async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const url = button.dataset.deleteUrl;
  if (!url || !window.confirm("Permanently remove this build and its unreferenced artifacts from the catalogue?")) return;
  let token = window.sessionStorage.getItem("catalogue-write-token") ?? "";
  if (!token) token = window.prompt("Catalogue write token") ?? "";
  if (!token) return;
  button.disabled = true;
  try {
    const response = await fetch(url, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    if (response.status === 401) window.sessionStorage.removeItem("catalogue-write-token");
    if (!response.ok) {
      const value = await response.json().catch(() => ({ error: "Removal failed" })) as { error?: string };
      throw new Error(value.error ?? "Removal failed");
    }
    window.sessionStorage.setItem("catalogue-write-token", token);
    window.location.assign("/");
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Removal failed");
    button.disabled = false;
  }
});

document.querySelector<HTMLButtonElement>("[data-publish-play]")?.addEventListener("click", async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const url = button.dataset.publishUrl;
  if (!url) return;
  const original = button.innerHTML;
  button.disabled = true;
  button.textContent = "Publishing to Google Play…";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (!response.ok) {
      const value = await response.json().catch(() => ({ error: "Publication failed" })) as { error?: string };
      throw new Error(value.error ?? "Publication failed");
    }
    window.setTimeout(() => window.location.reload(), 1000);
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Publication failed");
    button.innerHTML = original;
    button.disabled = false;
  }
});
