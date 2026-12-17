/** Pure scheduling and retention rules (no I/O), so they can be tested on their own. */
export interface Schedule { frequency: "HOURLY" | "DAILY" | "WEEKLY"; everyHours: number; timeOfDay: string; weekday: number }

function localParts(at: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

/** The instant at which the clock in `timeZone` shows the given local time. */
function zoned(y: number, mo: number, d: number, h: number, mi: number, timeZone: string): Date {
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(t), timeZone);
    t += wanted - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
  }
  return new Date(t);
}

/** First scheduled time strictly after `from`. `weekday`: 0 = Sunday. */
export function nextRun(s: Schedule, from: Date, timeZone: string): Date {
  const [h, mi] = s.timeOfDay.split(":").map(Number);
  const now = localParts(from, timeZone);
  for (let day = 0; day <= 8; day++) {
    const base = new Date(Date.UTC(now.y, now.mo - 1, now.d + day));
    if (s.frequency === "WEEKLY" && base.getUTCDay() !== s.weekday) continue;
    const hours = s.frequency === "HOURLY" ? Array.from({ length: 24 }, (_, i) => i).filter((x) => x % s.everyHours === h % s.everyHours) : [h];
    for (const hour of hours) {
      const at = zoned(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hour, mi, timeZone);
      if (at > from) return at;
    }
  }
  return new Date(from.getTime() + 86400000);
}

/** Longest acceptable age of the newest good backup before the page and the alerts call it overdue. */
export const staleAfterMs = (s: Schedule) => (s.frequency === "HOURLY" ? s.everyHours * 2 : s.frequency === "DAILY" ? 36 : 24 * 8) * 3600000;

export interface Retention { keepDays: number; keepMonthly: number }

/** Which backups may be removed: not recent, not the newest of one of the last `keepMonthly` months, and never the three newest. */
export function expired<T extends { createdAt: Date }>(items: T[], r: Retention, now: Date): T[] {
  const sorted = [...items].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const keep = new Set<T>(sorted.slice(0, 3));
  const cutoff = now.getTime() - r.keepDays * 86400000;
  const oldestMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - Math.max(0, r.keepMonthly - 1), 1);
  const months = new Set<string>();
  for (const x of sorted) {
    if (x.createdAt.getTime() >= cutoff) keep.add(x);
    const month = x.createdAt.toISOString().slice(0, 7);
    if (r.keepMonthly > 0 && x.createdAt.getTime() >= oldestMonth && !months.has(month)) { months.add(month); keep.add(x); }
  }
  return sorted.filter((x) => !keep.has(x));
}
