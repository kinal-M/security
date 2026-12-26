const http = require('http'), zlib = require('zlib'), tls = require('tls'), net = require('net'), fs = require('fs');
const PORT = process.env.PORT || 3000, KEY = process.env.PSI_KEY || '';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['224.0.0.0',3]]) blocked.addSubnet(a, p);

const isBad = (ip, fam) => fam === 4 ? blocked.check(ip) : !/^[23]/.test(ip);
const lookup = (host, opts, cb) => require('dns').lookup(host, { all: true }, (e, list) => {
  if (e) return cb(e);
  if (list.some(x => isBad(x.address, x.family))) return cb(new Error('This address is not allowed'));
  opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
});

function once(url) {
  return new Promise((ok, fail) => {
    if (!/^https?:$/.test(url.protocol) || url.port) return fail(new Error('Only normal http/https websites are allowed'));
    const host = url.hostname.replace(/[[\]]/g, ''), fam = net.isIP(host);
    if (fam && isBad(host, fam)) return fail(new Error('This address is not allowed'));
    const req = require(url.protocol.slice(0, -1)).get(url, { lookup, signal: AbortSignal.timeout(15000), headers: { 'accept-encoding': 'gzip, br', 'user-agent': 'WebsiteTester/1.0' } }, res => {
      const parts = []; let size = 0;
      res.on('data', d => { size += d.length; parts.push(d); if (size > 3e6) req.destroy(new Error('Page is larger than 3 MB')); });
      res.on('error', fail);
      res.on('end', () => {
        try {
          let buf = Buffer.concat(parts); const enc = res.headers['content-encoding'], o = { maxOutputLength: 8e6 };
          if (buf.length && enc === 'gzip') buf = zlib.gunzipSync(buf, o);
          if (buf.length && enc === 'br') buf = zlib.brotliDecompressSync(buf, o);
          ok({ status: res.statusCode, headers: res.headers, body: buf.toString() });
        } catch (e) { fail(e); }
      });
    });
    req.on('error', fail);
  });
}

async function get(link) {
  let url = new URL(link);
  const start = Date.now();
  for (let hops = 0; hops < 6; hops++) {
    const r = await once(url), to = r.headers.location;
    if (r.status >= 300 && r.status < 400 && to) { url = new URL(to, url); continue; }
    return { ...r, url: url.href, ms: Date.now() - start, hops };
  }
  throw new Error('Too many redirects');
}

const sslDays = host => new Promise(done => {
  const s = tls.connect({ host, port: 443, servername: host, timeout: 10000 }, () => {
    done(Math.floor((new Date(s.getPeerCertificate().valid_to) - Date.now()) / 864e5)); s.end();
  });
  s.on('error', () => done(null));
  s.on('timeout', () => { s.destroy(); done(null); });
});

