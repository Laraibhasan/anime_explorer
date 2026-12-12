(() => {
  const isLoggedIn = document.body.dataset.loggedIn === "true";
  const onFavoritesPage = document.body.dataset.page === "favorites";

  // ---------- Toast message ----------
  const toast = document.getElementById("toast");
  let toastTimer;

  function showToast(message, link) {
    if (!toast) return;
    toast.replaceChildren(document.createTextNode(message));
    if (link) {
      const a = document.createElement("a");
      a.href = link.href;
      a.textContent = link.text;
      toast.append(a);
    }
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
  }

  // ---------- Details popup ----------
  const dialog = document.getElementById("animeDialog");
  const el = id => document.getElementById(id);

  function openDetails(anime) {
    if (!dialog) return;

    const banner = el("dialogBanner");
    banner.style.backgroundImage = anime.banner ? `url("${encodeURI(anime.banner)}")` : "";
    banner.style.setProperty("--dialog-color", anime.color || "#3a0a0d");

    const cover = el("dialogCover");
    cover.hidden = !anime.image;
    if (anime.image) cover.src = anime.image;

    el("dialogTitle").textContent = anime.title;

    const meta = el("dialogMeta");
    meta.replaceChildren();
    if (anime.score) {
      const score = document.createElement("span");
      score.className = "hero-score";
      score.textContent = `★ ${anime.score}`;
      meta.append(score);
    }
    [anime.format, anime.year, anime.episodes && `${anime.episodes} episodes`, anime.status]
      .filter(Boolean)
      .forEach(text => {
        const span = document.createElement("span");
        span.textContent = text;
        meta.append(span);
      });

    el("dialogGenres").replaceChildren(
      ...anime.genres.map(genre => {
        const li = document.createElement("li");
        li.textContent = genre;
        return li;
      })
    );

    el("dialogSynopsis").textContent = anime.synopsis || "No synopsis available.";

    const link = el("dialogLink");
    link.hidden = !anime.url;
    if (anime.url) link.href = anime.url;

    const favButton = el("dialogFav");
    favButton.dataset.id = anime.id;
    renderFavButton(favButton, favorites.has(anime.id));

    dialog.showModal();
    dialog.scrollTop = 0;
  }

  if (dialog) {
    dialog.addEventListener("click", e => {
      // Clicking the dark area around the popup, or the × button, closes it
      if (e.target === dialog || e.target.closest("[data-close]")) dialog.close();
    });
  }

  // ---------- Favorites ----------
  const favorites = new Set(
    [...document.querySelectorAll(".js-fav.is-active")].map(button => button.dataset.id)
  );

  function renderFavButton(button, isFavorite) {
    button.classList.toggle("is-active", isFavorite);
    button.setAttribute("aria-pressed", String(isFavorite));
    const label = button.querySelector(".fav-label");
    if (label) label.textContent = isFavorite ? "In favorites" : "Add to favorites";
  }

  // The same anime can appear more than once (banner, trending row, grid, popup)
  function renderAllFavButtons(id, isFavorite) {
    document.querySelectorAll(`.js-fav[data-id="${CSS.escape(id)}"]`).forEach(button => {
      renderFavButton(button, isFavorite);
    });
  }

  async function toggleFavorite(button) {
    const id = button.dataset.id;
    if (!id || button.disabled) return;

    if (!isLoggedIn) {
      showToast("Log in to save favorites.", { href: "/login", text: "Log in" });
      return;
    }

    const wasFavorite = favorites.has(id);
    const isFavorite = !wasFavorite;

    // Update right away; undo if the server says no
    isFavorite ? favorites.add(id) : favorites.delete(id);
    renderAllFavButtons(id, isFavorite);
    button.classList.remove("pop");
    void button.offsetWidth; // restart the animation
    if (isFavorite) button.classList.add("pop");
    button.disabled = true;

    try {
      const res = await fetch(isFavorite ? "/favorites/add" : "/favorites/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        body: JSON.stringify({ animeId: id }),
      });
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      if (onFavoritesPage && !isFavorite) removeFromFavoritesPage(id);
    } catch (err) {
      console.error("Couldn't update favorite:", err);
      wasFavorite ? favorites.add(id) : favorites.delete(id);
      renderAllFavButtons(id, wasFavorite);
      showToast("Couldn't update your favorites. Please try again.");
    } finally {
      button.disabled = false;
    }
  }

  function removeFromFavoritesPage(id) {
    document.querySelectorAll(`#animeGrid .card[data-id="${CSS.escape(id)}"]`).forEach(card => card.remove());
    const remaining = document.querySelectorAll("#animeGrid .card").length;
    const count = el("favCount");
    if (count) {
      count.textContent = `${remaining} saved`;
      count.hidden = remaining === 0;
    }
    const empty = el("favEmpty");
    if (empty) empty.hidden = remaining > 0;
    if (dialog?.open && remaining === 0) dialog.close();
  }

  // ---------- Clicks ----------
  document.addEventListener("click", e => {
    const favButton = e.target.closest(".js-fav");
    if (favButton) {
      toggleFavorite(favButton);
      return;
    }

    const opener = e.target.closest(".js-open");
    if (opener) {
      const holder = opener.closest("[data-anime]");
      if (holder) openDetails(JSON.parse(holder.dataset.anime));
    }
  });

  // ---------- Load more ----------
  const loadMoreButton = el("loadMore");
  const grid = el("animeGrid");
  let nextPage = 2;

  if (loadMoreButton && grid) {
    loadMoreButton.addEventListener("click", async () => {
      loadMoreButton.disabled = true;
      loadMoreButton.classList.add("is-loading");

      const url = new URL(window.location.href);
      url.searchParams.set("page", nextPage);

      try {
        const res = await fetch(url, { headers: { "X-Requested-With": "XMLHttpRequest" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        grid.insertAdjacentHTML("beforeend", data.html);
        grid.querySelectorAll(".js-fav.is-active").forEach(button => favorites.add(button.dataset.id));
        nextPage += 1;
        loadMoreButton.hidden = !data.hasNextPage;
      } catch (err) {
        console.error("Couldn't load more anime:", err);
        showToast("Couldn't load more anime. Please try again.");
      } finally {
        loadMoreButton.disabled = false;
        loadMoreButton.classList.remove("is-loading");
      }
    });
  }

  // ---------- Account menu ----------
  const account = document.querySelector(".account");
  if (account) {
    document.addEventListener("click", e => {
      if (account.open && !account.contains(e.target)) account.open = false;
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && account.open) account.open = false;
    });
  }

  // ---------- Images ----------
  // Hide images that fail to load, leaving the colored poster background
  document.addEventListener("error", e => {
    if (e.target.tagName === "IMG") e.target.classList.add("is-broken");
  }, true);

  // Coming back with the browser's Back button can show an old copy of the page;
  // reload so the hearts match what's saved.
  window.addEventListener("pageshow", e => {
    if (e.persisted) window.location.reload();
  });
})();
