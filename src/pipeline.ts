import type { Body, Thread } from './schema.ts';

export type Source = { id: string; text: string; time?: number; room?: string | null; guest?: string | null; type?: string; status?: string };

const HOUR = 3_600_000;
export const window = (b: Body) => {
  const cutoff = Date.parse(`${b.morningDate}T07:00:00${b.hotel.timezone}`);
  return { cutoff, start: cutoff - 8 * HOUR };
};

// "... → morning Thu 28 May" gives that morning's 07:00. The year comes from morningDate.
function headerTime(line: string, b: Body) {
  const m = line.match(/morning\D*?(\d{1,2})\s+([A-Za-z]{3})/i);
  if (!m) return undefined;
  const month = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[2].toLowerCase()) / 3 + 1;
  if (!Number.isInteger(month) || month < 1) return undefined;
  const at = (y: number) => Date.parse(`${y}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}T07:00:00${b.hotel.timezone}`);
  const year = Number(b.morningDate.slice(0, 4));
  const t = at(year) - window(b).cutoff > 180 * 24 * HOUR ? at(year - 1) : at(year);
  return Number.isNaN(t) ? undefined : t;
}

export function collect(b: Body): Source[] {
  const { cutoff } = window(b);
  const events: Source[] = b.events.map(e => ({
    id: e.id, text: e.description, time: Date.parse(e.timestamp),
    room: e.room, guest: e.guest, type: e.type, status: e.status,
  }));

  const chunks: Source[] = [];
  const hasHeader = b.proseText.split('\n').some(l => l.startsWith('##') && headerTime(l, b) !== undefined);
  let time: number | undefined;
  let seenHeader = false;
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text) chunks.push({ id: `prose_${chunks.length + 1}`, text, time });
    buffer = [];
  };
  for (const line of b.proseText.split(/\r?\n/)) {
    if (line.startsWith('#') || line.trim() === '---' || !line.trim()) {
      flush();
      if (line.startsWith('##')) { time = headerTime(line, b); seenHeader = true; }
      continue;
    }
    if (hasHeader && !seenHeader && line.startsWith('>')) continue; // file preamble
    if (/^\s*[-*]\s/.test(line)) flush();
    buffer.push(line);
  }
  flush();

  return [...events, ...chunks].filter(s => s.time === undefined || s.time <= cutoff);
}

export function check(threads: Thread[], sources: Source[]): string[] {
  const byId = new Map(sources.map(s => [s.id, s]));
  return threads.flatMap(t => {
    const unknown = t.updates.filter(u => !byId.has(u.ref)).map(u => `unknown ref ${u.ref}`);
    const cited = t.updates.map(u => `${byId.get(u.ref)?.text} ${byId.get(u.ref)?.room}`).join(' ');
    const known = new Set(cited.match(/\d+/g));
    const invented = (`${t.text} ${t.group ?? ''} ${t.room ?? ''}`.match(/\d+/g) ?? []).filter(n => !known.has(n)).map(n => `number ${n} is not in the cited sources`);
    return [...unknown, ...invented];
  });
}

const ACT = ['safety_welfare', 'departure_risk', 'compliance', 'contradiction'];
const HEDGE = /assum|probably|i think|should be|might|mungkin|sepertinya|应该|可能/i;
const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

// The model only reports evidence. This decides whether it really settles the issue.
function proves(u: Thread['updates'][number], source: Source, room?: string) {
  if (u.signal !== 'resolution' || !u.quote?.trim()) return false;
  if (!flat(source.text).includes(flat(u.quote)) || HEDGE.test(u.quote)) return false;
  const rooms = `${source.text} ${source.room ?? ''}`.match(/\b\d{3}\b/g);
  return !room || !rooms || rooms.includes(room);
}

export function derive(threads: Thread[], sources: Source[], b: Body) {
  const { start } = window(b);
  const byId = new Map(sources.map(s => [s.id, s]));
  const used = new Set(threads.flatMap(t => t.updates.map(u => u.ref)));
  const missed: Thread[] = sources.filter(s => !used.has(s.id)).map(s => ({
    text: s.text, category: 'unclassified', updates: [{ ref: s.id, signal: 'issue' }], flags: [],
  }));

  const all = [...threads, ...missed].map(t => {
    const classified = t.category !== 'unclassified';
    const updates = t.updates
      .map(u => ({ ...u, source: byId.get(u.ref)!, time: byId.get(u.ref)!.time ?? 0 }))
      .sort((x, y) => x.time - y.time);
    let resolvedAt: number | undefined;
    for (const u of updates) {
      if (proves(u, u.source, t.room)) resolvedAt = u.time;
      else if (u.signal === 'issue' || u.signal === 'assumption') resolvedAt = undefined;
    }
    const flags = new Set(t.flags);
    if (updates.at(-1)!.signal === 'assumption') flags.add('unverified');
    // "Tomorrow" written overnight can mean either morning, so code flags it.
    if (updates.some(u => /\btomorrow\b|\bbesok\b|明天|明早/i.test(u.source.text))) flags.add('ambiguous_date');
    const doubt = flags.has('contradiction') || flags.has('unverified');
    if (doubt || !classified) resolvedAt = undefined;
    // A plain remark has nothing to resolve.
    const remark = t.category === 'info' && !doubt && updates.every(u => u.signal === 'note');
    if (remark) resolvedAt = updates.at(-1)!.time;

    const state = updates[0].time >= start ? 'new_tonight'
      : resolvedAt === undefined ? 'still_open'
      : resolvedAt >= start ? 'newly_resolved' : 'resolved_earlier';
    const priority = !classified ? 'pending'
      : resolvedAt !== undefined ? 'fyi'
      : ACT.includes(t.category) || (flags.has('ambiguous_date') && t.category !== 'info') ? 'act' : 'pending';
    const text = classified ? t.text : `Unclassified: ${t.text.slice(0, 160)}`;
    const rooms = [...new Set(updates.flatMap(u => u.source.room ?? []))];
    const room = t.room ?? (rooms.length === 1 ? rooms[0] : undefined);
    return { text, category: t.category, classified, priority, state, room, group: t.group, flags: [...flags], refs: [...new Set(updates.map(u => u.ref))] };
  });

  // A group needs two or more issues with a shared source or the same category.
  const grouped = all.map(({ group, ...item }) => {
    const peers = all.filter(o => group && o.group === group);
    const linked = peers.length > 1 && (peers.every(o => o.category === item.category)
      || peers.every(o => o.refs.some(r => peers.some(x => x !== o && x.refs.includes(r)))));
    return linked ? { ...item, groupId: `group_${flat(group!).replaceAll(' ', '_')}`, groupTitle: group } : { ...item, groupId: undefined, groupTitle: undefined };
  });

  const openGroups = new Set(grouped.filter(i => i.state !== 'resolved_earlier').map(i => i.groupId).filter(Boolean));
  const items = grouped.filter(i => i.state !== 'resolved_earlier' || openGroups.has(i.groupId));
  const order = { act: 0, pending: 1, fyi: 2 };
  items.sort((x, y) => order[x.priority as keyof typeof order] - order[y.priority as keyof typeof order]);
  return { items, omitted: grouped.length - items.length, unclassified: items.filter(i => !i.classified).length };
}