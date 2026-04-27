import cron from "node-cron";
import { flushLogsToDatabase } from "../middleware/trafficLogger.js";

/**
 * ✅ Cron Job: Memindahkan API Log dari Redis Buffer ke PostgreSQL.
 * Berjalan setiap 5 menit untuk batch insert.
 */
export const initCronJobs = () => {
    // Flush API Logs setiap 5 menit
    cron.schedule("*/5 * * * *", async () => {
        console.log("[Cron] ⏰ Memulai flush API logs dari Redis ke PostgreSQL...");

        // FIX: Bungkus dalam try/catch agar error di dalam flushLogsToDatabase
        // yang tidak tertangkap tidak bisa menghentikan proses node-cron
        // dan menyebabkan server crash.
        try {
            await flushLogsToDatabase();
        } catch (err) {
            // Jangan crash server hanya karena cron job gagal.
            // Error sudah di-log di dalam flushLogsToDatabase,
            // tapi tangkap di sini sebagai safety net terakhir.
            console.error("[Cron] ❌ Unexpected error saat flush log:", err.message);
        }
    });

    console.log("✅ Cron Jobs initialized (Log flush setiap 5 menit)");
};
