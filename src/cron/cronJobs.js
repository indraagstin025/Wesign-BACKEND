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
        await flushLogsToDatabase();
    });

    console.log("✅ Cron Jobs initialized (Log flush setiap 5 menit)");
};
