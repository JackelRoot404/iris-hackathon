// US-Eastern wall time to UTC without an Intl time-zone database.
// US rule since 2007: DST from 2:00 on the 2nd Sunday of March to 2:00 on the
// 1st Sunday of November.

function nthSunday(year: number, month: number, n: number): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((7 - firstDow) % 7) + (n - 1) * 7;
}

export function isEasternDst(year: number, month: number, day: number, hour: number): boolean {
  if (month < 3 || month > 11) return false;
  if (month > 3 && month < 11) return true;
  if (month === 3) {
    const d = nthSunday(year, 3, 2);
    return day > d || (day === d && hour >= 2);
  }
  const d = nthSunday(year, 11, 1);
  return day < d || (day === d && hour < 2);
}

export function easternToUtcIso(year: number, month: number, day: number, hour: number, minute: number): string {
  const offset = isEasternDst(year, month, day, hour) ? 4 : 5;
  return isoSeconds(Date.UTC(year, month - 1, day, hour + offset, minute));
}

export function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

/** "11/20/2026" -> "2026-11-20" */
export function usDate(mdy: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(mdy.trim());
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}
