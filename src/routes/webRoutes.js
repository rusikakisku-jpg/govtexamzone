const express = require('express');
const router = express.Router();
const d1 = require('../db/d1Client');
const { CATEGORIES, safeJsonParse, formatDate, formatPrettyDate } = require('../utils/helpers');
const { recordPostView } = require('../utils/viewTracker');
const { canPreviewPost } = require('../utils/previewToken');
const {
  fetchCategoryPosts,
  countCategoryPosts,
  fetchRelatedCategoryPosts,
  fetchAllCategoryCounts,
  getVisibleCategoriesMap
} = require('../utils/postCategoryManager');

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeIsoDate(val, fallbackDate = new Date()) {
  if (val) {
    const d = new Date(val);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return fallbackDate.toISOString();
}

function safeUtcDate(val, fallbackDate = new Date()) {
  if (val) {
    const d = new Date(val);
    if (!isNaN(d.getTime())) return d.toUTCString();
  }
  return fallbackDate.toUTCString();
}

function buildPublicHost(req, settings) {
  const baseDomain = (settings?.site_domain || '').trim();
  if (baseDomain) {
    return baseDomain.startsWith('http')
      ? baseDomain.replace(/\/+$/, '')
      : 'https://' + baseDomain.replace(/\/+$/, '');
  }
  return `${req.protocol}://${req.get('host')}`;
}

// In-memory cache for global settings & category visibility to prevent repetitive D1 roundtrips
let cachedSettings = null;
let cachedVisibleCategories = null;
let settingsCacheTime = 0;
const SETTINGS_CACHE_TTL = 60 * 1000; // 60 seconds
globalThis.__invalidateSettingsCache = () => {
  cachedSettings = null;
  cachedVisibleCategories = null;
  settingsCacheTime = 0;
};
globalThis.__invalidateCategoryCache = () => {
  cachedVisibleCategories = null;
};

// Middleware to inject common data
router.use(async (req, res, next) => {
  try {
    await d1.init();
  } catch (initErr) {}

  res.locals.categories = CATEGORIES;
  res.locals.formatDate = formatDate;
  res.locals.formatPrettyDate = formatPrettyDate;
  res.locals.safeJsonParse = safeJsonParse;
  res.locals.currentPath = req.path;

  const now = Date.now();
  if (cachedSettings && cachedVisibleCategories && (now - settingsCacheTime < SETTINGS_CACHE_TTL)) {
    res.locals.settings = cachedSettings;
    res.locals.visibleCategories = cachedVisibleCategories;
    return next();
  }

  try {
    const [sRows, catCounts] = await Promise.all([
      d1.prepare('SELECT * FROM settings').all(),
      fetchAllCategoryCounts()
    ]);
    const siteSettings = {
      telegram_url: 'https://t.me/govtexamzoneofficial',
      whatsapp_url: 'https://whatsapp.com/channel/0029VbBps5S7dmeYQLDLyB10',
      contact_email: 'contact.govtexamzone@gmail.com',
      site_title: 'Govt Exam Zone',
      site_logo: '',
      site_favicon: '/images/gez-logo.svg',
      post_detail_layout: 'classic',
      hidden_categories: '[]',
      auto_hide_empty_categories: '0'
    };
    if (sRows && Array.isArray(sRows)) {
      sRows.forEach(r => { siteSettings[r.key] = r.value; });
    }
    // Remove legacy support email if stored in D1 settings
    if (!siteSettings.contact_email || /^support@govtexamzone/i.test(siteSettings.contact_email.trim())) {
      siteSettings.contact_email = 'contact.govtexamzone@gmail.com';
      try {
        await d1.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('contact_email', 'contact.govtexamzone@gmail.com')").run();
      } catch (err) {}
    }
    // Remove previous demo/uploaded logo so header displays clean text by default
    if (siteSettings.site_logo && (siteSettings.site_logo.includes('photo_2026') || siteSettings.site_logo.includes('gez-logo.svg'))) {
      siteSettings.site_logo = '';
      try {
        await d1.prepare("UPDATE settings SET value = '' WHERE key = 'site_logo'").run();
      } catch (err) {}
    }
    cachedSettings = siteSettings;
    cachedVisibleCategories = getVisibleCategoriesMap(siteSettings, catCounts);
    settingsCacheTime = now;
    res.locals.settings = siteSettings;
    res.locals.visibleCategories = cachedVisibleCategories;
  } catch (e) {
    res.locals.settings = cachedSettings || {
      telegram_url: 'https://t.me/govtexamzoneofficial',
      whatsapp_url: 'https://whatsapp.com/channel/0029VbBps5S7dmeYQLDLyB10',
      contact_email: 'contact.govtexamzone@gmail.com',
      site_title: 'Govt Exam Zone',
      site_logo: '',
      site_favicon: '/images/gez-logo.svg',
      post_detail_layout: 'classic',
      hidden_categories: '[]',
      auto_hide_empty_categories: '0'
    };
    res.locals.visibleCategories = cachedVisibleCategories || getVisibleCategoriesMap(res.locals.settings, []);
  }
  next();
});

// Homepage
router.get('/', async (req, res, next) => {
  try {
    // Edge & Browser Caching for Instant Navigation
    res.set('Cache-Control', 'public, max-age=60, s-maxage=180, stale-while-revalidate=600');

    // Fetch all homepage sections concurrently via Promise.all (10x faster)
    const [
      marquees,
      badges,
      results,
      admitCards,
      latestJobs,
      answerKeys,
      syllabi,
      admissions,
      verifications,
      importants
    ] = await Promise.all([
      d1.prepare('SELECT * FROM marquees WHERE is_active = 1 ORDER BY display_order ASC, id DESC').all(),
      d1.prepare('SELECT * FROM badges WHERE is_active = 1 ORDER BY display_order ASC, id ASC LIMIT 8').all(),
      fetchCategoryPosts('result', 15, 0),
      fetchCategoryPosts('admit-card', 15, 0),
      fetchCategoryPosts('latest-jobs', 15, 0),
      fetchCategoryPosts('answer-key', 8, 0),
      fetchCategoryPosts('syllabus', 8, 0),
      fetchCategoryPosts('admission', 8, 0),
      fetchCategoryPosts('certificate-verification', 8, 0),
      fetchCategoryPosts('important', 8, 0)
    ]);

    const host = buildPublicHost(req, res.locals.settings);
    res.render('pages/index', {
      title: `${res.locals.settings?.site_title || 'Govt Exam Zone'} : ${res.locals.settings?.site_tagline || 'Latest Govt Jobs, Admit Card, Results 2026'} | ${res.locals.settings?.header_subtitle || 'WWW.GOVTEXAMZONE.COM'}`,
      metaDescription: res.locals.settings?.meta_description || 'Govt Exam Zone (govtexamzone.com) provides fastest live updates for Government Jobs 2026, Latest Online Forms, Admit Card, Answer Key, Syllabus & Results across UPSC, SSC, Railways, State Police & Banking.',
      metaKeywords: res.locals.settings?.meta_keywords || 'Govt Exam Zone, govtexamzone, govtexamzone.com, Govt Jobs 2026, Latest Online Form, Admit Card, Exam Zone, SSC CGL 2026, UP Police, Railway Recruitment',
      canonicalUrl: `${host}/`,
      marquees,
      badges,
      results,
      admitCards,
      latestJobs,
      answerKeys,
      syllabi,
      admissions,
      verifications,
      importants
    });
  } catch (err) {
    next(err);
  }
});

// Category Page
router.get('/category/:cat', async (req, res, next) => {
  try {
    const categorySlug = req.params.cat;
    const catInfo = CATEGORIES[categorySlug];
    const isCatVisible = !res.locals.visibleCategories || res.locals.visibleCategories[categorySlug] !== false;

    if (!catInfo || !isCatVisible) {
      return res.status(404).render('pages/error', {
        title: 'Category Not Found',
        metaRobots: 'noindex, nofollow',
        message: 'The requested category is currently not available.'
      });
    }

    // Edge & Browser Caching for Instant Category Navigation
    res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');

    const rawPage = parseInt(req.query.page || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = 30;
    const offset = (page - 1) * limit;

    // Fetch count and posts concurrently
    const [totalPosts, posts] = await Promise.all([
      countCategoryPosts(categorySlug),
      fetchCategoryPosts(categorySlug, limit, offset)
    ]);

    const totalPages = Math.ceil(totalPosts / limit) || 1;
    const host = buildPublicHost(req, res.locals.settings);
    const canonicalUrl = page > 1 ? `${host}/category/${categorySlug}?page=${page}` : `${host}/category/${categorySlug}`;
    const pageSuffix = page > 1 ? ` (Page ${page})` : '';

    res.render('pages/category', {
      title: `${catInfo.name}${pageSuffix} - Govt Exam Zone 2026 | WWW.GOVTEXAMZONE.COM`,
      metaDescription: `Find latest ${catInfo.name} 2026 notifications, online application forms, official exam dates, eligibility criteria, and results at Govt Exam Zone.`,
      metaKeywords: `${catInfo.name}, ${catInfo.name} 2026, Govt ${catInfo.name}, Govt Exam Zone, Govt Jobs 2026, SSC, UPSC, Railway`,
      metaRobots: page > totalPages ? 'noindex, follow' : undefined,
      canonicalUrl,
      categorySlug,
      catInfo,
      posts,
      currentPage: page,
      totalPages,
      totalPosts
    });
  } catch (err) {
    next(err);
  }
});

// Direct Category URL Aliases (e.g. /latest-jobs -> /category/latest-jobs)
router.get(['/latest-jobs', '/admit-card', '/result', '/results', '/answer-key', '/syllabus', '/admission', '/certificate-verification', '/important'], (req, res) => {
  let slug = req.path.replace(/^\//, '').replace(/\/$/, '');
  if (slug === 'results') slug = 'result';
  res.redirect(301, `/category/${slug}`);
});

// Post Detail Page
router.get('/post/:slug', async (req, res, next) => {
  try {
    const slug = req.params.slug;
    const post = await d1.prepare(
      'SELECT * FROM posts WHERE slug = ?'
    ).bind(slug).first();

    if (!post) {
      return res.status(404).render('pages/error', {
        title: 'Post Not Found | Govt Exam Zone',
        metaRobots: 'noindex, nofollow',
        message: 'The job or result notification you are looking for does not exist or has been removed.'
      });
    }

    const isDraftPreview = post.status !== 'active';
    let bgViewPromise = null;
    if (isDraftPreview) {
      const allowedPreview = await canPreviewPost(req, post);
      if (!allowedPreview) {
        return res.status(404).render('pages/error', {
          title: 'Post Not Found | Govt Exam Zone',
          metaRobots: 'noindex, nofollow',
          message: 'The job or result notification you are looking for does not exist or has been removed.'
        });
      }
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    } else {
      // Record lifetime + daily post views without blocking page rendering
      bgViewPromise = recordPostView(post.id, req).catch(() => {});
      if (globalThis.__CF_CTX__ && typeof globalThis.__CF_CTX__.waitUntil === 'function') {
        globalThis.__CF_CTX__.waitUntil(bgViewPromise);
        bgViewPromise = null;
      }
    }

    // Fetch related posts, author, recent posts, popular posts, and category counts concurrently
    const [relatedPosts, authorRow, recentPosts, popularPosts, categoryCounts] = await Promise.all([
      fetchRelatedCategoryPosts(post.category, post.id, 8),
      d1.prepare('SELECT * FROM authors WHERE id = ?').bind(post.author_id || 1).first(),
      d1.prepare(
        "SELECT id, title, slug, category, post_date, created_at, updated_at FROM posts WHERE status = 'active' AND id != ? ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 5"
      ).bind(post.id).all(),
      d1.prepare(
        "SELECT id, title, slug, category, post_date, views, created_at FROM posts WHERE status = 'active' ORDER BY views DESC, id DESC LIMIT 5"
      ).all(),
      fetchAllCategoryCounts(),
      bgViewPromise || Promise.resolve()
    ]);

    // Parse JSON fields
    const importantDates = safeJsonParse(post.important_dates, []);
    const applicationFee = safeJsonParse(post.application_fee, []);
    const ageLimit = safeJsonParse(post.age_limit, {});
    const vacancyDetails = safeJsonParse(post.vacancy_details, []);
    const categoryDetails = safeJsonParse(post.category_details, []);
    const links = safeJsonParse(post.links, []);

    const author = authorRow || {
      name: 'Mangal',
      slug: 'mangal',
      role: 'Senior Recruitment Analyst & Fact-Checker Lead',
      avatar_url: '/images/default-avatar.svg',
      bio: 'Verified recruitment researcher and content editor at Govt Exam Zone.'
    };

    if (!isDraftPreview) {
      res.set('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=120');
    }

    const resolvedCatInfo = CATEGORIES[post.category] || { name: 'Notification', slug: post.category };
    const host = buildPublicHost(req, res.locals.settings);
    const cleanPostUrl = `${host}/post/${post.slug}`;
    const rawMetaDesc = post.short_desc
      ? post.short_desc.replace(/\s+/g, ' ').trim()
      : `${post.title}. Check notification details, eligibility criteria, application process, and official links at Govt Exam Zone.`;
    const postKeywords = [
      post.title,
      post.department,
      resolvedCatInfo.name,
      'Govt Exam Zone',
      'Govt Jobs 2026',
      'Official Notification'
    ].filter(Boolean).join(', ');

    res.render('pages/detail', {
      title: `${isDraftPreview ? '[PREVIEW] ' : ''}${post.title} - Govt Exam Zone | WWW.GOVTEXAMZONE.COM`,
      metaDescription: rawMetaDesc.length > 300 ? `${rawMetaDesc.slice(0, 297)}...` : rawMetaDesc,
      metaKeywords: postKeywords,
      metaRobots: isDraftPreview ? 'noindex, nofollow' : undefined,
      canonicalUrl: cleanPostUrl,
      isDraftPreview,
      previewStatus: post.status,
      post,
      author,
      catInfo: resolvedCatInfo,
      importantDates,
      applicationFee,
      ageLimit,
      vacancyDetails,
      categoryDetails,
      links,
      relatedPosts: relatedPosts || [],
      recentPosts: recentPosts || [],
      popularPosts: popularPosts || [],
      categoryCounts: categoryCounts || [],
      fullUrl: cleanPostUrl
    });
  } catch (err) {
    next(err);
  }
});

// Search Page
router.get('/search', async (req, res, next) => {
  try {
    const query = (req.query.q || '').trim();
    let posts = [];

    if (query) {
      const searchTerm = `%${query}%`;
      posts = await d1.prepare(`
        SELECT * FROM posts 
        WHERE (title LIKE ? OR department LIKE ? OR short_desc LIKE ?)
          AND status = 'active'
        ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 50
      `).bind(searchTerm, searchTerm, searchTerm).all();
    }

    res.render('pages/search', {
      title: `Search: ${query || 'Government Jobs 2026'} - Govt Exam Zone`,
      metaDescription: `Search results for "${query || 'Govt Jobs'}" across latest government vacancies, admit cards, and results at Govt Exam Zone.`,
      metaRobots: 'noindex, follow',
      query,
      posts
    });
  } catch (err) {
    next(err);
  }
});

// Candidate Tools: Age Calculator
router.get('/tools/age-calculator', (req, res) => {
  res.render('pages/age-calculator', {
    title: 'Government Exam Online Age Calculator 2026 : Exact Age as on Cutoff Date | Govt Exam Zone',
    metaDescription: 'Free online Government Exam Age Calculator 2026. Calculate exact age in years, months and days as on notification cutoff date for SSC CGL, UPSC, Railways, Police & Banking jobs.'
  });
});

// Candidate Tools: Photo & Signature Resizer Specs
router.get('/tools/photo-resizer', (req, res) => {
  res.render('pages/photo-resizer', {
    title: 'Photo & Signature Resizer Dimensions Guide 2026 : SSC, UPSC, Railway | Govt Exam Zone',
    metaDescription: 'Official Photo and Signature dimension specifications guide 2026 for SSC, UPSC, UP Police, Railway RRB, and Banking exam online application forms.'
  });
});

// Candidate Tools: Interactive Image Resizer & Name on Photo Maker
router.get('/tools/image-resizer', (req, res) => {
  res.render('pages/image-resizer', {
    title: 'Government Exam Photo & Signature Resizer with Name/Date on Photo Maker 2026 | Govt Exam Zone',
    metaDescription: 'Free interactive Government Exam Photo & Signature Resizer with Name and Date on photo maker tool. Crop, compress to 20KB-50KB for Sarkari Exam forms.'
  });
});

// SEO: XML Sitemap
router.get('/sitemap.xml', async (req, res) => {
  try {
    const posts = await d1.prepare(
      "SELECT slug, category, updated_at, created_at FROM posts WHERE status = 'active' ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 5000"
    ).all();

    const host = buildPublicHost(req, res.locals.settings);
    const todayStr = new Date().toISOString().split('T')[0];
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

    // Homepage
    xml += `  <url><loc>${escapeXml(host)}/</loc><lastmod>${todayStr}</lastmod><changefreq>always</changefreq><priority>1.0</priority></url>\n`;

    // Category pages (only active visible categories)
    Object.keys(CATEGORIES).forEach(cat => {
      if (!res.locals.visibleCategories || res.locals.visibleCategories[cat] !== false) {
        xml += `  <url><loc>${escapeXml(`${host}/category/${cat}`)}</loc><lastmod>${todayStr}</lastmod><changefreq>hourly</changefreq><priority>0.9</priority></url>\n`;
      }
    });

    // Static Informational Pages (Essential for Google E-E-A-T & AdSense)
    xml += `  <url><loc>${escapeXml(`${host}/about-us`)}</loc><lastmod>${todayStr}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>\n`;
    xml += `  <url><loc>${escapeXml(`${host}/faq`)}</loc><lastmod>${todayStr}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>\n`;
    xml += `  <url><loc>${escapeXml(`${host}/contact-us`)}</loc><lastmod>${todayStr}</lastmod><changefreq>monthly</changefreq><priority>0.6</priority></url>\n`;
    xml += `  <url><loc>${escapeXml(`${host}/terms-conditions`)}</loc><lastmod>${todayStr}</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>\n`;
    xml += `  <url><loc>${escapeXml(`${host}/disclaimer`)}</loc><lastmod>${todayStr}</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>\n`;
    xml += `  <url><loc>${escapeXml(`${host}/privacy-policy`)}</loc><lastmod>${todayStr}</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>\n`;

    // Post detail notifications
    posts.forEach(p => {
      if (!p || !p.slug) return;
      const lastMod = safeIsoDate(p.updated_at || p.created_at).split('T')[0];
      xml += `  <url><loc>${escapeXml(`${host}/post/${p.slug}`)}</loc><lastmod>${lastMod}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>\n`;
    });

    xml += `</urlset>`;

    res.header('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=1800, s-maxage=3600, stale-while-revalidate=7200');
    res.send(xml);
  } catch (err) {
    res.status(500).send('Error generating sitemap');
  }
});

// SEO: RSS Feed
router.get('/feed', async (req, res) => {
  try {
    const posts = await d1.prepare(
      "SELECT id, title, slug, short_desc, created_at, updated_at FROM posts WHERE status = 'active' ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 50"
    ).all();

    const host = buildPublicHost(req, res.locals.settings);
    const feedTitle = `${res.locals.settings?.site_title || 'Govt Exam Zone'} Latest Notifications`;
    const feedDesc = res.locals.settings?.site_tagline || 'Latest Govt Exam Zone Jobs, Online Form, Admit Cards & Results 2026';

    let rss = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    rss += `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n<channel>\n`;
    rss += `  <title>${escapeXml(feedTitle)}</title>\n`;
    rss += `  <link>${escapeXml(host)}</link>\n`;
    rss += `  <description>${escapeXml(feedDesc)}</description>\n`;
    rss += `  <language>en-in</language>\n`;
    rss += `  <atom:link href="${escapeXml(`${host}/feed`)}" rel="self" type="application/rss+xml" />\n`;

    posts.forEach(p => {
      if (!p || !p.slug) return;
      rss += `  <item>\n`;
      rss += `    <title><![CDATA[${String(p.title || '').replace(/\]\]>/g, ']]]]><![CDATA[>')}]]></title>\n`;
      rss += `    <link>${escapeXml(`${host}/post/${p.slug}`)}</link>\n`;
      rss += `    <description><![CDATA[${String(p.short_desc || p.title || '').replace(/\]\]>/g, ']]]]><![CDATA[>')}]]></description>\n`;
      rss += `    <pubDate>${safeUtcDate(p.created_at)}</pubDate>\n`;
      rss += `    <guid isPermaLink="true">${escapeXml(`${host}/post/${p.slug}`)}</guid>\n`;
      rss += `  </item>\n`;
    });

    rss += `</channel>\n</rss>`;

    res.header('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=1800, s-maxage=3600, stale-while-revalidate=7200');
    res.send(rss);
  } catch (err) {
    res.status(500).send('Error generating feed');
  }
});

// SEO: robots.txt
router.get('/robots.txt', (req, res) => {
  const host = buildPublicHost(req, res.locals.settings);

  res.type('text/plain');
  res.set('Cache-Control', 'public, max-age=3600, s-maxage=86400');
  res.send(`User-agent: *
Allow: /
Allow: /ads.txt
Disallow: /admin
Disallow: /admin/*
Disallow: /api
Disallow: /api/*
Disallow: /author-portal
Disallow: /author-portal/*
Disallow: /editor-portal
Disallow: /editor-portal/*
Disallow: /editor
Disallow: /author
Disallow: /_worker.js

Sitemap: ${host}/sitemap.xml
`);
});

// Google AdSense: Dynamic ads.txt
router.get('/ads.txt', (req, res) => {
  const cfEnv = globalThis.__CF_ENV__ || {};
  const rawPub =
    (res.locals.settings && res.locals.settings.adsense_client_id) ||
    cfEnv.ADSENSE_PUBLISHER_ID ||
    process.env.ADSENSE_PUBLISHER_ID ||
    '';
  const pubMatch = String(rawPub).match(/(?:ca-)?(pub-\d{10,20})/i);
  if (!pubMatch) {
    res.type('text/plain');
    res.set('Cache-Control', 'public, max-age=300, s-maxage=300');
    return res.status(404).send('# ads.txt not configured yet. Add Google AdSense Publisher ID in Admin Settings.\n');
  }
  const pubId = pubMatch[1].toLowerCase();
  res.type('text/plain');
  res.set('Cache-Control', 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
  res.send(`google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`);
});

// Editorial Board & Authors Directory (Hidden from public view as requested)
router.get(['/authors', '/editorial-team', '/author/:slug'], (req, res) => {
  res.redirect(302, '/');
});

router.get(['/author/login', '/authors/login', '/editor/login'], (req, res) => {
  res.redirect(302, '/author-portal/login');
});

// About Us & Editorial Standards (Google E-E-A-T Core Page)
router.get('/about-us', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=1800');
    const host = buildPublicHost(req, res.locals.settings);
    const teamMembers = await d1.prepare('SELECT * FROM authors WHERE is_active = 1 ORDER BY id ASC LIMIT 10').all();
    res.render('pages/about', {
      title: 'About Us, Mission & Editorial Standards - Govt Exam Zone | Trusted Sarkari Portal',
      metaDescription: 'Learn about Govt Exam Zone, our verified editorial research team, fact-checking policies, and mission to deliver authentic government job alerts.',
      metaKeywords: 'About Govt Exam Zone, Editorial Standards, Government Job Alerts Team, govtexamzone.com',
      canonicalUrl: `${host}/about-us`,
      teamMembers
    });
  } catch (err) {
    next(err);
  }
});
router.get('/about', (req, res) => res.redirect(301, '/about-us'));

// Dedicated FAQ Page
router.get('/faq', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=1800');
  const host = buildPublicHost(req, res.locals.settings);
  res.render('pages/faq', {
    title: 'Frequently Asked Questions (FAQ) - Govt Exam Zone | Candidate Helpdesk',
    metaDescription: 'Find clear answers to frequently asked questions about Government Jobs 2026 notifications, online application process, admit cards, exam results, and verification at Govt Exam Zone.',
    metaKeywords: 'Govt Exam Zone FAQ, Govt Job Application Help, Admit Card FAQ, Exam Result Verification',
    canonicalUrl: `${host}/faq`
  });
});
router.get('/faqs', (req, res) => res.redirect(301, '/faq'));

// Dedicated Contact Page
router.get('/contact-us', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=1800');
  const host = buildPublicHost(req, res.locals.settings);
  res.render('pages/contact', {
    title: 'Contact Us & Candidate Helpdesk - Govt Exam Zone',
    pageTitle: 'Contact Us',
    metaDescription: 'Contact Govt Exam Zone candidate support and helpdesk for queries, corrections, feedback, and official communication.',
    metaKeywords: 'Contact Govt Exam Zone, Candidate Helpdesk, Report Correction, govtexamzone.com',
    canonicalUrl: `${host}/contact-us`
  });
});
router.get('/contact', (req, res) => res.redirect(301, '/contact-us'));

