// Browser HTML report preview and printing.

export interface PdfExportOptions {
  fileName: string;
  onProgress?: (message: string) => void;
  widthPx?: number;
  marginMm?: number;
  marginTopBottomMm?: number;
  marginLeftRightMm?: number;
  reportTitle?: string;
  scale?: number;
  imageQuality?: number;
  usePng?: boolean;
  sourceIframe?: HTMLIFrameElement | null;
}

/**
 * Strips accidental duplicate Rupee symbols (e.g. "₹₹" or "+₹₹" or "₹ ₹") in reports
 */
export function sanitizeReportRupeeSymbols(html: string): string {
  if (!html) return '';
  return html
    .replace(/([+-])[ \t]*₹(?:[ \t]*|&nbsp;|&#8377;)*₹/g, '$1₹')
    .replace(/₹(?:[ \t]*|&nbsp;)*₹/g, '₹')
    .replace(/₹(?:[ \t]*|&nbsp;)*&#8377;/g, '₹')
    .replace(/&#8377;(?:[ \t]*|&nbsp;)*&#8377;/g, '&#8377;');
}

/**
 * Injects the parent print bridge script strictly for embedded interactive iframe previews.
 */
export function injectIframePrintBridge(html: string): string {
  if (!html) return '';
  const sanitized = sanitizeReportRupeeSymbols(html);
  const marker = '<!-- FINSYNC_PRINT_BRIDGE -->';
  if (sanitized.includes(marker)) {
    return sanitized;
  }

  const printBridgeScript = `${marker}
    <script>
      (function() {
        if (typeof window !== 'undefined') {
          window.print = function() {
            try {
              if (window.parent && window.parent !== window) {
                window.parent.postMessage('FINSYNC_PRINT', '*');
              } else if (window.printHtmlReport) {
                window.printHtmlReport();
              }
            } catch(e) {}
          };
        }
      })();
    </script>`;

  if (sanitized.includes('</body>')) {
    return sanitized.replace('</body>', `${printBridgeScript}</body>`);
  }
  return `${sanitized}${printBridgeScript}`;
}

export async function exportHtmlStringToPdf(
  htmlContent: string,
  options: PdfExportOptions
): Promise<void> {
  const { onProgress, reportTitle, fileName } = options;
  const docTitle = reportTitle || fileName || 'FinSync Financial Report';
  onProgress?.('Opening the browser print dialog…');

  await printHtmlReport(htmlContent, docTitle);
}

/**
 * Opens the browser print dialog.
 * Eliminates background silent file downloads.
 */
export async function printHtmlReport(htmlContent: string, title?: string): Promise<void> {
  const printFrame = document.createElement('iframe');
  printFrame.setAttribute('aria-hidden', 'true');
  printFrame.style.cssText = 'position:fixed;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  document.body.appendChild(printFrame);
  try {
    const view = printFrame.contentWindow;
    const doc = printFrame.contentDocument;
    if (!doc || !view || typeof view.print !== 'function') throw new Error('Browser printing is unavailable.');
    doc.open();
    doc.write(sanitizeReportRupeeSymbols(htmlContent));
    doc.close();
    if (title) doc.title = title;
    await new Promise<void>(resolve => setTimeout(resolve, 500));
    view.focus();
    view.print();
  } catch (error) {
    printFrame.remove();
    throw error;
  }
  setTimeout(() => printFrame.remove(), 5000);
}
