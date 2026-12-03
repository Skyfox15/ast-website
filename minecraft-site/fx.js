/* ==========================================================
   Die Astakrobaten – Interaktions- & Übergangs-Skript (fx.js)
   Scroll-Reveal, Seiten-/Tab-Wechsel, Sticky-Header & Clipboard
   ========================================================== */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* 1. Sticky-Header Scroll-Zustand, Parallax & dezenter Scroll-Fortschritt */
  const header = $('header');
  let scrollTick = false;
  const updateScroll = () => {
    const y = window.scrollY || document.documentElement.scrollTop;
    document.body.style.setProperty('--scroll-y', `${Math.min(y, 800)}px`);
    if (header) {
      header.classList.toggle('scrolled', y > 20);
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const pct = Math.min(100, Math.max(0, (y / maxScroll) * 100));
      header.style.setProperty('--scroll-progress', `${pct.toFixed(1)}%`);
    }
    scrollTick = false;
  };
  window.addEventListener('scroll', () => {
    if (!scrollTick) {
      requestAnimationFrame(updateScroll);
      scrollTick = true;
    }
  }, { passive: true });
  updateScroll();

  /* 2. Scroll-Reveal für Sektionen & Karten beim Runterscrollen */
  const setupScrollReveal = () => {
    // Automatisch alle Sektionen nach dem Hero sowie .reveal-Elemente beobachten
    $$('main > section:not(:first-child), .reveal').forEach(el => {
      if (!el.classList.contains('reveal')) el.classList.add('reveal');
    });

    if (!('IntersectionObserver' in window)) {
      $$('.reveal').forEach(el => el.classList.add('in-view'));
      return;
    }

    const io = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -32px 0px' });

    $$('.reveal').forEach(el => io.observe(el));
  };
  setupScrollReveal();

  /* 3. Sanfter Übergang beim Wechsel zwischen den Haupt-Tabs (Navigation) */
  document.addEventListener('click', e => {
    const link = e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (
      !href ||
      href.startsWith('#') ||
      href.startsWith('http') ||
      href.startsWith('mailto:') ||
      link.target === '_blank' ||
      e.metaKey || e.ctrlKey || e.shiftKey || e.altKey
    ) return;

    // Gleiche Seite nicht neu animieren
    const currentFile = location.pathname.split('/').pop() || 'index.html';
    if (href === currentFile) return;

    e.preventDefault();
    document.body.classList.add('page-leaving');
    setTimeout(() => {
      window.location.href = href;
    }, 150);
  });

  // Falls man über den Zurück-Button des Browsers kommt (bfcache)
  window.addEventListener('pageshow', () => {
    document.body.classList.remove('page-leaving');
  });

  /* 4. Filter-Tab-Wechsel Animation (Mitglieder, Galerie, Regeln) */
  const animateTabItems = (containerSelector) => {
    const container = $(containerSelector);
    if (!container) return;
    const visibleItems = [...container.children].filter(
      el => el.style.display !== 'none' && !el.hidden
    );
    visibleItems.forEach((el, idx) => {
      el.classList.remove('tab-switch-item');
      el.style.setProperty('--i', Math.min(idx, 14));
      // Reflow erzwingen, damit die Animation bei jedem Tab-Wechsel sauber neu startet
      void el.offsetWidth;
      el.classList.add('tab-switch-item');
    });
  };

  document.addEventListener('click', e => {
    const tabBtn = e.target.closest('.pill, .ev-btn');
    if (!tabBtn) return;
    requestAnimationFrame(() => {
      animateTabItems('#memberGrid');
      animateTabItems('#galleryGrid');
      animateTabItems('#rulesList');
    });
  });

  /* 5. Toast Notification */
  let toastEl = $('#aaToast');
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.id = 'aaToast';
    toastEl.className = 'toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.innerHTML = '<span class="dot"></span><span id="aaToastMsg">Kopiert</span>';
    document.body.appendChild(toastEl);
  }
  let toastTimer;
  window.showToast = (msg = 'In die Zwischenablage kopiert') => {
    $('#aaToastMsg').textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2000);
  };

  /* 6. Copy-to-Clipboard */
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const text = btn.getAttribute('data-copy');
    const label = btn.getAttribute('data-copy-label') || `${text} kopiert`;
    navigator.clipboard?.writeText(text).then(() => {
      btn.classList.add('copied');
      window.showToast(label);
      setTimeout(() => btn.classList.remove('copied'), 1500);
    });
  });

  /* 7. Mobile Navigation & Footer Back-to-Top */
  const footLinks = $('.foot-links');
  if (footLinks && !$('.back-top-btn', footLinks)) {
    const topBtn = document.createElement('button');
    topBtn.type = 'button';
    topBtn.className = 'back-top-btn';
    topBtn.innerHTML = '↑ Nach oben';
    topBtn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    footLinks.appendChild(topBtn);
  }

  const burger = $('#burger'), menu = $('#mobileMenu');
  if (burger && menu) {
    const setMenu = open => {
      burger.setAttribute('aria-expanded', open);
      burger.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
      menu.classList.toggle('open', open);
    };
    burger.addEventListener('click', () => setMenu(burger.getAttribute('aria-expanded') !== 'true'));
    $$('a', menu).forEach(a => a.addEventListener('click', () => setMenu(false)));
    addEventListener('resize', () => innerWidth > 900 && setMenu(false));
  }
})();
