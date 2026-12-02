import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import crypto from "crypto";
import { sendDeadlineReminderPush } from "@/lib/push-notifications";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getWibNowParts,
  parseTimeToMinutes,
  shouldSendNotificationNow,
  type NotificationSkipReason,
} from "@/lib/utils/wib";

export const dynamic = "force-dynamic";

function isAuthorized(authHeader: string | null, secret: string | undefined): boolean {
  if (!authHeader || !secret) return false;
  const expected = `Bearer ${secret}`;
  const headerBuf = Buffer.from(authHeader);
  const expectedBuf = Buffer.from(expected);
  if (headerBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(headerBuf, expectedBuf);
}

interface SettingRow {
  user_id: string;
  deadline_days: number | null;
  notif_time: string | null;
  is_active: boolean | null;
  last_sent_date?: string | null;
}

function getSkipMessage(
  reason: NotificationSkipReason | undefined,
  wibDate: string,
  wibTime: string,
  targetTime: string
): string {
  switch (reason) {
    case "already_sent_today":
      return `Notifikasi hari ini (${wibDate}) sudah pernah dikirim.`;
    case "before_target_time":
      return `Waktu saat ini (${wibTime} WIB) belum mencapai jadwal (${targetTime} WIB).`;
    case "outside_exact_minute":
      return `Waktu saat ini (${wibTime} WIB) tidak sesuai dengan jadwal (${targetTime} WIB).`;
    case "past_window":
      return `Waktu saat ini (${wibTime} WIB) sudah melewati batas jendela pengiriman (${targetTime} WIB).`;
    default:
      return `Waktu saat ini (${wibTime} WIB) belum sesuai jadwal (${targetTime} WIB).`;
  }
}

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (process.env.NODE_ENV === "production" && !cronSecret) {
    console.error("[cron/reminder] CRON_SECRET belum disetel di environment produksi!");
    return NextResponse.json(
      { success: false, error: "Konfigurasi server tidak lengkap" },
      { status: 500 }
    );
  }

  if (!isAuthorized(authHeader, cronSecret) && process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { success: false, error: "Akses tidak diizinkan" },
      { status: 401 }
    );
  }

  const adminClient = createAdminClient();
  if (!adminClient && process.env.NODE_ENV === "production") {
    console.error("[cron/reminder] SUPABASE_SERVICE_ROLE_KEY belum disetel di environment produksi!");
    return NextResponse.json(
      {
        success: false,
        error: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di environment server",
      },
      { status: 500 }
    );
  }

  const supabase = adminClient ?? (await createClient());
  const warnings: string[] = [];
  if (!adminClient) {
    warnings.push(
      "SUPABASE_SERVICE_ROLE_KEY belum disetel; cron eksternal tanpa cookie login dapat terblokir RLS."
    );
  }

  const isManualTest = request.nextUrl.searchParams.get("test") === "true";
  const wibNow = getWibNowParts();

  let settingData: SettingRow | null = null;
  let hasLastSentDateCol = true;

  try {
    const { data: initialSetting, error: initialError } = await supabase
      .from("notification_settings")
      .select("user_id, deadline_days, notif_time, is_active, last_sent_date")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (initialError && /last_sent_date/i.test(initialError.message)) {
      hasLastSentDateCol = false;
      warnings.push(
        "Kolom last_sent_date belum tersedia di tabel notification_settings; jalankan migrasi SQL."
      );
      const { data: fallbackSetting } = await supabase
        .from("notification_settings")
        .select("user_id, deadline_days, notif_time, is_active")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      settingData = (fallbackSetting as SettingRow | null) ?? null;
    } else if (!initialError) {
      settingData = (initialSetting as SettingRow | null) ?? null;
    }
  } catch {
  }

  const deadlineDays =
    typeof settingData?.deadline_days === "number" ? settingData.deadline_days : 3;
  const notifTime = settingData?.notif_time || "08:00";
  const isActive = settingData?.is_active ?? true;
  const targetMinutes = parseTimeToMinutes(notifTime);
  const warning = warnings.length > 0 ? warnings.join(" ") : undefined;

  if (!isManualTest) {
    if (!isActive) {
      return NextResponse.json({
        success: true,
        skipped: true,
        message: "Notifikasi dinonaktifkan di pengaturan",
        wibTime: wibNow.timeStr,
        targetTime: notifTime,
        deadlineDays,
        ...(warning ? { warning } : {}),
      });
    }

    const decision = shouldSendNotificationNow({
      nowMinutes: wibNow.totalMinutes,
      targetMinutes,
      todayDateStr: wibNow.dateStr,
      lastSentDate: settingData?.last_sent_date ?? null,
      hasLastSentDateCol: hasLastSentDateCol && Boolean(settingData?.user_id),
      windowMinutes: 60,
    });

    if (!decision.shouldSend) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: decision.reason,
        message: getSkipMessage(decision.reason, wibNow.dateStr, wibNow.timeStr, notifTime),
        wibTime: wibNow.timeStr,
        targetTime: notifTime,
        deadlineDays,
        ...(warning ? { warning } : {}),
      });
    }
  }

  const result = await sendDeadlineReminderPush(isManualTest, {
    supabase,
    deadlineDays,
  });

  if (
    !isManualTest &&
    hasLastSentDateCol &&
    settingData?.user_id &&
    (result.sentCount > 0 ||
      (result.totalSubscribers > 0 && result.totalOrders === 0 && result.success))
  ) {
    await supabase
      .from("notification_settings")
      .update({ last_sent_date: wibNow.dateStr })
      .eq("user_id", settingData.user_id);
  }

  return NextResponse.json({
    ...result,
    wibTime: wibNow.timeStr,
    targetTime: notifTime,
    deadlineDays,
    ...(warning ? { warning } : {}),
  });
}

export async function POST(request: NextRequest) {
  return GET(request);
}
