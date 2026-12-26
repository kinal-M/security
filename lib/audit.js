const dns = require('dns').promises;
// Public hosting: never fetch private or internal addresses
const isPrivate = ip => /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^::|^f[cd]|^fe80/i.test(ip);

async function get(url, opt = {}) {
  const signal = opt.signal || AbortSignal.timeout(15000);
  for (let hop = 0; hop < 6; hop++) {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error('Blocked address');
    if (!process.env.ALLOW_LOCAL) {
      const ips = await dns.lookup(u.hostname.replace(/^\[|\]$/g, ''), { all: true });
      if (ips.some(i => isPrivate(i.address))) throw new Error('Blocked address');
    }
    const r = await fetch(u, { ...opt, signal, redirect: 'manual' });
    const next = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (!next) return r;
    url = new URL(next, u).href;
  }
  throw new Error('Too many redirects');
}
const tags = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) || [];
const attr = (tag, a) => (tag.match(new RegExp(`\\s${a}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(1).find(v => v !== undefined);

async function speed(url, strategy) {
  const key = process.env.PSI_KEY ? `&key=${process.env.PSI_KEY}` : '';
  try {
    const r = await get(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=${strategy}${key}`, { signal: AbortSignal.timeout(30000) });
    const lh = (await r.json()).lighthouseResult, score = lh?.categories?.performance?.score;
    return typeof score === 'number' ? { score: Math.round(score * 100), audits: lh.audits } : null;
  } catch { return null; }
}

