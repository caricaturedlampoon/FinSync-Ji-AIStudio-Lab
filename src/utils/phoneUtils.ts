/**
 * Indian Mobile & Share URL Utilities (FinSync Ji)
 *
 * Canonical storage rules:
 * - Registered Indian mobile numbers are stored strictly as 10-digit strings (^[6-9]\d{9}$).
 * - Country code '91' is prepended internally ONLY when constructing WhatsApp share URLs.
 */

export const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;

/**
 * Strip all non-numeric characters from a phone string.
 */
export function sanitizePhoneDigits(phone?: string | null): string {
  if (!phone || typeof phone !== 'string') return '';
  return phone.replace(/[^0-9]/g, '');
}

/**
 * Validate a strict 10-digit Indian mobile number string (no country code prefix).
 */
export function isValidIndianMobile(phone?: string | null): boolean {
  if (!phone || typeof phone !== 'string') return false;
  return INDIAN_MOBILE_REGEX.test(phone.trim());
}

/**
 * Normalize imported/typed phone strings (e.g. from device contacts picker with +91 / 0 prefix)
 * into a strict 10-digit Indian mobile string, or '' if it cannot be normalized cleanly.
 */
export function normalizeIndianMobile(phone?: string | null): string {
  const digits = sanitizePhoneDigits(phone);
  if (!digits) return '';
  if (digits.length === 10 && INDIAN_MOBILE_REGEX.test(digits)) {
    return digits;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    const trimmed = digits.slice(1);
    if (INDIAN_MOBILE_REGEX.test(trimmed)) return trimmed;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    const trimmed = digits.slice(2);
    if (INDIAN_MOBILE_REGEX.test(trimmed)) return trimmed;
  }
  return '';
}

/**
 * Convert stored phone number into WhatsApp recipient digits,
 * prepending '91' internally for 10-digit Indian mobile numbers.
 */
export function toIndianWhatsAppDigits(phone?: string | null): string {
  const normalized10 = normalizeIndianMobile(phone);
  if (normalized10) {
    return `91${normalized10}`;
  }
  const digits = sanitizePhoneDigits(phone);
  if (!digits) return '';
  if (digits.length === 10) {
    return `91${digits}`;
  }
  return digits;
}

/**
 * Build WhatsApp share URL using internal '91' prefixing for 10-digit Indian numbers.
 */
export function buildWhatsAppShareUrl(
  message: string,
  phone?: string | null,
  mode: 'web' | 'deep' = 'web',
): string {
  const digits = toIndianWhatsAppDigits(phone);
  const encodedText = encodeURIComponent(message);
  if (mode === 'deep') {
    return digits
      ? `whatsapp://send?phone=${digits}&text=${encodedText}`
      : `whatsapp://send?text=${encodedText}`;
  }
  return digits
    ? `https://api.whatsapp.com/send?phone=${digits}&text=${encodedText}`
    : `https://api.whatsapp.com/send?text=${encodedText}`;
}

/**
 * Build SMS intent URI for sharing reminders.
 */
export function buildSmsShareUrl(message: string, phone?: string | null): string {
  const normalized10 = normalizeIndianMobile(phone);
  const digits = normalized10 || sanitizePhoneDigits(phone);
  const encodedText = encodeURIComponent(message);
  return digits ? `smsto:${digits}?body=${encodedText}` : `sms:?body=${encodedText}`;
}

/**
 * Launch WhatsApp share reliably across native Android and Web/PWA:
 * - On native Android, delegates to FileOpener.openExternalUrl (`whatsapp://` with `https://` fallback)
 *   and falls back to the Android system Share sheet only if neither app nor browser can handle it.
 * - On Web/PWA, triggers a clean `_blank` noopener anchor click without mutating the current location.
 */
export async function openWhatsAppShare(
  message: string,
  phone?: string | null,
): Promise<{ launched: boolean; method: 'native' | 'share_sheet' | 'web' | 'none' }> {
  const deepLink = buildWhatsAppShareUrl(message, phone, 'deep');
  const webUrl = buildWhatsAppShareUrl(message, phone, 'web');

  try {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) {
      try {
        const { NativeFileOpener } = await import('../services/fileService');
        const res = await NativeFileOpener.openExternalUrl({
          url: deepLink,
          fallbackUrl: webUrl,
        });
        if (res?.opened) {
          return { launched: true, method: 'native' };
        }
      } catch {
        // Fall through to system Share sheet fallback
      }

      try {
        const { Share } = await import('@capacitor/share');
        await Share.share({
          text: message,
          dialogTitle: 'Share via WhatsApp or Messages',
        });
        return { launched: true, method: 'share_sheet' };
      } catch {
        return { launched: false, method: 'none' };
      }
    }
  } catch {
    // Web environment fallback below
  }

  if (typeof document !== 'undefined') {
    const anchor = document.createElement('a');
    anchor.href = webUrl;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    setTimeout(() => {
      if (document.body.contains(anchor)) {
        document.body.removeChild(anchor);
      }
    }, 500);
    return { launched: true, method: 'web' };
  }

  return { launched: false, method: 'none' };
}
