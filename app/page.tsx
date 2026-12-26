'use client';
import { useState, type FormEvent } from 'react';

type Level = 'High' | 'Medium' | 'Low';
type Issue = { level: Level; problem: string; fix: string };
type Page = { url: string; status: number | string; issues: Issue[] };
const weight = { High: 15, Medium: 5, Low: 2 };

export default function Home() {
  const [url, setUrl] = useState('');
  const [max, setMax] = useState('25');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [pages, setPages] = useState<Page[]>([]);

  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setNotes([]); setPages([]); setStatus('Checking your website...');
    let failed = '';
    try {
      const r = await fetch('/api/scan?' + new URLSearchParams({ url: url.trim(), max }));
      if (!r.ok || !r.body) throw new Error('server error ' + r.status);
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop()!;
        for (const line of lines.filter(Boolean)) {
          const m = JSON.parse(line);
          if (m.page) setPages(p => [...p, m.page]);
          if (m.error) failed = m.error;
          if (m.note) setNotes(n => [...n, m.note]);
          if (m.speed) setNotes(n => [...n, m.speed.error ? 'Google speed test unavailable: ' + m.speed.error : `Google mobile speed: ${m.speed.score}/100, main content ${m.speed.lcp}, layout shift ${m.speed.cls}`]);
        }
      }
    } catch (err) { failed = 'Connection failed: ' + (err as Error).message; }
    setStatus(failed || 'Check complete.'); setBusy(false);
  }

  const groups: Record<string, Issue & { urls: string[] }> = {};
  let penalty = 0;
  for (const p of pages) {
    penalty += Math.min(100, p.issues.reduce((a, i) => a + weight[i.level], 0));
    for (const i of p.issues) {
      const k = i.problem.replace(/\d+( ms| KB)?/g, '').trim();
      (groups[k] ??= { ...i, problem: k, urls: [] }).urls.push(p.url);
    }
  }
  const list = Object.values(groups).sort((a, b) => weight[b.level] - weight[a.level] || b.urls.length - a.urls.length);

  function download() {
    const q = (v: unknown) => '"' + String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"';
    const rows = [['URL', 'Priority', 'HTTP', 'Problem', 'Fix'], ...pages.flatMap(p => p.issues.map(i => [p.url, i.level, p.status, i.problem, i.fix]))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' }));
    a.download = 'developer-report.csv';
    a.click();
  }

  return (
    <main>
      <h1>Website Tester</h1>
      <p>Find slow pages, errors and SEO problems, then send the report to your developer.</p>
      <form onSubmit={run}>
        <input id="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="yourwebsite.com" aria-label="Website address" />
        <select value={max} onChange={e => setMax(e.target.value)} aria-label="Pages to check">
          {['10', '25', '100'].map(n => <option key={n} value={n}>{n} pages</option>)}
        </select>
        <button id="go" disabled={busy}>Check website</button>
      </form>
      <p role="status">{status} {pages.length > 0 && `${pages.length} pages checked.`}</p>
      {notes.map((n, i) => <div key={i}>{n}</div>)}
      {!busy && pages.length > 0 && <>
        <div id="score">{Math.round(100 - penalty / pages.length)}/100</div>
        <button id="dl" onClick={download}>Download developer report</button>
      </>}
      {list.map(g => (
        <div key={g.problem} className={'item ' + g.level}>
          <div>{g.level} priority: {g.problem}</div>
          <div>How to fix: {g.fix}</div>
          <details><summary>{g.urls.length} affected pages</summary>{g.urls.map(u => <div key={u}>{u}</div>)}</details>
        </div>
      ))}
      <p><small>Check only websites you own or have permission to test. The score is our own estimate, not a Google score.</small></p>
    </main>
  );
}
