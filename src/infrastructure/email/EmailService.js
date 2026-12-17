import { withNetworkRetry } from "../../utils/networkRetry.js";
import logger from "../../utils/logger.js";

const RESEND_API_URL = "https://api.resend.com/emails";
const EMAIL_TIMEOUT_MS = Number.parseInt(process.env.EMAIL_TIMEOUT_MS || "10000", 10);
const EMAIL_MAX_ATTEMPTS = Number.parseInt(process.env.EMAIL_MAX_ATTEMPTS || "3", 10);


/**
 * @module EmailService
 * @description Service untuk mengirim email transaksional via Resend API.
 *
 * Digunakan untuk:
 * - Reset password link
 * - Email verification (opsional, bisa ditambah nanti)
 * - Notifikasi penting lainnya
 *
 * Konfigurasi via environment variables:
 * - RESEND_API_KEY: API key dari dashboard Resend
 * - RESEND_FROM_EMAIL: Alamat pengirim (harus verified domain atau onboarding@resend.dev)
 */
export class EmailService {
  constructor() {
    this.apiKey = process.env.RESEND_API_KEY;
    this.fromEmail = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

    if (!this.apiKey) {
      logger.warn("[EmailService] RESEND_API_KEY tidak ditemukan. Email tidak akan terkirim.");
    }
  }

  /**
   * Kirim email via Resend API.
   * @param {object} options
   * @param {string} options.to - Alamat email tujuan
   * @param {string} options.subject - Subject email
   * @param {string} options.html - Body email (HTML)
   * @param {string} [options.text] - Body email (plain text fallback)
   * @returns {Promise<{ id: string } | null>} ID email yang terkirim, atau null jika gagal/disabled
   */
  async send({ to, subject, html, text }) {
    if (!this.apiKey) {
      logger.warn(`[EmailService] Skipped (no API key): "${subject}" -> ${to}`);
      return null;
    }

    try {
      const data = await withNetworkRetry(
        async () => {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), EMAIL_TIMEOUT_MS);
          try {
            const response = await fetch(RESEND_API_URL, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${this.apiKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                from: this.fromEmail,
                to,
                subject,
                html,
                ...(text ? { text } : {}),
              }),
              signal: controller.signal,
            });

            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
              const err = new Error(body?.message || `Resend error ${response.status}`);
              err.status = response.status;
              err.response = { status: response.status, data: body };
              throw err;
            }
            return body;
          } finally {
            clearTimeout(timeout);
          }
        },
        { label: "Resend email", maxRetries: EMAIL_MAX_ATTEMPTS }
      );

      return { id: data.id };
    } catch (err) {
      logger.error(`[EmailService] Gagal kirim email ke ${to}: ${err.message}`);
      return null;
    }
  }

  /**
   * Kirim email reset password dengan link.
   * @param {string} email - Email tujuan
   * @param {string} resetUrl - Full URL reset password (termasuk token)
   * @param {string} [userName] - Nama user (opsional, untuk personalisasi)
   */
  async sendResetPasswordEmail(email, resetUrl, userName = null) {
    const displayName = userName || email.split("@")[0];

    return this.send({
      to: email,
      subject: "[DigiSign] Reset Password Anda",
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px;">
          <div style="text-align: center; margin-bottom: 32px;">
            <h1 style="font-size: 24px; font-weight: 700; color: #18181b; margin: 0;">DigiSign</h1>
          </div>
          
          <div style="background: #ffffff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 32px;">
            <h2 style="font-size: 18px; font-weight: 600; color: #18181b; margin: 0 0 16px;">
              Reset Password
            </h2>
            
            <p style="font-size: 14px; color: #52525b; line-height: 1.6; margin: 0 0 24px;">
              Halo <strong>${displayName}</strong>,<br><br>
              Kami menerima permintaan untuk mereset password akun DigiSign Anda. 
              Klik tombol di bawah untuk membuat password baru:
            </p>
            
            <div style="text-align: center; margin: 32px 0;">
              <a href="${resetUrl}" 
                 style="display: inline-block; background: #10b981; color: #ffffff; font-size: 14px; font-weight: 600; text-decoration: none; padding: 12px 32px; border-radius: 8px;">
                Reset Password
              </a>
            </div>
            
            <p style="font-size: 12px; color: #a1a1aa; line-height: 1.5; margin: 24px 0 0;">
              Link ini berlaku selama <strong>15 menit</strong>. 
              Jika Anda tidak meminta reset password, abaikan email ini — akun Anda tetap aman.
            </p>
          </div>
          
          <p style="font-size: 11px; color: #a1a1aa; text-align: center; margin-top: 24px;">
            © ${new Date().getFullYear()} DigiSign. Email ini dikirim otomatis, jangan membalas.
          </p>
        </div>
      `,
      text: `Halo ${displayName},\n\nKlik link berikut untuk reset password DigiSign Anda:\n${resetUrl}\n\nLink berlaku 15 menit.\n\nJika Anda tidak meminta ini, abaikan email ini.`,
    });
  }

  /**
   * Kirim email verifikasi akun baru.
   * @param {string} email - Email tujuan
   * @param {string} verifyUrl - Full URL verifikasi
   * @param {string} [userName] - Nama user
   */
  async sendVerificationEmail(email, verifyUrl, userName = null) {
    const displayName = userName || email.split("@")[0];

    return this.send({
      to: email,
      subject: "[DigiSign] Verifikasi Email Anda",
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px;">
          <div style="text-align: center; margin-bottom: 32px;">
            <h1 style="font-size: 24px; font-weight: 700; color: #18181b; margin: 0;">DigiSign</h1>
          </div>
          
          <div style="background: #ffffff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 32px;">
            <h2 style="font-size: 18px; font-weight: 600; color: #18181b; margin: 0 0 16px;">
              Selamat Datang! 🎉
            </h2>
            
            <p style="font-size: 14px; color: #52525b; line-height: 1.6; margin: 0 0 24px;">
              Halo <strong>${displayName}</strong>,<br><br>
              Terima kasih telah mendaftar di DigiSign. 
              Verifikasi email Anda untuk mengaktifkan akun:
            </p>
            
            <div style="text-align: center; margin: 32px 0;">
              <a href="${verifyUrl}" 
                 style="display: inline-block; background: #10b981; color: #ffffff; font-size: 14px; font-weight: 600; text-decoration: none; padding: 12px 32px; border-radius: 8px;">
                Verifikasi Email
              </a>
            </div>
            
            <p style="font-size: 12px; color: #a1a1aa; line-height: 1.5; margin: 24px 0 0;">
              Link ini berlaku selama <strong>24 jam</strong>. 
              Jika Anda tidak mendaftar di DigiSign, abaikan email ini.
            </p>
          </div>
          
          <p style="font-size: 11px; color: #a1a1aa; text-align: center; margin-top: 24px;">
            © ${new Date().getFullYear()} DigiSign. Email ini dikirim otomatis, jangan membalas.
          </p>
        </div>
      `,
      text: `Halo ${displayName},\n\nVerifikasi email DigiSign Anda:\n${verifyUrl}\n\nLink berlaku 24 jam.\n\nJika Anda tidak mendaftar, abaikan email ini.`,
    });
  }
}