// Dedicated Privacy Policy Page
router.get('/privacy-policy', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=1800');
  const host = buildPublicHost(req, res.locals.settings);
  res.render('pages/privacy-policy', {
    title: 'Privacy Policy - Govt Exam Zone | Candidate Data Protection',
    metaDescription: 'Official Privacy Policy of Govt Exam Zone explaining data collection, cookies, Google AdSense compliance, and candidate privacy.',
    metaKeywords: 'Privacy Policy, Govt Exam Zone Privacy, Cookie Policy, AdSense Compliance',
    canonicalUrl: `${host}/privacy-policy`
  });
});

// Dedicated Terms & Conditions Page
router.get('/terms-conditions', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=1800');
  const host = buildPublicHost(req, res.locals.settings);
  res.render('pages/terms', {
    title: 'Terms and Conditions of Use - Govt Exam Zone',
    metaDescription: 'Review the official Terms and Conditions governing the use of Govt Exam Zone public educational information portal and services.',
    metaKeywords: 'Terms and Conditions, Terms of Use, Govt Exam Zone Legal Notice',
    canonicalUrl: `${host}/terms-conditions`
  });
});
router.get('/terms', (req, res) => res.redirect(301, '/terms-conditions'));

// Dedicated Disclaimer Policy Page
router.get('/disclaimer', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=1800');
  const host = buildPublicHost(req, res.locals.settings);
  res.render('pages/disclaimer', {
    title: 'Disclaimer Policy - Govt Exam Zone Official Recruitment Notice',
    metaDescription: 'Official Disclaimer Policy of Govt Exam Zone regarding government exam updates, third-party official links, and candidate advisory.',
    metaKeywords: 'Disclaimer, Govt Exam Zone Official Notice, Govt Exam Verification Advisory',
    canonicalUrl: `${host}/disclaimer`
  });
});

module.exports = router;
