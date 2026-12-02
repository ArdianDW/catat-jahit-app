export interface WibNowParts {
  dateStr: string;
  timeStr: string;
  hour: number;
  minute: number;
  totalMinutes: number;
}

const wibFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function getWibNowParts(now: Date = new Date()): WibNowParts {
  const parts = Object.fromEntries(
    wibFormatter.formatToParts(now).map((p) => [p.type, p.value])
  );
  const hourStr = (parts.hour ?? "00").padStart(2, "0");
  const minuteStr = (parts.minute ?? "00").padStart(2, "0");
  const hour = parseInt(hourStr, 10);
  const minute = parseInt(minuteStr, 10);

  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${hourStr}:${minuteStr}`,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
  };
}

export function parseTimeToMinutes(
  timeStr: string | null | undefined,
  fallbackMinutes = 8 * 60
): number {
  if (!timeStr) return fallbackMinutes;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeStr.trim());
  if (!match) return fallbackMinutes;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    const fallback = new Date();
    fallback.setUTCDate(fallback.getUTCDate() + days);
    return fallback.toISOString().slice(0, 10);
  }
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export type NotificationSkipReason =
  | "already_sent_today"
  | "before_target_time"
  | "outside_exact_minute"
  | "past_window";

export interface NotificationTimingParams {
  nowMinutes: number;
  targetMinutes: number;
  todayDateStr: string;
  lastSentDate: string | null;
  hasLastSentDateCol: boolean;
  windowMinutes?: number;
}

export function shouldSendNotificationNow({
  nowMinutes,
  targetMinutes,
  todayDateStr,
  lastSentDate,
  hasLastSentDateCol,
  windowMinutes = 60,
}: NotificationTimingParams): {
  shouldSend: boolean;
  reason?: NotificationSkipReason;
} {
  if (hasLastSentDateCol && lastSentDate === todayDateStr) {
    return { shouldSend: false, reason: "already_sent_today" };
  }

  if (nowMinutes < targetMinutes) {
    return { shouldSend: false, reason: "before_target_time" };
  }

  if (!hasLastSentDateCol) {
    if (nowMinutes !== targetMinutes) {
      return { shouldSend: false, reason: "outside_exact_minute" };
    }
    return { shouldSend: true };
  }

  if (nowMinutes >= targetMinutes + windowMinutes) {
    return { shouldSend: false, reason: "past_window" };
  }

  return { shouldSend: true };
}
