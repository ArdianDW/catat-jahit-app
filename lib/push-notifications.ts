import webpush from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { getWibNowParts, addDaysToDateStr } from "@/lib/utils/wib";

const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
const vapidSubject = process.env.VAPID_SUBJECT || "mailto:admin@catatjahit.app";

if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}

export interface ReminderResult {
  success: boolean;
  message: string;
  totalOrders: number;
  totalSubscribers: number;
  sentCount: number;
  failedCount: number;
}

export interface ReminderOptions {
  supabase?: SupabaseClient;
  deadlineDays?: number;
}

export async function sendDeadlineReminderPush(
  isTest: boolean = false,
  options?: ReminderOptions
): Promise<ReminderResult> {
  if (!vapidPublicKey || !vapidPrivateKey) {
    return {
      success: false,
      message: "Kunci VAPID belum dikonfigurasi di lingkungan server.",
      totalOrders: 0,
      totalSubscribers: 0,
      sentCount: 0,
      failedCount: 0,
    };
  }

  const supabase = options?.supabase ?? (await createClient());

  const { data: subscriptions, error: subError } = await supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth");

  if (subError) {
    console.error("Error fetching push subscriptions:", subError);
    return {
      success: false,
      message: `Gagal membaca push subscriptions: ${subError.message}`,
      totalOrders: 0,
      totalSubscribers: 0,
      sentCount: 0,
      failedCount: 0,
    };
  }

  const activeSubs = subscriptions || [];
  if (activeSubs.length === 0) {
    return {
      success: !isTest,
      message: isTest
        ? "Belum ada perangkat yang mengaktifkan izin notifikasi push. Aktifkan notifikasi di perangkat ini terlebih dahulu."
        : "Belum ada perangkat yang mengaktifkan izin notifikasi push.",
      totalOrders: 0,
      totalSubscribers: 0,
      sentCount: 0,
      failedCount: 0,
    };
  }

  const { dateStr: todayStr } = getWibNowParts();

  let deadlineDays = 3;
  if (typeof options?.deadlineDays === "number") {
    deadlineDays = options.deadlineDays;
  } else {
    const { data: settingData } = await supabase
      .from("notification_settings")
      .select("deadline_days")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (settingData?.deadline_days && typeof settingData.deadline_days === "number") {
      deadlineDays = settingData.deadline_days;
    }
  }

  const limitStr = addDaysToDateStr(todayStr, deadlineDays);

  const { data: orders, error: orderError } = await supabase
    .from("orders")
    .select(
      `
      id,
      nomor_order,
      tanggal_deadline,
      status,
      pelanggan:pelanggan_id ( nama_pelanggan )
    `
    )
    .in("status", ["Antri", "Dikerjakan"])
    .lte("tanggal_deadline", limitStr)
    .order("tanggal_deadline", { ascending: true });

  if (orderError) {
    console.error("Error fetching deadline orders:", orderError);
    return {
      success: false,
      message: `Gagal membaca pesanan deadline: ${orderError.message}`,
      totalOrders: 0,
      totalSubscribers: activeSubs.length,
      sentCount: 0,
      failedCount: 0,
    };
  }

  interface UrgentOrderRaw {
    id: string;
    nomor_order: string;
    tanggal_deadline: string;
    status: string;
    pelanggan: { nama_pelanggan: string } | { nama_pelanggan: string }[] | null;
  }

  const urgentOrders = (orders as unknown as UrgentOrderRaw[]) || [];

  if (urgentOrders.length === 0 && !isTest) {
    return {
      success: true,
      message: `Tidak ada pesanan yang mendekati deadline (H-${deadlineDays} s.d lewat deadline). Notifikasi tidak dikirim.`,
      totalOrders: 0,
      totalSubscribers: activeSubs.length,
      sentCount: 0,
      failedCount: 0,
    };
  }

  let notifTitle = "CatatJahit - Pengingat Deadline Pagi";
  let notifBody = "Semua pesanan jahit terpantau aman dan terkendali.";
  const targetUrl = "/beranda";

  if (urgentOrders.length === 1) {
    const single = urgentOrders[0];
    const pelangganData = Array.isArray(single.pelanggan)
      ? single.pelanggan[0]
      : single.pelanggan;
    const nama = pelangganData?.nama_pelanggan || single.nomor_order;

    const diffDays = Math.round(
      (new Date(single.tanggal_deadline).getTime() - new Date(todayStr).getTime()) /
        (1000 * 60 * 60 * 24)
    );

    if (diffDays < 0) {
      notifTitle = "🚨 Pesanan Lewat Deadline!";
      notifBody = `Pesanan ${nama} sudah lewat deadline ${Math.abs(diffDays)} hari. Segera selesaikan!`;
    } else if (diffDays === 0) {
      notifTitle = "⚠️ Deadline Hari Ini!";
      notifBody = `Pesanan ${nama} harus selesai hari ini. Semangat menjahit!`;
    } else if (diffDays === 1) {
      notifTitle = "⏰ Deadline Besok!";
      notifBody = `Pesanan ${nama} memiliki batas waktu pengerjaan besok.`;
    } else {
      notifTitle = `🧵 Pengingat Deadline (H-${deadlineDays})`;
      notifBody = `Pesanan ${nama} tersisa ${diffDays} hari lagi.`;
    }
  } else if (urgentOrders.length > 1) {
    const overdueCount = urgentOrders.filter(
      (o) => o.tanggal_deadline < todayStr
    ).length;
    const todayCount = urgentOrders.filter(
      (o) => o.tanggal_deadline === todayStr
    ).length;

    if (overdueCount > 0) {
      notifTitle = `🚨 ${overdueCount} Pesanan Lewat Deadline!`;
      notifBody = `Ada total ${urgentOrders.length} pesanan yang harus diprioritaskan hari ini. Ketuk untuk membuka.`;
    } else if (todayCount > 0) {
      notifTitle = `⚠️ ${todayCount} Pesanan Deadline Hari Ini!`;
      notifBody = `Ada total ${urgentOrders.length} pesanan mendekati deadline dalam waktu dekat.`;
    } else {
      notifTitle = `🧵 ${urgentOrders.length} Pesanan Mendekati Deadline`;
      notifBody = `Pengingat pagi: ada ${urgentOrders.length} pesanan yang harus diselesaikan dalam ${deadlineDays} hari ke depan.`;
    }
  } else if (isTest) {
    notifTitle = "🔔 Tes Notifikasi - CatatJahit";
    notifBody = "Semua pesanan aman dan terkendali. Fitur pengingat deadline berfungsi normal!";
  }

  const payload = JSON.stringify({
    title: notifTitle,
    body: notifBody,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    url: targetUrl,
  });

  let sentCount = 0;
  let failedCount = 0;

  for (const sub of activeSubs) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        payload
      );
      sentCount++;
    } catch (err: unknown) {
      failedCount++;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 410 || statusCode === 404) {
        await supabase
          .from("push_subscriptions")
          .delete()
          .eq("endpoint", sub.endpoint);
      }
    }
  }

  return {
    success: sentCount > 0,
    message:
      sentCount > 0
        ? `Notifikasi ${isTest ? "tes " : ""}berhasil dikirim ke ${sentCount} perangkat${
            failedCount > 0 ? ` (${failedCount} gagal/kedaluwarsa)` : ""
          }.`
        : `Gagal mengirim notifikasi (${failedCount} gagal/kedaluwarsa).`,
    totalOrders: urgentOrders.length,
    totalSubscribers: activeSubs.length,
    sentCount,
    failedCount,
  };
}

export async function sendWelcomePush(sub: {
  endpoint: string;
  p256dh: string;
  auth: string;
}) {
  if (!vapidPublicKey || !vapidPrivateKey) {
    return { success: false, error: "Kunci VAPID belum dikonfigurasi." };
  }

  try {
    const payload = JSON.stringify({
      title: "CatatJahit - Notifikasi Aktif! 🔔",
      body: "Pengingat deadline otomatis telah aktif sesuai jadwal di menu Pengaturan.",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      url: "/beranda",
    });

    await webpush.sendNotification(
      {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      },
      payload
    );

    return { success: true };
  } catch (err: unknown) {
    console.error("Error sendWelcomePush:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : "Gagal mengirim notifikasi selamat datang",
    };
  }
}