async function audit(input) {
  const start = /^https?:\/\//i.test(input) ? input : 'https://' + input;
  const t0 = Date.now();
  const res = await get(start);
  const html = await res.text();
  const ms = Date.now() - t0, url = new URL(res.url), h = res.headers;
  const checks = [];
  // level: critical = blocks launch, warn = should improve
  const add = (group, name, ok, fix, level = 'warn') => checks.push({ group, name, ok: !!ok, fix, level });

  const metas = tags(html, 'meta');
  const meta = n => metas.find(m => [attr(m, 'name'), attr(m, 'property')].some(v => v?.toLowerCase() === n));
  const content = n => (meta(n) && attr(meta(n), 'content')) || '';
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim();

  add('Basic', `Page loads (status ${res.status})`, res.ok, 'Fix the server error', 'critical');
  add('Basic', `Server response ${ms} ms`, ms < 1500, 'Add caching or a CDN');
  add('SEO', `Title (${title.length} characters)`, title.length >= 10 && title.length <= 65, 'Write a unique title of 10-65 characters');
  const d = content('description').length;
  add('SEO', `Meta description (${d} characters)`, d >= 50 && d <= 165, 'Add a description of 50-165 characters');
  add('SEO', 'Single H1 heading', tags(html, 'h1').length === 1, 'Use exactly one H1 on the page');
  add('SEO', 'Canonical tag', tags(html, 'link').some(l => attr(l, 'rel') === 'canonical'), 'Add <link rel="canonical">');
  const imgs = tags(html, 'img'), noAlt = imgs.filter(i => !/\salt(\s|=|\/|>)/i.test(i)).length;
  add('SEO', `Image alt (${noAlt}/${imgs.length} missing)`, !noAlt, 'Add alt text to images');
  add('SEO', 'Open Graph title and image', content('og:title') && content('og:image'), 'Add og:title and og:image');
  add('SEO', 'Schema markup', /application\/ld\+json|itemscope/i.test(html), 'Add JSON-LD schema');
  add('Mobile', 'Viewport tag', meta('viewport'), 'Add the viewport meta tag', 'critical');

  const noindex = /noindex|none\b/i.test(content('robots') + ' ' + content('googlebot') + ' ' + (h.get('x-robots-tag') || ''));
  add('Google', 'Indexing allowed (no noindex)', !noindex, 'Remove noindex', 'critical');

  const text = async p => { try { const r = await get(new URL(p, url.origin).href); return r.ok ? await r.text() : null; } catch { return null; } };
  const robots = await text('/robots.txt');
  const isRobots = robots !== null && !/^\s*</.test(robots);
  add('Google', 'robots.txt', isRobots, 'Create a /robots.txt file');
  // "Disallow: /" in the "User-agent: *" group blocks the whole site
  let agents = [], inRules = false, blocked = false;
  for (const line of (isRobots ? robots : '').split(/\r?\n/)) {
    const [k, ...v] = line.split('#')[0].split(':'), key = k.trim().toLowerCase(), val = v.join(':').trim();
    if (key === 'user-agent') { if (inRules) { agents = []; inRules = false; } agents.push(val); }
    else if (key === 'allow' || key === 'disallow') { inRules = true; if (key === 'disallow' && val === '/' && agents.includes('*')) blocked = true; }
  }
  add('Google', 'robots.txt does not block the site', !blocked, 'Remove "Disallow: /"', 'critical');
  const smUrl = isRobots && robots.match(/^\s*sitemap:\s*(\S+)/im)?.[1];
  const sm = await text(smUrl || '/sitemap.xml');
  add('Google', 'sitemap.xml', sm && /<(urlset|sitemapindex)/i.test(sm), 'Create sitemap.xml and list it in robots.txt');

  add('Security', 'HTTPS', url.protocol === 'https:', 'Install an SSL certificate', 'critical');
  for (const [name, header] of [['HSTS', 'strict-transport-security'], ['Content Security Policy', 'content-security-policy'], ['X-Content-Type-Options', 'x-content-type-options'], ['Referrer-Policy', 'referrer-policy']])
    add('Security', name, h.get(header), `Set the ${header} header`);
  add('Security', 'Clickjacking protection', h.get('x-frame-options') || /frame-ancestors/i.test(h.get('content-security-policy') || ''), 'Set the X-Frame-Options header');

  add('CDN / Cache', 'Compression', h.get('content-encoding'), 'Turn on Brotli or Gzip');
  add('CDN / Cache', 'Cache-Control header', h.get('cache-control'), 'Set caching headers');
  add('CDN / Cache', 'CDN detected', h.get('cf-ray') || h.get('x-amz-cf-id') || h.get('x-vercel-id') || h.get('x-nf-request-id') || h.get('x-served-by'), 'Use a CDN such as Cloudflare');

  // Check the first 30 internal links on the page
  const links = [...new Set(tags(html, 'a').map(a => attr(a, 'href')).filter(Boolean).map(x => { try { const u = new URL(x, url); u.hash = ''; return u.origin === url.origin ? u.href : null; } catch { return null; } }).filter(Boolean))].slice(0, 30);
  const broken = (await Promise.all(links.map(async l => { try { const r = await get(l); await r.body?.cancel(); return [404, 410].includes(r.status) || r.status >= 500 ? l : null; } catch { return l; } }))).filter(Boolean);
  add('Basic', `Broken links (${broken.length}/${links.length} checked)`, !broken.length, broken.join(', '), 'critical');

  // SEO
  add('SEO', 'Page language set', /<html[^>]*\slang\s*=/i.test(html), 'Add lang="en" (or your language) to the <html> tag');
  add('SEO', 'Favicon', tags(html, 'link').some(l => /icon/i.test(attr(l, 'rel') || '')) || await text('/favicon.ico') !== null, 'Add a favicon');
  const status = async (u, opt) => { try { const r = await get(u, opt); await r.body?.cancel(); return r; } catch { return null; } };
  const nf = await status(new URL('/missing-page-check-' + Date.now(), url.origin).href);
  if (nf) add('Basic', 'Missing pages return 404', nf.status === 404, 'Return status 404 for pages that do not exist');

  // Google crawling: first 10 URLs in the sitemap
  const locs = [...(sm || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(x => x[1].replace(/&amp;/g, '&')).filter(x => x.startsWith(url.origin) && !/\.xml$/i.test(x)).slice(0, 10);
  if (locs.length) {
    const bad = (await Promise.all(locs.map(async l => (await status(l))?.ok ? null : l))).filter(Boolean);
    add('Google', `Sitemap URLs that open (${locs.length - bad.length}/${locs.length} checked)`, !bad.length, 'Fix or remove: ' + bad.join(', '));
  }

  // Security
  const http1 = await status('http://' + url.host);
  if (http1) add('Security', 'HTTP redirects to HTTPS', http1.url.startsWith('https:'), 'Add a 301 redirect from HTTP to HTTPS');
  add('Security', 'No mixed content', url.protocol !== 'https:' || !/<(img|script|iframe|source|video|audio)\b[^>]*\ssrc\s*=\s*["']http:/i.test(html), 'Load all files over https://');
  add('Security', 'Forms do not submit over HTTP', !tags(html, 'form').some(f => /^http:/i.test(attr(f, 'action') || '')), 'Use https:// in form actions');
  add('Security', 'No obvious secret keys in page HTML', !/sk_live_[0-9a-zA-Z]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY/.test(html), 'Remove the key from the page and replace it with a new one', 'critical');

  // Responsive: media queries or a responsive CSS framework
  const sheets = tags(html, 'link').filter(l => attr(l, 'rel') === 'stylesheet').map(l => attr(l, 'href')).filter(Boolean).slice(0, 5);
  const styles = await Promise.all(sheets.map(async x => { try { return await (await get(new URL(x, url).href)).text(); } catch { return ''; } }));
  add('Mobile', 'Responsive CSS found', /@media[^{]*(width|orientation)|bootstrap|tailwind|class\s*=\s*["'][^"']*\b(sm|md|lg):/i.test(html + styles.join('')), 'Add CSS media queries for mobile, tablet and desktop');
  add('Mobile', 'Zoom is not blocked', !/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/i.test(content('viewport')), 'Remove user-scalable=no and maximum-scale=1');

  const scripts = tags(html, 'script').filter(s => attr(s, 'src'));
  const head = html.split(/<\/head>/i)[0];
  const blocking = tags(head, 'script').filter(s => attr(s, 'src') && !/\s(async|defer)\b|type\s*=\s*["']?module/i.test(s)).length;
  const css = tags(html, 'link').filter(l => attr(l, 'rel') === 'stylesheet').length;
  const kb = Math.round(Buffer.byteLength(html) / 1024);
  const noSize = imgs.filter(i => !attr(i, 'width') || !attr(i, 'height')).length;
  const noLazy = imgs.slice(2).filter(i => attr(i, 'loading') !== 'lazy').length;
  const oldImg = imgs.filter(i => /\.(jpe?g|png|gif)(\?|$)/i.test(attr(i, 'src') || '')).length;
  const tip = (name, ok, simple, fix) => { add('Speed', name, ok, fix); checks.at(-1).simple = simple; };
  tip(`HTML size ${kb} KB`, kb <= 200, 'Make the page lighter', 'Minify HTML and move large inline code or data out of the page');
  tip(`Render-blocking scripts: ${blocking}`, !blocking, 'The page waits before it shows', 'Add defer or async to scripts in <head>');
  tip(`Script files: ${scripts.length}`, scripts.length <= 15, 'Remove plugins you do not use', 'Remove or combine unused JavaScript');
  tip(`CSS files: ${css}`, css <= 5, 'Too many style files slow the page', 'Combine and minify CSS');
  tip(`Images without lazy loading: ${noLazy}`, !noLazy, 'Lower images load too early', 'Add loading="lazy" to images below the first screen');
  tip(`Images without width/height: ${noSize}`, !noSize, 'The page may jump while loading', 'Set width and height on <img> to reduce CLS');
  tip(`Old image formats: ${oldImg}`, !oldImg, 'Pictures can be made smaller', 'Convert JPG, PNG and GIF to WebP or AVIF');

  const [m, dt] = await Promise.all([speed(url.href, 'mobile'), speed(url.href, 'desktop')]);
  const mobile = m?.score ?? null, desktop = dt?.score ?? null;
  for (const [id, label, simple, fix] of [
    ['first-contentful-paint', 'First Contentful Paint', 'Time until something appears', 'Cut server delay and render-blocking files'],
    ['largest-contentful-paint', 'Largest Contentful Paint', 'Time until the main content appears', 'Compress and preload the largest image or text font'],
    ['total-blocking-time', 'Total Blocking Time', 'The page is slow to respond to taps', 'Split long JavaScript tasks and remove unused code'],
    ['cumulative-layout-shift', 'Cumulative Layout Shift', 'The page jumps while loading', 'Reserve space for images, ads and embeds']]) {
    const a = m?.audits?.[id];
    if (a) tip(`${label} (mobile): ${a.displayValue}`, a.score >= 0.9, simple, fix);
  }
  for (const [n, s] of [['Mobile', mobile], ['Desktop', desktop]])
    if (s !== null) add('Speed', `${n} speed ${s}/100`, s >= 90, 'Follow the PageSpeed Insights suggestions');

  // What is on the site now, and ready-to-copy code for missing items
  const src = list => list.slice(0, 5).map(i => attr(i, 'src') || '(no src)').join(', ');
  const now = [
    ['Title', title || 'No title found'],
    ['Meta description', content('description') || 'No description found'],
    ['Single H1', `${tags(html, 'h1').length} H1 headings found`],
    ['Image alt', 'Images without alt: ' + src(imgs.filter(i => !/\salt(\s|=|\/|>)/i.test(i)))],
    ['Images without lazy', 'Images: ' + src(imgs.slice(2).filter(i => attr(i, 'loading') !== 'lazy'))],
    ['Images without width', 'Images: ' + src(imgs.filter(i => !attr(i, 'width') || !attr(i, 'height')))],
    ['Old image', 'Images: ' + src(imgs.filter(i => /\.(jpe?g|png|gif)(\?|$)/i.test(attr(i, 'src') || '')))]];
  const code = {
    'Canonical tag': `<link rel="canonical" href="${url.href}">`,
    'Viewport tag': '<meta name="viewport" content="width=device-width, initial-scale=1">',
    'Open Graph title and image': `<meta property="og:title" content="Your page title">\n<meta property="og:image" content="${url.origin}/your-image.jpg">`,
    'Schema markup': `<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Your site name","url":"${url.origin}/"}</script>`,
    'robots.txt': `User-agent: *\nAllow: /\nSitemap: ${url.origin}/sitemap.xml` };
  for (const c of checks) {
    c.now = now.find(([k]) => c.name.startsWith(k))?.[1];
    c.code = code[c.name];
  }

  const critical = checks.filter(c => !c.ok && c.level === 'critical').length;
  const score = Math.round(100 * checks.filter(c => c.ok).length / checks.length);
  return { url: url.href, brokenLinks: broken.length, score, critical, mobile, desktop, checks };
}

module.exports = audit;
