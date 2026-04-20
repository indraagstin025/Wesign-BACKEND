/**
 * Cron Jobs Index
 * Import dan inisialisasi semua cron jobs di sini
 */

import { initPremiumExpiryJob } from "./premiumExpiryJob.js";
import { initCronJobs as initLogFlushJob } from "./cronJobs.js";

export const initAllCronJobs = () => {
  console.log("🕐 [Cron] Initializing all cron jobs...");

  // 1. Premium Expiry Check - Setiap hari jam 00:05
  initPremiumExpiryJob();

  // 2. ✅ Redis Log Buffer Flush - Setiap 5 menit
  initLogFlushJob();

  console.log("✅ [Cron] All cron jobs initialized.");
};

export default initAllCronJobs;

