import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { check, collect, derive } from '../src/pipeline.ts';
import type { Body, Thread } from '../src/schema.ts';

const ev = (id: string, timestamp: string, description = 'Rooms 207 210 passports unsent. 207 submitted. Assume fixed. Checks out tomorrow') => ({ id, timestamp, type: 't', description });
const body = (extra: Partial<Body> = {}): Body => ({
  hotel: { id: 'h', name: 'H', timezone: '+08:00' }, morningDate: '2026-05-30', proseText: '',
  events: [ev('old', '2026-05-28T23:30:00+08:00', 'Rooms 207 210 passports unsent. Assume fixed'), ev('now', '2026-05-30T01:00:00+08:00', '207 submitted')], ...extra,
});
type U = Thread['updates'][number];
const open: U = { ref: 'old', signal: 'issue' };
const done: U = { ref: 'now', signal: 'resolution', quote: '207 submitted' };
const thread = (updates: U[], extra: Partial<Thread> = {}): Thread => ({ text: 'Passport', category: 'compliance', flags: [], updates, ...extra });
const run = (threads: Thread[], b = body()) => derive(threads, collect(b), b);
const first = (t: Thread) => run([t, thread([open, done], { category: 'info' })]).items.find(i => i.text === t.text && i.category === t.category)!;
const post = async (answers: string[], payload: Body) => {
  let n = 0;
  const app = await buildApp(async () => answers[Math.min(n++, answers.length - 1)], false);
  return app.inject({ method: 'POST', url: '/handover', payload });
};

describe('pipeline', () => {
  it('cuts off after 07:00 hotel time', () => {
    const b = body({ events: [ev('in', '2026-05-29T23:00:00Z'), ev('out', '2026-05-29T23:01:00Z')] });
    expect(collect(b).map(s => s.id)).toEqual(['in']);
  });
  it('excludes prose from later shifts', () => {
    const b = body({ events: [], proseText: '## Night of Wed 27 May → morning Thu 28 May\n\n- leak', morningDate: '2026-05-27' });
    expect(collect(b)).toHaveLength(0);
  });
  it('resolves only with verbatim, unhedged, matching-room evidence', () => {
    expect(first(thread([open, done], { room: '207' })).state).toBe('newly_resolved');
    for (const [u, room] of [[{ ...done, quote: 'made up' }, '207'], [done, '210'], [{ ref: 'old', signal: 'resolution', quote: 'Assume fixed' }, '207']] as const)
      expect(first(thread([open, u], { room })).state).toBe('still_open');
  });
  it('takes the room from the cited events', () => {
    const b = body({ events: [{ ...ev('a', '2026-05-30T01:00:00+08:00'), room: '309' }] });
    expect(run([thread([{ ref: 'a', signal: 'issue' }])], b).items[0].room).toBe('309');
  });
  it('flags "tomorrow"', () => {
    const b = body({ events: [ev('a', '2026-05-30T00:45:00+08:00')] });
    expect(run([thread([{ ref: 'a', signal: 'issue' }], { category: 'maintenance' })], b).items[0]).toMatchObject({ priority: 'act', flags: ['ambiguous_date'] });
  });
  it('keeps mixed states inside a group', () => {
    const { items } = run([thread([open, done], { room: '207', group: 'Passports' }), thread([open], { room: '210', group: 'Passports' })]);
    expect(items.map(i => i.state).sort()).toEqual(['newly_resolved', 'still_open']);
    expect(new Set(items.map(i => i.groupId)).size).toBe(1);
  });
  it('hides old resolutions unless the group is open', () => {
    const old: U = { ref: 'old', signal: 'resolution', quote: 'passports' };
    expect(run([thread([old]), thread([done])]).omitted).toBe(1);
    expect(run([thread([old], { group: 'P' }), thread([open], { group: 'P' })]).omitted).toBe(0);
  });
  it('shows skipped entries as unclassified', () => {
    expect(run([]).items.map(i => i.classified)).toEqual([false, false]);
  });
  it('rejects unknown refs and invented numbers', () => {
    expect(check([thread([{ ref: 'nope', signal: 'issue' }], { text: 'x' })], collect(body()))).toHaveLength(1);
    expect(check([thread([open], { text: 'Charge 500' })], collect(body()))).toHaveLength(1);
  });
});

describe('POST /handover', () => {
  const none = '{"threads":[]}';
  it('warns on an empty feed', async () => {
    expect((await post([none], body({ events: [] }))).json().warnings).toEqual(['No input received; verify the feed.']);
  });
  it('returns 400 for a bad date', async () => {
    expect((await post([none], body({ morningDate: '2026-02-30' }))).statusCode).toBe(400);
  });
  it('returns 502 for bad output or a bad ref', async () => {
    const bad = JSON.stringify({ threads: [thread([{ ref: 'nope', signal: 'issue' }])] });
    for (const answer of ['not json', bad]) expect((await post([answer], body())).statusCode).toBe(502);
  });
  it('keeps unclassified entries, even if the retry breaks', async () => {
    const res = await post([none, 'not json'], body());
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(2);
  });
});