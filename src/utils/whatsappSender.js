import axios from "axios";
import { withNetworkRetry, isTransientNetworkError } from "./networkRetry.js";
import logger from "./logger.js";

/**
 * [BE-25] Timeout per request agar tidak hang bila Fonnte API tidak responsive.
 * 10 detik = balance antara latency tolerance dan freeing connection slot.
 */
const FONNTE_TIMEOUT_MS = 10000;

/**
 * Mengirim pesan ke WhatsApp menggunakan Fonnte.
 *
 * [BE-25] Sebelumnya single attempt — kalau API hiccup transient (timeout,
 *   5xx Bad Gateway), notif langsung gagal. Sekarang pakai `withNetworkRetry`
 *   helper (sama dengan BackblazeFileStorage / SupabaseFileStorage):
 *   - Linear backoff 1s/2s
 *   - Max 3 attempts total
 *   - Hanya retry untuk transient error (timeout, 5xx). Business error
 *     (status:false dari Fonnte) tidak retry — return apa adanya.
 *   - Timeout 10 detik per request (sebelumnya tidak ada → bisa hang).
 *
 * @param {string} target - Nomor HP Tujuan (Bisa format 08xx dan 628xx)
 * @param {string} message - Isi pesan teks yang akan dikirim.
 * @returns {Promise<object|null>} Response data dari Fonnte atau null jika gagal.
 */
export const sendWhatsappNotification = async (target, message) => {
    if (!process.env.FONNTE_TOKEN) {
        logger.warn("[WhatsApp] FONNTE_TOKEN belum di set di .env. Notifikasi tidak dikirim.");
        return null;
    }

    try {
        const response = await withNetworkRetry(
            () => axios.post(
                "https://api.fonnte.com/send",
                {
                    target: target,
                    message: message,
                    countryCode: "62",
                },
                {
                    headers: {
                        Authorization: process.env.FONNTE_TOKEN,
                    },
                    timeout: FONNTE_TIMEOUT_MS,
                }
            ),
            {
                label: `WhatsApp:${target}`,
                maxRetries: 3,
                isRetryable: (err) => {
                    // Axios timeout / abort → retry
                    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") return true;
                    // Pakai default detector (5xx, fetch failed, dll)
                    return isTransientNetworkError(err);
                },
            }
        );

        if (response.data.status === false) {
            logger.error(
                `[WhatsApp] Gagal mengirim ke ${target}: ${response.data.reason || response.data.detail || "unknown"}`,
            );
        } else {
            logger.info(`[WhatsApp] Sukses kirim ke ${target}`);
        }

        return response.data;
    } catch (error) {
        // Final fail setelah retry exhaustion atau non-retryable error
        logger.error(`[WhatsApp] Final fail ke ${target}: ${error.message}`);
        return null;
    }
};
