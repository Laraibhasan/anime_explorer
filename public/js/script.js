let currentPage = 1;
let currentGenre = '';
let loading = false;

// On a search results page, "Load More" should load more search results.
const searchQuery = window.location.pathname === '/search'
  ? new URLSearchParams(window.location.search).get('q') || ''
  : '';

// Anime text comes from an outside API, so escape it before putting it into HTML.
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showModal(anime) {
  const modal = document.getElementById('modal');
  const modalBody = document.getElementById('modalBody');
  modalBody.innerHTML = `
    <h2>${escapeHtml(anime.title)}</h2>
    <p><strong>Episodes:</strong> ${escapeHtml(anime.episodes)}</p>
    <p><strong>Score:</strong> ${escapeHtml(anime.score)}</p>
    <p><strong>Synopsis:</strong> ${escapeHtml(anime.synopsis)}</p>
  `;
  modal.style.display = 'flex';
}

function closeModal() {
  document.getElementById('modal').style.display = 'none';
}

window.addEventListener('click', (e) => {
  if (e.target === document.getElementById('modal')) {
    closeModal();
  }
});

function createCard(anime) {
  const card = document.createElement('div');
  card.className = 'anime-card';
  card.dataset.title = anime.title;
  card.dataset.episodes = anime.episodes || 'N/A';
  card.dataset.score = anime.score || 'N/A';
  card.dataset.synopsis = anime.synopsis || 'No synopsis available.';

  const isFavorited = !!anime.isFavorited;

  card.innerHTML = `
    <div class="anime-card-content">
      <img src="${escapeHtml(anime.images.jpg.image_url)}" alt="${escapeHtml(anime.title)}"/>
      <div class="anime-info">
        <h3>${escapeHtml(anime.title)}</h3>
        <p>Score: ${escapeHtml(anime.score || 'N/A')}</p>
        <p>Episodes: ${escapeHtml(anime.episodes || 'N/A')}</p>
      </div>
    </div>
    <div class="anime-card-footer">
      <button
        class="favorite-btn ${isFavorited ? 'favorited' : ''}"
        data-id="${escapeHtml(anime.mal_id)}">
        ${isFavorited ? 'Added to Favorites' : 'Add to Favorites'}
      </button>
    </div>
  `;

  return card;
}

window.addEventListener('pageshow', (event) => {
  if (localStorage.getItem('favoritesChanged') === 'true' || event.persisted) {
    localStorage.removeItem('favoritesChanged');
    window.location.reload();
  }
});

function loadMoreAnime() {
  if (loading) return;
  loading = true;
  const nextPage = currentPage + 1;

  let url;
  if (currentGenre) {
    url = `/genre?genre=${encodeURIComponent(currentGenre)}&page=${nextPage}`;
  } else if (searchQuery) {
    url = `/search?q=${encodeURIComponent(searchQuery)}&page=${nextPage}`;
  } else {
    url = `/?page=${nextPage}`;
  }

  fetch(url, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(data => {
      const container = document.getElementById('animeList');
      data.animeList.forEach(anime => {
        container.appendChild(createCard(anime));
      });
      currentPage = nextPage;
    })
    .catch(err => {
      console.error('Failed to load more anime:', err);
    })
    .finally(() => {
      loading = false;
    });
}

function filterByGenre(genreId) {
  fetch(`/genre?genre=${encodeURIComponent(genreId)}&page=1`, {
    headers: { 'X-Requested-With': 'XMLHttpRequest' }
  })
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(data => {
      currentGenre = genreId;
      currentPage = 1;
      const container = document.getElementById('animeList');
      container.innerHTML = '';
      data.animeList.forEach(anime => {
        container.appendChild(createCard(anime));
      });
    })
    .catch(err => {
      console.error('Failed to filter by genre:', err);
    });
}

function showEmptyFavoritesMessage(container) {
  if (window.location.pathname !== '/favorites') return;
  if (container.querySelector('.anime-card')) return;
  const message = document.createElement('p');
  message.className = 'empty-message';
  message.textContent = 'You don’t have any favorites yet. Go add some!';
  container.appendChild(message);
}

// One click handler on the list covers every card, including cards added later
// by "Load More" or the genre filter, so it only needs to be set up once.
function setUpAnimeList() {
  const container = document.getElementById('animeList');
  if (!container) return; // no anime list on this page

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('.favorite-btn');
    if (btn) {
      await toggleFavorite(btn, container);
      return;
    }

    const card = e.target.closest('.anime-card');
    if (card) {
      showModal({
        title: card.dataset.title,
        episodes: card.dataset.episodes,
        score: card.dataset.score,
        synopsis: card.dataset.synopsis
      });
    }
  });
}

async function toggleFavorite(btn, container) {
  if (btn.disabled) return;

  const animeId = btn.dataset.id;
  const isCurrentlyFavorited = btn.classList.contains('favorited');

  // If user is not logged in and tries to add favorite, show alert
  if ((!window.isLoggedIn || window.isLoggedIn === 'false') && !isCurrentlyFavorited) {
    alert('Please log in to add favorites.');
    return;
  }
  const url = isCurrentlyFavorited ? '/favorites/remove' : '/favorites/add';

  btn.disabled = true;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ animeId }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      console.error('Favorite toggle failed:', err.error || res.statusText);
      return;
    }

    if (isCurrentlyFavorited) {
      btn.classList.remove('favorited');
      btn.textContent = 'Add to Favorites';

      if (window.location.pathname === '/favorites') {
        const card = btn.closest('.anime-card');
        if (card) {
          card.remove();
          localStorage.setItem('favoritesChanged', 'true');
          showEmptyFavoritesMessage(container);
        }
      }
    } else {
      btn.classList.add('favorited');
      btn.textContent = 'Added to Favorites';
    }
  } catch (err) {
    console.error('Request error:', err);
  } finally {
    btn.disabled = false;
  }
}

function setUpMenu() {
  const hamburger = document.getElementById('hamburger');
  const menu = document.getElementById('menu');
  if (!hamburger || !menu) return;

  hamburger.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.toggle('show');
  });

  // Close the menu when a link inside it is clicked, or when clicking anywhere else
  menu.addEventListener('click', (e) => {
    if (e.target.closest('a')) menu.classList.remove('show');
  });
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) menu.classList.remove('show');
  });
}

document.addEventListener('DOMContentLoaded', () => {
  setUpAnimeList();
  setUpMenu();

  const genreSelect = document.getElementById('genreSelect');
  if (genreSelect) {
    genreSelect.addEventListener('change', () => {
      const selected = genreSelect.value;
      if (selected) {
        filterByGenre(selected);
      } else {
        window.location.href = '/';
      }
    });
  }

  document.getElementById('loadMoreBtn')?.addEventListener('click', loadMoreAnime);
});
