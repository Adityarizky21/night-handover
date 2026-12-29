import { z } from 'zod';

const Event = z.looseObject({
  id: z.string().min(1).refine(id => !id.startsWith('prose_'), 'reserved prefix'),
  timestamp: z.iso.datetime({ offset: true }),
  type: z.string(),
  room: z.string().nullish(),
  guest: z.string().nullish(),
  description: z.string(),
  status: z.string().optional(),
});

export const Body = z.object({
  hotel: z.looseObject({ id: z.string(), name: z.string(), timezone: z.string().regex(/^[+-](0\d|1[0-4]):[0-5]\d$/) }),
  events: z.array(Event).max(500).refine(e => new Set(e.map(x => x.id)).size === e.length, 'duplicate event id'),
  proseText: z.string(),
  morningDate: z.iso.date(),
});
export type Body = z.infer<typeof Body>;

export const ModelOutput = z.object({
  threads: z.array(z.object({
    text: z.string().min(1),
    category: z.enum(['safety_welfare', 'departure_risk', 'compliance', 'contradiction', 'billing_dispute', 'approval_needed', 'maintenance', 'guest_request', 'suspicious_instruction', 'info', 'unclassified']),
    room: z.string().optional(),
    group: z.string().optional(),
    updates: z.array(z.object({ ref: z.string(), signal: z.enum(['issue', 'progress', 'resolution', 'assumption', 'note']), quote: z.string().optional() })).min(1),
    flags: z.array(z.enum(['contradiction', 'ambiguous_date', 'unverified', 'instruction_like'])),
  })),
});
export type Thread = z.infer<typeof ModelOutput>['threads'][number];
