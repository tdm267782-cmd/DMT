export const VIEWS_TRACKING_EPOCH_MS = Date.UTC(2026, 11, 16, 11, 30, 0);

export interface LegacyViewInput {
  createdAt: Date | string;
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
}

/**
 * Computes a provable minimum unique-viewer baseline for posts published before
 * viewport view tracking launched. New posts created after launch start at 0.
 */
export function computeLegacyBaselineViews(post: LegacyViewInput): number {
  const createdMs =
    post.createdAt instanceof Date
      ? post.createdAt.getTime()
      : new Date(post.createdAt).getTime();
  if (!Number.isFinite(createdMs) || createdMs >= VIEWS_TRACKING_EPOCH_MS) {
    return 0;
  }
  const reactionsFloor =
    Math.max(0, Number(post.likesCount || 0)) + Math.max(0, Number(post.dislikesCount || 0));
  const commentsFloor = Number(post.commentsCount || 0) > 0 ? 1 : 0;
  return Math.max(1, reactionsFloor, commentsFloor);
}

export function resolveTotalPostViews(post: LegacyViewInput, trackedUniqueViews: number): number {
  const safeTracked = Math.max(0, Math.floor(Number(trackedUniqueViews || 0)));
  return computeLegacyBaselineViews(post) + safeTracked;
}

export function formatCompactViews(count: number): string {
  const safe = Math.max(0, Math.floor(Number(count || 0)));
  if (safe < 1000) return String(safe);
  if (safe < 1_000_000) {
    const k = safe / 1000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  const m = safe / 1_000_000;
  return `${m >= 100 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, '')}M`;
}

export interface MaintenanceScheduleConfig {
  maintenanceScheduleEnabled: boolean;
  maintenanceScheduleDays: number[]; // 0 (Sun) .. 6 (Sat)
  maintenanceScheduleStartTime: string; // HH:MM (24h)
  maintenanceScheduleEndTime: string; // HH:MM (24h)
  maintenanceScheduleTimezone: string; // IANA timezone e.g. 'Asia/Kolkata' or 'UTC'
}

export const DAY_OF_WEEK_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function isValidScheduleTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

export function parseTimeToMinutes(hhmm: string): number | null {
  if (!isValidScheduleTime(hhmm)) return null;
  const [hStr, mStr] = hhmm.trim().split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  return h * 60 + m;
}

export function isValidIanaTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function normalizeScheduleDays(days: unknown): number[] {
  if (!Array.isArray(days)) return [];
  const valid = new Set<number>();
  for (const d of days) {
    const n = Number(d);
    if (Number.isInteger(n) && n >= 0 && n <= 6) {
      valid.add(n);
    }
  }
  return Array.from(valid).sort((a, b) => a - b);
}

/**
 * Evaluates whether the single configured recurring weekly maintenance schedule
 * is active at `nowMs` in the configured IANA timezone.
 * Supports both same-day windows (09:00 -> 17:00) and overnight windows (22:00 -> 06:00).
 */
export function isScheduledMaintenanceActive(
  schedule: MaintenanceScheduleConfig,
  nowMs = Date.now()
): boolean {
  if (!schedule.maintenanceScheduleEnabled) return false;
  const days = normalizeScheduleDays(schedule.maintenanceScheduleDays);
  if (days.length === 0) return false;

  const startMin = parseTimeToMinutes(schedule.maintenanceScheduleStartTime);
  const endMin = parseTimeToMinutes(schedule.maintenanceScheduleEndTime);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const tz = isValidIanaTimeZone(schedule.maintenanceScheduleTimezone)
    ? schedule.maintenanceScheduleTimezone.trim()
    : 'UTC';

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(nowMs));

    const weekdayPart = parts.find((p) => p.type === 'weekday')?.value || '';
    const hourPart = Number(parts.find((p) => p.type === 'hour')?.value);
    const minPart = Number(parts.find((p) => p.type === 'minute')?.value);

    const dayIndex = WEEKDAY_MAP[weekdayPart];
    if (dayIndex === undefined || !Number.isFinite(hourPart) || !Number.isFinite(minPart)) {
      return false;
    }

    const currentMin = (hourPart % 24) * 60 + minPart;
    const daySet = new Set(days);

    if (startMin < endMin) {
      return daySet.has(dayIndex) && currentMin >= startMin && currentMin < endMin;
    }

    // Overnight window: e.g. 22:00 -> 06:00 carries from selected day into next morning
    if (currentMin >= startMin && daySet.has(dayIndex)) {
      return true;
    }
    const prevDayIndex = (dayIndex + 6) % 7;
    return currentMin < endMin && daySet.has(prevDayIndex);
  } catch {
    return false;
  }
}
