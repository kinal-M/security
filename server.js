// Run on your computer: node server.js  ->  http://localhost:3000
process.env.ALLOW_LOCAL = '1';
const http = require('http'), fs = require('fs'), path = require('path');
const audit = require('./lib/audit');

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname !== '/api/audit') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }
  let out;
  try { out = await audit(u.searchParams.get('url').trim()); }
  catch { out = { error: 'Could not open the website. Check the URL and try again.' }; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(out));
}).listen(3000, '127.0.0.1', () => console.log('Open http://localhost:3000'));
