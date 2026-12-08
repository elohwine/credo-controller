/**
 * The words that say which job an inbox item is about (mirrors src/config/fieldJobInboxCopy.ts on the server;
 * keep the two identical). A job is named by its store and PO, then its work, where and when it is booked.
 * Used when a card has no copy of its own (a job seen only through its run).
 */

export interface FieldJobCopyInput {
  reference?: unknown;
  poNumber?: unknown;
  storeNumber?: unknown;
  orderType?: unknown;
  problemType?: unknown;
  description?: unknown;
  priority?: unknown;
  scheduledDate?: unknown;
  scheduledTime?: unknown;
  location?: unknown;
  clientName?: unknown;
}

export interface FieldJobCopy {
  title: string;
  about: string;
  where: string;
  summary: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function text(value: unknown, max = 200): string {
  const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
}

function bookedOn(value: unknown): string {
  const raw = text(value, 40);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return raw;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month}` : raw;
}

function priorityWord(value: unknown): string {
  const key = text(value, 40).toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'urgent') return 'Urgent';
  if (key === 'out_of_hours') return 'Out of hours';
  return '';
}

function orderWord(value: unknown): string {
  const key = text(value, 20).toLowerCase();
  if (key === 'ppm') return 'PPM';
  if (key === 'reactive') return 'Reactive';
  return '';
}

export function fieldJobCopy(input: FieldJobCopyInput | null | undefined, fallbackRef?: string): FieldJobCopy {
  const job = input || {};
  const store = text(job.storeNumber, 40);
  const po = text(job.poNumber, 80);
  const reference = text(job.reference, 80);
  const ref = reference && !UUID.test(reference) ? reference : text(fallbackRef, 80);
  const numbered = po || (ref && !UUID.test(ref) ? ref : '');
  const client = text(job.clientName, 80);
  const title = store
    ? `Store ${store.replace(/^store\s*/i, '')}${po ? ` · PO ${po}` : ref && !UUID.test(ref) ? ` · Job ${ref}` : ''}`
    : po
      ? `PO ${po}`
      : client
        ? `${client}${numbered ? ` · Job ${numbered}` : ''}`
        : numbered
          ? `Job ${numbered}`
          : 'Field job';
  const problem = text(job.problemType, 60);
  const about = [orderWord(job.orderType), problem, text(job.description, 140)]
    .filter((part, index, all) => part && all.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === index)
    .join(' · ');
  const when = bookedOn(job.scheduledDate);
  const time = text(job.scheduledTime, 20);
  const where = [
    text(job.location, 90),
    when ? `Booked ${when}${time ? ` ${time}` : ''}` : '',
    priorityWord(job.priority),
  ]
    .filter(Boolean)
    .join(' · ');
  return { title, about, where, summary: [about, where].filter(Boolean).join('\n') };
}
