/* Die Astakrobaten - Navigation, Clipboard, Discord- & Minecraft-Live-Status */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* 1. Sticky-Header Scroll-Zustand */
  const header = $('header');
  if (header) {
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 16);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* 2. Mobile Navigation */
  const burger = $('#burger');
  const menu = $('#mobileMenu');
  if (burger && menu) {
    const setMenu = open => {
      burger.setAttribute('aria-expanded', open);
      burger.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
      menu.classList.toggle('open', open);
      if (header) header.classList.toggle('menu-open', open);
      document.body.style.overflow = open ? 'hidden' : '';
    };
    burger.addEventListener('click', () => setMenu(burger.getAttribute('aria-expanded') !== 'true'));
    $$('a', menu).forEach(a => a.addEventListener('click', () => setMenu(false)));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && menu.classList.contains('open')) setMenu(false);
    });
    window.addEventListener('resize', () => window.innerWidth > 960 && menu.classList.contains('open') && setMenu(false));
  }

  /* 3. Toast & Copy-to-Clipboard */
  let toastEl = $('#aaToast');
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.id = 'aaToast';
    toastEl.className = 'toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.innerHTML = '<span id="aaToastMsg">Kopiert</span>';
    document.body.appendChild(toastEl);
  }
  let toastTimer;
  window.showToast = (msg = 'Kopiert') => {
    $('#aaToastMsg').textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2000);
  };

  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const text = btn.getAttribute('data-copy');
    const label = btn.getAttribute('data-copy-label') || `${text} kopiert`;
    navigator.clipboard?.writeText(text).then(() => {
      window.showToast(label);
      btn.classList.add('copied');
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => btn.classList.remove('copied'), 1200);
    });
  });

  /* 4. Schnellsuche mit "/" auf Unterseiten mit Suchfeld */
  const pageSearch = $('.search-input');
  if (pageSearch) {
    document.addEventListener('keydown', e => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (e.key === '/' && tag !== 'input' && tag !== 'textarea' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        pageSearch.focus();
      } else if (e.key === 'Escape' && document.activeElement === pageSearch) {
        if (pageSearch.value) {
          pageSearch.value = '';
          pageSearch.dispatchEvent(new Event('input', { bubbles: true }));
        }
        pageSearch.blur();
      }
    });
  }

  /* 5. Discord Live-Zahlen (ausschließlich über eigenen Server-Proxy, 5 Min. Cache) */
  const discordNodes = $$('[data-discord-live]');
  if (discordNodes.length && location.protocol !== 'file:') {
    const applyCounts = (online, total) => {
      if (!total) return;
      discordNodes.forEach(el => {
        const mode = el.getAttribute('data-discord-live');
        el.textContent = mode === 'short' ? `${online} online` : `${online} online · ${total} Mitglieder`;
      });
    };
    try {
      const cached = JSON.parse(sessionStorage.getItem('ast_dc_counts') || 'null');
      if (cached && Date.now() - cached.ts < 300000) {
        applyCounts(cached.online, cached.total);
      } else {
        fetch('/api/discord-counts')
          .then(r => r.ok ? r.json() : Promise.reject())
          .then(d => {
            if (d && typeof d.total === 'number' && d.total > 0) {
              const online = Number(d.online) || 0;
              const total = Number(d.total) || 0;
              sessionStorage.setItem('ast_dc_counts', JSON.stringify({ online, total, ts: Date.now() }));
              applyCounts(online, total);
            }
          })
          .catch(() => {});
      }
    } catch (_) {}
  }

  /* 6. Minecraft Live-Status für astakrobaten.cc (ausschließlich über eigenen Server-Proxy, 45s Cache) */
  const mcNodes = $$('[data-mc-live]');
  if (mcNodes.length) {
    const applyMc = (data) => {
      const online = Boolean(data && data.online);
      const cur = Number(data?.players?.online) || 0;
      const max = Number(data?.players?.max) || 0;
      mcNodes.forEach(el => {
        const mode = el.getAttribute('data-mc-live');
        el.classList.toggle('is-online', online);
        el.classList.toggle('is-offline', !online);
        if (online) {
          el.textContent = mode === 'short'
            ? (max ? `Online · ${cur}/${max}` : `Online · ${cur}`)
            : (max ? `Server online · ${cur} / ${max} Spieler` : `Server online · ${cur} Spieler`);
        } else {
          el.textContent = mode === 'short' ? 'Offline' : 'Server aktuell offline';
        }
      });
    };

    if (location.protocol === 'file:') {
      mcNodes.forEach(el => { el.textContent = 'astakrobaten.cc'; });
    } else {
      const loadMc = () => {
        fetch('/api/mc-status')
          .then(r => r.ok ? r.json() : Promise.reject())
          .then(d => {
            const normalized = {
              online: Boolean(d && d.online),
              players: { online: Number(d?.players?.online) || 0, max: Number(d?.players?.max) || 0 },
              ts: Date.now()
            };
            try { sessionStorage.setItem('ast_mc_status', JSON.stringify(normalized)); } catch (_) {}
            applyMc(normalized);
          })
          .catch(() => applyMc({ online: false, players: { online: 0, max: 0 } }));
      };

      try {
        const cached = JSON.parse(sessionStorage.getItem('ast_mc_status') || 'null');
        if (cached && Date.now() - cached.ts < 45000) {
          applyMc(cached);
        } else {
          loadMc();
        }
      } catch (_) {
        loadMc();
      }
    }
  }
})();