function check(p) {
  const issues = [], add = (level, problem, fix) => issues.push({ level, problem, fix });
  const h = p.body, title = (h.match(/<title[^>]*>([^<]*)/i) || [])[1];
  if (p.status >= 400) { add('High', `Page returns error ${p.status}`, 'Fix the link or the server route'); return issues; }
  if (p.ms > 1500) add('High', `Slow response: ${p.ms} ms`, 'Check server caching, database queries and hosting');
  else if (p.ms > 800) add('Medium', `Response ${p.ms} ms`, 'Add caching or a CDN');
  if (h.length > 500000) add('Medium', `HTML is very large: ${Math.round(h.length / 1024)} KB`, 'Reduce inline data and code');
  if (!p.headers['content-encoding']) add('Medium', 'Compression is off', 'Turn on Gzip or Brotli');
  if (!p.headers['cache-control']) add('Low', 'No Cache-Control header', 'Set caching rules');
  if (p.hops > 1) add('Low', `${p.hops} redirects`, 'Link straight to the final URL');
  if (!title || !title.trim()) add('High', 'Title missing', 'Write a unique title for each page');
  if (!/<meta[^>]+name=["']description["']/i.test(h)) add('Medium', 'Meta description missing', 'Add a meta description');
  if (!/<h1[\s>]/i.test(h)) add('Medium', 'No H1 heading found', 'Add one clear H1');
  if (!/<meta[^>]+name=["']viewport["']/i.test(h)) add('High', 'Mobile viewport missing', 'Add the viewport meta tag');
  if (/<meta[^>]+noindex/i.test(h) || /noindex/i.test(p.headers['x-robots-tag'] || '')) add('High', 'Page is hidden from search (noindex)', 'Remove it if this page should appear on Google');
  const imgs = h.match(/<img\b[^>]*>/gi) || [];
  const noAlt = imgs.filter(i => !/\salt=/i.test(i)).length;
  const noSize = imgs.filter(i => !(/\swidth=/i.test(i) && /\sheight=/i.test(i))).length;
  if (noAlt) add('Low', `${noAlt} images without alt text`, 'Add alt text');
  if (noSize) add('Low', `${noSize} images without width/height`, 'Set sizes so the layout does not jump');
  return issues;
}

async function speed(url) {
  const api = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  api.search = new URLSearchParams({ url, strategy: 'mobile', category: 'performance', ...(KEY && { key: KEY }) });
  const r = await fetch(api, { signal: AbortSignal.timeout(90000) });
  const j = await r.json();
  if (!r.ok) return { error: j.error?.message || `PageSpeed error ${r.status}` };
  const l = j.lighthouseResult, v = id => l.audits[id]?.displayValue || '-';
  const s = l.categories.performance.score;
  return { score: s == null ? '-' : Math.round(s * 100), lcp: v('largest-contentful-paint'), cls: v('cumulative-layout-shift'), tbt: v('total-blocking-time') };
}

async function scan(input, max, send) {
  const first = await get(/^https?:\/\//i.test(input) ? input : 'https://' + input);
  const root = new URL(first.url), queue = [root.href], seen = new Set(queue);
  const push = (link, base) => {
    try {
      const u = new URL(link.replace(/&amp;/g, '&'), base); u.hash = '';
      if (u.origin === root.origin && !seen.has(u.href) && !/\.(png|jpe?g|gif|webp|svg|pdf|zip|mp4|css|js|xml|ico)$/i.test(u.pathname)) { seen.add(u.href); queue.push(u.href); }
    } catch {}
  };
  try {
    const map = await get(root.origin + '/sitemap.xml');
    if (map.status === 200) for (const m of map.body.matchAll(/<loc>\s*([^<\s]+)/g)) push(m[1], root);
    else send({ note: 'No sitemap.xml found' });
  } catch { send({ note: 'Could not read sitemap.xml' }); }
  if (root.protocol !== 'https:') send({ note: 'Site is not using HTTPS' });
  else {
    const d = await sslDays(root.hostname);
    send({ note: d == null ? 'SSL check failed' : `SSL ${d} days left before expiry` });
  }
  let done = 0;
  while (done < queue.length && done < max && !send.closed()) {
    const batch = queue.slice(done, Math.min(done + 4, max));
    done += batch.length;
    await Promise.all(batch.map(async url => {
      try {
        const p = await get(url);
        if (p.status < 400 && !/html/i.test(p.headers['content-type'] || '')) return;
        for (const m of p.body.matchAll(/<a\b[^>]*?\shref=["']([^"']+)["']/gi)) push(m[1], p.url);
        send({ page: { url, status: p.status, ms: p.ms, issues: check(p) } });
      } catch (e) {
        send({ page: { url, status: 'Fail', ms: '-', issues: [{ level: 'High', problem: e.message, fix: 'Check the URL and server' }] } });
      }
    }));
  }
  send({ note: `${seen.size} URLs found, ${done} checked` });
  send({ note: 'Running the Google speed test on the homepage...' });
  try { send({ speed: await speed(root.href) }); } catch (e) { send({ speed: { error: e.message } }); }
}

const hits = new Map(); let active = 0;
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/scan') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    return res.end(fs.readFileSync(__dirname + '/index.html'));
  }
  const ip = (process.env.TRUST_PROXY && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
  const now = Date.now(), recent = (hits.get(ip) || []).filter(t => now - t < 36e5);
  res.writeHead(200, { 'content-type': 'application/x-ndjson' });
  const send = o => res.write(JSON.stringify(o) + '\n');
  send.closed = () => res.destroyed;
  if (recent.length >= 5) return res.end(JSON.stringify({ error: 'Limit reached: 5 checks per hour. Please try later.' }) + '\n');
  if (active >= 3) return res.end(JSON.stringify({ error: 'Server is busy. Please try again in a minute.' }) + '\n');
  hits.set(ip, [...recent, now]); active++;
  const max = Math.max(1, Math.min(Number(u.searchParams.get('max')) || 25, 100));
  try { await scan(u.searchParams.get('url') || '', max, send); }
  catch (e) { send({ error: 'Could not check this website: ' + (e.code || e.message) }); }
  finally { active--; res.end(); }
}).listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`Open: http://localhost:${PORT}`));
