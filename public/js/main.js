document.addEventListener('DOMContentLoaded', function() {
  // Mobile Nav Toggle & Drawer Management
  const toggleBtn = document.getElementById('mobileMenuToggle') || document.querySelector('.nav-toggle-btn');
  const navMenu = document.getElementById('primaryNavMenu') || document.querySelector('.nav-menu');
  const mainNav = document.getElementById('mainNavigation') || document.querySelector('.main-nav');
  const mobileSearchBtn = document.getElementById('mobileSearchBtn');

  let openMenu = () => {};
  let closeMenu = () => {};

  if (toggleBtn && navMenu) {
    const toggleIcon = toggleBtn.querySelector('.toggle-icon');
    const toggleText = toggleBtn.querySelector('.toggle-text');

    openMenu = function() {
      navMenu.classList.remove('search-only');
      navMenu.classList.add('active');
      toggleBtn.classList.add('active');
      toggleBtn.setAttribute('aria-expanded', 'true');
      if (toggleIcon) toggleIcon.textContent = '✕';
      if (toggleText) toggleText.textContent = 'CLOSE';
      if (mobileSearchBtn) {
        mobileSearchBtn.classList.remove('active');
        mobileSearchBtn.setAttribute('aria-expanded', 'false');
      }
    };

    closeMenu = function() {
      navMenu.classList.remove('active', 'search-only');
      toggleBtn.classList.remove('active');
      toggleBtn.setAttribute('aria-expanded', 'false');
      if (toggleIcon) toggleIcon.textContent = '☰';
      if (toggleText) toggleText.textContent = 'MENU';
      if (mobileSearchBtn) {
        mobileSearchBtn.classList.remove('active');
        mobileSearchBtn.setAttribute('aria-expanded', 'false');
      }
      const searchDropdown = document.getElementById('search-results-dropdown');
      if (searchDropdown) {
        searchDropdown.style.display = 'none';
      }
    };

    toggleBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      if (navMenu.classList.contains('active') && !navMenu.classList.contains('search-only')) {
        closeMenu();
      } else {
        openMenu();
      }
    });

    // Close when tapping outside navigation
    document.addEventListener('click', function(e) {
      if (navMenu.classList.contains('active')) {
        if (mainNav && !mainNav.contains(e.target)) {
          closeMenu();
        }
      }
    });

    // Close on Escape key
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && navMenu.classList.contains('active')) {
        closeMenu();
      }
    });

    // Close drawer immediately when a content link is clicked without blocking navigation
    navMenu.querySelectorAll('a').forEach(function(link) {
      link.addEventListener('click', function() {
        if (link.classList.contains('nav-dropdown-toggle')) return;
        closeMenu();
      });
    });

    // Auto-close if resized to desktop (> 900px)
    window.addEventListener('resize', function() {
      if (window.innerWidth > 900 && navMenu.classList.contains('active')) {
        closeMenu();
      }
    });
  }

  // Instant Menu Navigation In-Memory Cache & Prefetching
  const SPA_CACHE_TTL = 60 * 1000; // 60s
  const SPA_CACHE_MAX = 20;
  const pageCache = new Map();
  const inFlightPrefetches = new Map();
  let activeNavController = null;

  function isCacheableSpaPath(pathname, search) {
    if (search) return false;
    return (
      pathname === '/' ||
      pathname.startsWith('/category/') ||
      pathname === '/about-us' ||
      pathname === '/faq' ||
      pathname === '/contact-us' ||
      pathname === '/privacy-policy' ||
      pathname === '/terms-conditions' ||
      pathname === '/disclaimer'
    );
  }

  function getCachedPage(href) {
    const entry = pageCache.get(href);
    if (!entry) return null;
    if (Date.now() - entry.ts > SPA_CACHE_TTL) {
      pageCache.delete(href);
      return null;
    }
    return entry.html;
  }

  function setCachedPage(href, html) {
    if (pageCache.size >= SPA_CACHE_MAX) {
      const oldestKey = pageCache.keys().next().value;
      if (oldestKey) pageCache.delete(oldestKey);
    }
    pageCache.set(href, { html, ts: Date.now() });
  }

  function prefetchNavUrl(rawUrl) {
    if (!rawUrl || rawUrl.startsWith('javascript')) return;
    let parsed;
    try {
      parsed = new URL(rawUrl, window.location.origin);
    } catch (e) {
      return;
    }
    if (parsed.origin !== window.location.origin) return;
    if (!isCacheableSpaPath(parsed.pathname, parsed.search)) return;
    const fullHref = parsed.href;
    if (fullHref === window.location.href || getCachedPage(fullHref) || inFlightPrefetches.has(fullHref)) return;

    const p = fetch(fullHref, { credentials: 'same-origin' })
      .then(res => (res.ok ? res.text() : null))
      .then(html => {
        if (html) setCachedPage(fullHref, html);
        return html;
      })
      .catch(() => null)
      .finally(() => {
        inFlightPrefetches.delete(fullHref);
      });
    inFlightPrefetches.set(fullHref, p);
  }

  document.querySelectorAll('.nav-menu a, .site-header a').forEach(function(link) {
    const href = link.getAttribute('href');
    if (href && href.startsWith('/')) {
      link.addEventListener('mouseenter', function() { prefetchNavUrl(href); }, { passive: true });
      link.addEventListener('touchstart', function() { prefetchNavUrl(href); }, { passive: true });
    }
  });

  // Gently pre-warm main menu category pages when browser is idle after initial load
  window.addEventListener('load', function() {
    const runIdleWarmup = function() {
      const menuLinks = document.querySelectorAll('#primaryNavMenu > li > a[href^="/"]');
      menuLinks.forEach(function(link, idx) {
        const href = link.getAttribute('href');
        if (href) {
          setTimeout(function() { prefetchNavUrl(href); }, idx * 120);
        }
      });
    };
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(runIdleWarmup, { timeout: 2500 });
    } else {
      setTimeout(runIdleWarmup, 800);
    }
  }, { once: true });

  // More Navigation Dropdown Handler (Click to Toggle on Desktop & Mobile)
  const moreToggle = document.getElementById('moreDropdownToggle');
  const moreItem = document.getElementById('moreDropdownItem');

  if (moreToggle && moreItem) {
    moreToggle.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      const isOpen = moreItem.classList.toggle('open');
      moreToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });

    // Close dropdown on tapping anywhere outside
    document.addEventListener('click', function(e) {
      if (!moreItem.contains(e.target)) {
        moreItem.classList.remove('open');
        moreToggle.setAttribute('aria-expanded', 'false');
      }
    });

    // Close on Escape key
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && moreItem.classList.contains('open')) {
        moreItem.classList.remove('open');
        moreToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // Mobile Quick Search Button Handler (Opens compact Search-only bar without opening side menu)
  if (mobileSearchBtn && navMenu) {
    mobileSearchBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      const isSearchOpen = navMenu.classList.contains('active') && navMenu.classList.contains('search-only');
      if (isSearchOpen) {
        closeMenu();
        return;
      }
      // Reset menu toggle button state so side menu bar stays closed
      if (toggleBtn) {
        toggleBtn.classList.remove('active');
        toggleBtn.setAttribute('aria-expanded', 'false');
        const toggleIcon = toggleBtn.querySelector('.toggle-icon');
        const toggleText = toggleBtn.querySelector('.toggle-text');
        if (toggleIcon) toggleIcon.textContent = '☰';
        if (toggleText) toggleText.textContent = 'MENU';
      }
      navMenu.classList.add('active', 'search-only');
      mobileSearchBtn.classList.add('active');
      mobileSearchBtn.setAttribute('aria-expanded', 'true');
      if (typeof window.__syncHeaderSpacer === 'function') window.__syncHeaderSpacer();
      const searchBox = document.getElementById('live-search-input');
      if (searchBox) {
        setTimeout(() => {
          searchBox.focus();
          searchBox.select();
        }, 120);
      }
    });
  }

  // Live Instant Search Dropdown
  const searchInput = document.querySelector('#live-search-input');
  const searchResultsDropdown = document.querySelector('#search-results-dropdown');

  let debounceTimer = null;

  if (searchInput && searchResultsDropdown) {
    searchInput.addEventListener('input', function() {
      const q = this.value.trim();
      clearTimeout(debounceTimer);

      if (q.length < 2) {
        searchResultsDropdown.style.display = 'none';
        searchResultsDropdown.innerHTML = '';
        return;
      }

      debounceTimer = setTimeout(async function() {
        try {
          const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
          const data = await res.json();

          if (data.success && data.results && data.results.length > 0) {
            let html = '<div class="live-search-card" style="background:#fff; border:2px solid #ab183d; box-shadow:0 4px 12px rgba(0,0,0,0.15); border-radius:4px; max-height:350px; overflow-y:auto; text-align:left;">';
            html += '<div style="background:#ab183d; color:#fff; padding:6px 12px; font-weight:bold; font-size:13px;">Quick Search Results (' + data.results.length + ')</div>';
            
            data.results.forEach(item => {
              html += `
                <a href="/post/${item.slug}" style="display:block; padding:8px 12px; border-bottom:1px solid #eee; text-decoration:none;">
                  <div style="font-weight:bold; color:#0c1cae; font-size:13.5px;">${item.title}</div>
                  <div style="font-size:11.5px; color:#666; margin-top:2px;">
                    <span style="background:#eee; padding:1px 5px; border-radius:2px;">${item.category}</span>
                    ${item.department ? ` • ${item.department}` : ''}
                    ${item.last_date ? ` • <span style="color:#c62828;">Last Date: ${item.last_date}</span>` : ''}
                  </div>
                </a>
              `;
            });
            html += `<a href="/search?q=${encodeURIComponent(q)}" style="display:block; text-align:center; padding:8px; background:#f4f4f4; color:#ab183d; font-weight:bold; font-size:12.5px;">View All Results →</a>`;
            html += '</div>';

            searchResultsDropdown.innerHTML = html;
            searchResultsDropdown.style.display = 'block';
          } else {
            searchResultsDropdown.innerHTML = `
              <div style="background:#fff; border:1px solid #ccc; padding:10px; text-align:center; color:#666; font-size:13px;">
                No notifications found matching "${q}"
              </div>
            `;
            searchResultsDropdown.style.display = 'block';
          }
        } catch (e) {
          console.error('Search error:', e);
        }
      }, 250);
    });

    // Close dropdown on outside click
    document.addEventListener('click', function(e) {
      if (!searchInput.contains(e.target) && !searchResultsDropdown.contains(e.target)) {
        searchResultsDropdown.style.display = 'none';
      }
    });
  }

  // Pause marquee on mouseover
  const marquees = document.querySelectorAll('marquee');
  marquees.forEach(m => {
    m.addEventListener('mouseover', () => m.stop());
    m.addEventListener('mouseout', () => m.start());
  });

  // Back to Top Button
  const backToTopBtn = document.getElementById('backToTopBtn');
  if (backToTopBtn) {
    window.addEventListener('scroll', function() {
      if (window.scrollY > 280) {
        backToTopBtn.style.display = 'flex';
      } else {
        backToTopBtn.style.display = 'none';
      }
    });

    backToTopBtn.addEventListener('click', function() {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // Seamless Navigation (Instant Content Swap, Keeps Header 100% Fixed & Fluctuation-Free)
  function initSeamlessNav() {
    document.addEventListener('click', function(e) {
      const a = e.target.closest('a');
      if (!a || !a.href) return;
      if (a.target === '_blank' || a.hasAttribute('download') || e.ctrlKey || e.metaKey || e.shiftKey) return;
      
      let url;
      try {
        url = new URL(a.href, window.location.origin);
      } catch (err) {
        return;
      }
      
      // Only handle internal links within the site
      if (url.origin !== window.location.origin) return;

      // Ignore admin, author portal, files/downloads, and interactive tool pages
      if (
        url.pathname.startsWith('/admin') ||
        url.pathname.startsWith('/author-portal') ||
        url.pathname.startsWith('/tools/') ||
        url.pathname.startsWith('/api') ||
        url.pathname.startsWith('/uploads') ||
        url.pathname.startsWith('/manifest.json') ||
        url.pathname.startsWith('/feed') ||
        url.pathname.startsWith('/sitemap')
      ) {
        return;
      }

      // If clicking same page hash anchor
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        if (url.hash) {
          const target = document.querySelector(url.hash);
          if (target) {
            e.preventDefault();
            target.scrollIntoView({ behavior: 'smooth' });
          }
        } else {
          e.preventDefault();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      e.preventDefault();
      loadPageContent(url.href, true);
    });

    window.addEventListener('popstate', function() {
      loadPageContent(window.location.href, false);
    });
  }

  function setProgressBar(visible) {
    let bar = document.getElementById('oaTopProgressBar');
    if (!bar && visible) {
      bar = document.createElement('div');
      bar.id = 'oaTopProgressBar';
      bar.style.cssText = 'position:fixed;top:0;left:0;height:3px;width:0;background:#f5b300;z-index:1000000;transition:width 0.25s ease,opacity 0.2s ease;pointer-events:none;';
      document.body.appendChild(bar);
    }
    if (!bar) return;
    if (visible) {
      bar.style.opacity = '1';
      bar.style.width = '75%';
    } else {
      bar.style.width = '100%';
      setTimeout(() => {
        bar.style.opacity = '0';
        setTimeout(() => { bar.style.width = '0'; }, 180);
      }, 80);
    }
  }

  function applySwappedPage(htmlText, href, pushHistory) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlText, 'text/html');

    // Update page title
    if (doc.title) {
      document.title = doc.title;
    }

    // Update canonical link if present
    const newCanonical = doc.querySelector('link[rel="canonical"]');
    const curCanonical = document.querySelector('link[rel="canonical"]');
    if (newCanonical && curCanonical) {
      curCanonical.href = newCanonical.href;
    }

    // Swap pageContentWrapper
    const newWrapper = doc.getElementById('pageContentWrapper');
    const curWrapper = document.getElementById('pageContentWrapper');
    if (newWrapper && curWrapper) {
      curWrapper.innerHTML = newWrapper.innerHTML;
    } else {
      window.location.href = href;
      return;
    }

    // Update active nav menu links
    const curPath = new URL(href, window.location.origin).pathname;
    document.querySelectorAll('#primaryNavMenu a').forEach(function(link) {
      const linkPath = new URL(link.href, window.location.origin).pathname;
      if (linkPath === '/' && curPath === '/') {
        link.classList.add('active');
      } else if (linkPath !== '/' && curPath.startsWith(linkPath)) {
        link.classList.add('active');
      } else {
        link.classList.remove('active');
      }
    });

    // Hide search results dropdown if open
    if (searchResultsDropdown) {
      searchResultsDropdown.style.display = 'none';
    }

    // Re-attach marquee listeners on newly loaded page
    document.querySelectorAll('marquee').forEach(m => {
      m.addEventListener('mouseover', () => m.stop());
      m.addEventListener('mouseout', () => m.start());
    });

    if (pushHistory) {
      history.pushState({}, '', href);
    }

    // Notify Google Analytics (GA4) on seamless SPA navigation page views
    if (typeof window.gtag === 'function' && window.__GA_MEASUREMENT_ID) {
      try {
        const parsedNav = new URL(href, window.location.origin);
        window.gtag('config', window.__GA_MEASUREMENT_ID, {
          page_path: parsedNav.pathname + parsedNav.search,
          page_title: document.title
        });
      } catch (gaErr) {}
    }

    window.scrollTo({ top: 0 });
  }

  async function loadPageContent(href, pushHistory) {
    // Close mobile menu immediately so UI responds on tap before network completes
    if (typeof closeMenu === 'function') {
      closeMenu();
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(href, window.location.origin);
    } catch (e) {
      window.location.href = href;
      return;
    }

    const canCache = isCacheableSpaPath(parsedUrl.pathname, parsedUrl.search);
    if (canCache) {
      const cachedHtml = getCachedPage(parsedUrl.href);
      if (cachedHtml) {
        applySwappedPage(cachedHtml, parsedUrl.href, pushHistory);
        return;
      }
    }

    if (activeNavController) {
      activeNavController.abort();
    }
    const controller = new AbortController();
    activeNavController = controller;

    let progressTimer = setTimeout(() => setProgressBar(true), 80);

    try {
      let htmlText = null;
      if (inFlightPrefetches.has(parsedUrl.href)) {
        htmlText = await inFlightPrefetches.get(parsedUrl.href);
      }
      if (!htmlText) {
        const res = await fetch(parsedUrl.href, {
          credentials: 'same-origin',
          signal: controller.signal
        });
        if (!res.ok) {
          window.location.href = parsedUrl.href;
          return;
        }
        htmlText = await res.text();
        if (canCache && htmlText) {
          setCachedPage(parsedUrl.href, htmlText);
        }
      }
      if (activeNavController !== controller) return;
      applySwappedPage(htmlText, parsedUrl.href, pushHistory);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      window.location.href = href;
    } finally {
      clearTimeout(progressTimer);
      setProgressBar(false);
      if (activeNavController === controller) {
        activeNavController = null;
      }
    }
  }

  initSeamlessNav();

  // FAQ Single-Open Accordion: Keep all FAQs collapsed initially; expanding one collapses any other open FAQ
  document.addEventListener('toggle', function(e) {
    const target = e.target;
    if (!target || target.tagName !== 'DETAILS' || !target.open) return;
    const scope = target.closest('.homepage-faq-section, .static-page-content, .gez-article-content') || target.parentElement;
    if (!scope) return;
    scope.querySelectorAll('details[open]').forEach(function(other) {
      if (other !== target) {
        other.removeAttribute('open');
      }
    });
  }, true);
});

// Global Toast Notification Helper
function showToast(message) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message || 'Link copied to clipboard!';
  toast.style.display = 'block';
  toast.style.opacity = '1';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => {
      toast.style.display = 'none';
    }, 300);
  }, 2500);
}

// Global Copy / Share Page URL
window.copyPageUrl = function() {
  const url = window.location.href;
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(url).then(() => {
      showToast('✅ Link copied to clipboard!');
    }).catch(() => {
      fallbackCopy(url);
    });
  } else {
    fallbackCopy(url);
  }
};

function fallbackCopy(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    document.execCommand('copy');
    showToast('✅ Link copied to clipboard!');
  } catch (err) {
    showToast('ℹ️ URL: ' + text);
  }
  document.body.removeChild(textarea);
}
