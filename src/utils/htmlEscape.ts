/**
 * Escapes untrusted text before interpolating into generated HTML documents.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Sanitizes URLs for safe inclusion in HTML attributes, blocking javascript: and data: URIs
 * (except safe inline SVG/PNG images if explicitly needed, though default restricts to http/https).
 */
export function sanitizeUrl(url: unknown): string {
  if (typeof url !== 'string') return '#';
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return '#';
}
