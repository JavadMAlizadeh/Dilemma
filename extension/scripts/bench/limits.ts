// Usage limits for the benchmark harness: which call errors mean "out of quota, wait", and how long.
// A CLI that hit a limit says so in its error; the harness waits the limit out instead of failing
// the unit. Messages seen so far:
//   Antigravity  "Individual quota reached. ... Resets in 3h58m56s."
//   Claude Code  "You've hit your 5-hour limit · resets 7am (America/New_York) · out of usage credits"
//                "You've hit your weekly limit · resets 10am (America/New_York) · out of usage credits"

export const LIMIT_RE =
  /rate.?limit|usage limit|limit reached|hit your (?:[\w-]+ )?limit|out of (?:usage )?credits|too many requests|\b429\b|quota|resets? (?:at|in|on)\b|resets \d|try again (?:later|in)|overloaded|\b529\b|capacity/i;

export const TRANSIENT_RE = /timed? ?out|took longer|ECONNRESET|ETIMEDOUT|socket hang up|network|\b50[0234]\b|internal server error|exited with code|returned no answer|empty answer|stream/i;

/** Longest wait the harness believes; anything longer is read as a misparse. */
const MAX_WAIT = 8 * 86_400_000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** The wall clock in a time zone at an instant: [year, month 0-11, day, hours, minutes, weekday 0-6]. */
function wallClock(t: number, timeZone: string): [number, number, number, number, number, number] {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  }).formatToParts(new Date(t));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return [Number(get('year')), Number(get('month')) - 1, Number(get('day')), Number(get('hour')) % 24, Number(get('minute')), DAYS.indexOf(get('weekday').toLowerCase())];
}

/** The instant at which a time zone's wall clock shows this date and time (days may overflow the month). */
function zonedInstant(y: number, mo: number, d: number, h: number, mi: number, timeZone: string): number {
  const asUtc = Date.UTC(y, mo, d, h, mi);
  let t = asUtc;
  // Two passes settle the zone's offset, also across a daylight-saving change.
  for (let i = 0; i < 2; i++) {
    const [wy, wmo, wd, wh, wmi] = wallClock(t, timeZone);
    t += asUtc - Date.UTC(wy, wmo, wd, wh, wmi);
  }
  return t;
}

function validZone(zone: string | undefined): string {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!zone) return local;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return local;
  }
}

/**
 * Milliseconds until a quota resets, if the message says: a duration ("Resets in 4h1m2s",
 * "try again in 35m") or a clock time ("resets 10am (America/New_York)", "resets 7:30pm",
 * "resets Wed 10am", "resets Dec 24, 10am"). A clock time without a zone is read in the local
 * zone, and without a date it is the next time the clock shows it.
 */
export function resetDelay(message: string, now = Date.now()): number | undefined {
  const inDuration = /(?:resets?|try again)\s+in\s+((?:\d+\s*[hms]\w*\s*)+)/i.exec(message);
  if (inDuration) {
    let ms = 0;
    for (const [, n, unit] of inDuration[1].matchAll(/(\d+)\s*([hms])/gi)) ms += Number(n) * (unit.toLowerCase() === 'h' ? 3_600_000 : unit.toLowerCase() === 'm' ? 60_000 : 1000);
    return ms > 0 && ms < MAX_WAIT ? ms : undefined;
  }
  const clock =
    /resets?\s+(?:at\s+|on\s+)?(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)\))?/i.exec(message);
  if (!clock) return undefined;
  const [, weekday, month, dayOfMonth, hour, minute, ampm, zone] = clock;
  const tz = validZone(zone);
  const h = (Number(hour) % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  const mi = Number(minute ?? 0);
  if (Number(hour) < 1 || Number(hour) > 12 || mi > 59) return undefined;
  const [y, mo, d, , , wd] = wallClock(now, tz);
  let at: number | undefined;
  if (month) {
    const m = MONTHS.indexOf(month.toLowerCase());
    at = zonedInstant(y, m, Number(dayOfMonth), h, mi, tz);
    if (at <= now) at = zonedInstant(y + 1, m, Number(dayOfMonth), h, mi, tz);
  } else {
    const want = weekday ? DAYS.indexOf(weekday.toLowerCase()) : -1;
    for (let k = 0; k <= 7 && at === undefined; k++) {
      if (want >= 0 && (wd + k) % 7 !== want) continue;
      const t = zonedInstant(y, mo, d + k, h, mi, tz);
      if (t > now) at = t;
    }
  }
  if (at === undefined) return undefined;
  const ms = at - now;
  return ms > 0 && ms < MAX_WAIT ? ms : undefined;
}

/** Activity labels the providers report that are not tool use. */
const NOT_TOOLS = new Set(['thinking', 'loading the model']);

/** True when a provider's activity label (TurnRequest.onActivity) names a tool call. */
export function isToolActivity(label: string): boolean {
  return !NOT_TOOLS.has(label.trim().toLowerCase());
}
