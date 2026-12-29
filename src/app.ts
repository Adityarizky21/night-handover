import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { Body, ModelOutput, type Thread } from './schema.ts';
import { check, collect, derive, type Source } from './pipeline.ts';
import { gemini, MODEL, type Generate } from './model.ts';

const file = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export async function buildApp(generate: Generate = gemini, logger = true) {
  const app = Fastify({ logger, bodyLimit: 256 * 1024 });
  const cache = new Map<string, Thread[]>();
  await app.register(rateLimit, { max: 20, timeWindow: '1 minute' });
  await app.register(fastifyStatic, { root: file('../public') });

  app.get('/sample', async () => ({
    ...JSON.parse(await readFile(file('../data/events.json'), 'utf8')),
    proseText: await readFile(file('../data/night-logs.md'), 'utf8'),
  }));

  async function link(sources: Source[], log: (o: object, m: string) => void) {
    const input = JSON.stringify(sources.map(s => ({ ...s, time: s.time ? new Date(s.time).toISOString() : 'unknown' })));
    let problems: string[] = [];
    let usable: Thread[] | undefined;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const retry = problems.length ? `\nYour last answer was rejected: ${problems.join('; ')}` : '';
      try {
        const { threads } = ModelOutput.parse(JSON.parse(await generate(input + retry)));
        problems = check(threads, sources);
        const used = new Set(threads.flatMap(t => t.updates.map(u => u.ref)));
        if (!problems.length) usable = threads;
        const missed = sources.filter(s => !used.has(s.id)).map(s => s.id);
        // Ask once for skipped entries; after that they are shown as unclassified.
        if (attempt === 1 && missed.length) problems.push(`entries not used: ${missed.join(', ')}`);
        if (!problems.length) return threads;
      } catch (error) {
        const e = error as Error;
        // API errors carry the status and reason. Other messages may quote guest text.
        problems = [e.name === 'ApiError' ? `ApiError: ${e.message.slice(0, 300)}` : e.name];
      }
      log({ attempt, problems }, 'model output rejected');
    }
    // A valid answer that only skipped entries survives a bad retry.
    return usable;
  }

  app.post('/handover', async (req, reply) => {
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid request', details: parsed.error.issues });
    const body = parsed.data;
    const { morningDate } = body;
    const sources = collect(body);
    if (!sources.length) return { morningDate, items: [], sources: {}, warnings: ['No input received; verify the feed.'] };

    const inputHash = createHash('sha256').update(JSON.stringify([body.hotel.id, morningDate, sources])).digest('hex');
    const context = { hotelId: body.hotel.id, morningDate, inputHash, sourceCount: sources.length, model: MODEL };
    const started = Date.now();
    const threads = cache.get(inputHash) ?? await link(sources, (o, m) => req.log.warn({ ...context, ...o }, m));
    if (!threads) return reply.code(502).send({ error: 'Could not generate the handover. Retry, or read the logs directly.' });
    if (cache.size >= 100) cache.clear();
    cache.set(inputHash, threads);

    const { items, omitted, unclassified } = derive(threads, sources, body);
    req.log.info({ ...context, latencyMs: Date.now() - started, omitted, unclassified, decisions: items.map(({ refs, category, state, priority }) => ({ refs, category, state, priority })) }, 'handover generated');

    const warnings: string[] = [];
    if (sources.some(s => s.time === undefined)) warnings.push('Some log text has no readable date. It may be from before or after this shift.');
    if (unclassified) warnings.push(`${unclassified} unclassified item(s) need human review. Their priority and state are placeholders.`);
    for (const i of items) if (i.flags.length) warnings.push(`Check (${i.flags.join(', ')}): ${i.room ? `Room ${i.room}: ` : ''}${i.text}`);
    const referenced = new Set(items.flatMap(i => i.refs));
    return { morningDate, items, warnings, omittedResolved: omitted, sources: Object.fromEntries(sources.filter(s => referenced.has(s.id)).map(s => [s.id, { text: s.text, time: s.time && new Date(s.time).toISOString() }])) };
  });

  return app;
}