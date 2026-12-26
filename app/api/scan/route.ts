import { scan } from '@/lib/scanner';

export const runtime = 'nodejs';
const hits = new Map<string, number[]>();
let active = 0;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const ip = (process.env.TRUST_PROXY && req.headers.get('x-forwarded-for')?.split(',').pop()?.trim()) || 'all';
  const recent = (hits.get(ip) ?? []).filter(t => Date.now() - t < 36e5);
  let gone = false;
  const stream = new ReadableStream({
    async start(out) {
      const enc = new TextEncoder();
      const send = Object.assign(
        (o: object) => { if (!gone) out.enqueue(enc.encode(JSON.stringify(o) + '\n')); },
        { closed: () => gone }
      );
      if (recent.length >= 5) send({ error: 'Limit reached: 5 checks per hour. Please try later.' });
      else if (active >= 3) send({ error: 'Server is busy. Please try again in a minute.' });
      else {
        hits.set(ip, [...recent, Date.now()]);
        active++;
        const max = Math.max(1, Math.min(Number(q.get('max')) || 25, 100));
        try { await scan(q.get('url') ?? '', max, send); }
        catch (e) { send({ error: 'Could not check this website: ' + ((e as NodeJS.ErrnoException).code || (e as Error).message) }); }
        finally { active--; }
      }
      if (!gone) out.close();
    },
    cancel() { gone = true; }
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
}
