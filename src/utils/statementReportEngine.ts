import { Account, Transaction } from '../types';
import { formatDate, formatDateTimeHHMM, formatINR } from './formatters';
import { sanitizeReportRupeeSymbols } from './pdfExportHelper';
import { escapeHtml } from './htmlEscape';

export interface CreditCardBillingCycle {
  startDate: string;
  endDate: string;
  dueDate?: string;
  status: 'paid' | 'unpaid' | 'overdue' | string;
  statementBalance: number;
  minimumDue?: number;
  totalNewCharges: number;
  paymentsMade: number;
}

export interface PassbookReportRow {
  transaction: Transaction;
  debit: number | null;
  credit: number | null;
  balanceAfter: number;
  description: string;
}

/**
 * Generates high-quality HTML report for Account Passbook Ledger
 */
export function generatePassbookHtmlReport(
  account: Account,
  rows: PassbookReportRow[],
  dateRangeLabel?: string
): string {
  const generatedAt = new Date().toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const totalCredits = rows.reduce((sum, r) => sum + (r.credit || 0), 0);
  const totalDebits = rows.reduce((sum, r) => sum + (r.debit || 0), 0);
  const netFlow = totalCredits - totalDebits;
  const initialBalance = rows.length > 0 ? (rows[rows.length - 1].balanceAfter - (rows[rows.length - 1].credit || 0) + (rows[rows.length - 1].debit || 0)) : account.balance;
  const closingBalance = rows.length > 0 ? rows[0].balanceAfter : account.balance;

  const tableRowsHtml = rows.map((r, i) => {
    const dtStr = formatDateTimeHHMM(r.transaction.date, r.transaction.time, r.transaction.createdAt);
    const catName = r.transaction.categoryName || 'General';
    const isDebit = r.debit !== null;
    const isCredit = r.credit !== null;
    const amtColor = isDebit ? '#dc2626' : '#16a34a';

    return `
      <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;white-space:nowrap;font-size:10px;color:#64748b;" class="mono">${escapeHtml(dtStr)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;">${escapeHtml(r.description)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#475569;">${escapeHtml(catName)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;color:#dc2626;" class="mono">${isDebit ? formatINR(r.debit!) : '-'}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;color:#16a34a;" class="mono">${isCredit ? formatINR(r.credit!) : '-'}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;color:#0f172a;" class="mono">${formatINR(r.balanceAfter)}</td>
      </tr>
    `;
  }).join('');

  return sanitizeReportRupeeSymbols(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(account.name)} - Account Passbook Statement</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600;700&display=swap');

    @page {
      size: A4 portrait;
      margin: 10mm 12mm 10mm 12mm;
    }

    *, *::before, *::after {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      color-adjust: exact !important;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: #ffffff;
      color: #0f172a;
      line-height: 1.45;
      font-size: 11px;
    }

    .mono {
      font-family: 'JetBrains Mono', Consolas, monospace;
    }

    .dossier {
      width: 100%;
      max-width: 880px;
      margin: 0 auto;
      padding: 16px;
    }

    @media print {
      .no-print { display: none !important; }
      body { background: #ffffff !important; }
      .dossier { max-width: 100% !important; padding: 0 !important; margin: 0 !important; }
      tr, .hero-card, .summary-card { page-break-inside: avoid !important; break-inside: avoid !important; }
    }

    .finsync-print-bar {
      position: sticky;
      top: 0;
      left: 0;
      right: 0;
      z-index: 9999;
      background: #0f172a;
      color: #f8fafc;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid #334155;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 12px;
      margin-bottom: 16px;
    }

    .brand {
      font-size: 20px;
      font-weight: 800;
      color: #059669;
      letter-spacing: -0.5px;
    }

    .title {
      font-size: 16px;
      font-weight: 800;
      color: #0f172a;
      margin-top: 2px;
    }

    .subtitle {
      font-size: 11px;
      color: #64748b;
      margin-top: 2px;
    }

    .meta-box {
      text-align: right;
      font-size: 10px;
      color: #64748b;
    }

    .summary-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 16px;
    }

    .summary-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px;
    }

    .summary-label {
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      color: #64748b;
    }

    .summary-val {
      font-size: 14px;
      font-weight: 800;
      margin-top: 4px;
      color: #0f172a;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 12px;
    }

    th {
      background: #0f172a;
      color: #ffffff;
      padding: 8px 10px;
      text-align: left;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    th.num { text-align: right; }

    .footer {
      margin-top: 24px;
      padding-top: 12px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: #94a3b8;
    }
  </style>
</head>
<body>

  <!-- Sticky In-Document Print & Save Bar -->
  <div class="no-print finsync-print-bar">
    <div style="display:flex;align-items:center;gap:10px;">
      <div style="width:26px;height:26px;border-radius:6px;background:#059669;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:bold;font-size:13px;">₹</div>
      <div>
        <div style="font-weight:700;font-size:12px;color:#f8fafc;">${escapeHtml(account.name)} Passbook Statement</div>
        <div style="font-size:10px;color:#94a3b8;">High Quality A4 Vector Print & PDF Export</div>
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;">
      <button onclick="window.print()" style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:8px;background:#059669;color:#ffffff;font-weight:700;font-size:11px;border:none;cursor:pointer;box-shadow:0 2px 6px rgba(5,150,105,0.4);">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
        <span>Print / Save as PDF</span>
      </button>
    </div>
  </div>

  <div class="dossier">
    <div class="header">
      <div>
        <div class="brand">FinSync</div>
        <div class="title">${escapeHtml(account.name)} - Passbook Ledger Statement</div>
        <div class="subtitle">Official Transaction Audit Trail ${dateRangeLabel ? `(${escapeHtml(dateRangeLabel)})` : ''}</div>
      </div>
      <div class="meta-box">
        <div>Generated: <strong>${escapeHtml(generatedAt)}</strong></div>
        <div>Account Type: <strong>${escapeHtml(account.type.toUpperCase())}</strong></div>
        <div>Total Transactions: <strong>${rows.length}</strong></div>
      </div>
    </div>

    <!-- Summary Metrics -->
    <div class="summary-grid">
      <div class="summary-card">
        <div class="summary-label">Opening Balance</div>
        <div class="summary-val mono">${formatINR(initialBalance)}</div>
      </div>
      <div class="summary-card">
        <div class="summary-label">Total Deposits (Credit)</div>
        <div class="summary-val mono" style="color:#16a34a;">+${formatINR(totalCredits)}</div>
      </div>
      <div class="summary-card">
        <div class="summary-label">Total Withdrawals (Debit)</div>
        <div class="summary-val mono" style="color:#dc2626;">-${formatINR(totalDebits)}</div>
      </div>
      <div class="summary-card">
        <div class="summary-label">Closing Balance</div>
        <div class="summary-val mono">${formatINR(closingBalance)}</div>
      </div>
    </div>

    <!-- Ledger Table -->
    <table>
      <thead>
        <tr>
          <th>Date & Time</th>
          <th>Particulars / Description</th>
          <th>Category</th>
          <th class="num">Debit (-)</th>
          <th class="num">Credit (+)</th>
          <th class="num">Balance</th>
        </tr>
      </thead>
      <tbody>
        ${tableRowsHtml || '<tr><td colspan="6" style="padding:16px;text-align:center;color:#64748b;">No passbook transactions found.</td></tr>'}
      </tbody>
    </table>

    <div class="footer">
      <div>FinSync Audit Engine · Verified Account Passbook Statement</div>
      <div>Page 1 of 1</div>
    </div>
  </div>
</body>
</html>`);
}

/**
 * Generates high-quality HTML report for Credit Card Monthly Billing Statement
 */
export function generateCreditCardStatementHtmlReport(
  account: Account,
  cycle: CreditCardBillingCycle,
  transactions: Transaction[]
): string {
  const generatedAt = new Date().toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const periodLabel = `${formatDate(new Date(cycle.startDate))} - ${formatDate(new Date(cycle.endDate))}`;
  const dueDateLabel = cycle.dueDate ? formatDate(new Date(cycle.dueDate)) : 'N/A';

  const txRowsHtml = transactions.map((t, i) => {
    const isPayment = t.type === 'income' || (t.fromAccountId === account.id && t.toAccountId === account.id);
    const isCharge = t.type === 'expense' && (t.fromAccountId === account.id || (t as any).accountId === account.id);
    const isRefund = t.type === 'income' && (t.toAccountId === account.id || (t as any).accountId === account.id);

    let amountFormatted = formatINR(t.amount);
    let amtColor = '#0f172a';
    if (isPayment || isRefund) {
      amountFormatted = `-${formatINR(t.amount)}`;
      amtColor = '#16a34a';
    } else if (isCharge) {
      amountFormatted = `+${formatINR(t.amount)}`;
      amtColor = '#dc2626';
    }

    return `
      <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;white-space:nowrap;font-size:10px;color:#64748b;" class="mono">${escapeHtml(formatDate(new Date(t.date)))}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;">${escapeHtml((t as any).description || (t as any).payee || t.note || 'Credit Card Charge')}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#475569;">${escapeHtml(t.categoryName || 'General')}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;color:${amtColor};" class="mono">${amountFormatted}</td>
      </tr>
    `;
  }).join('');

  return sanitizeReportRupeeSymbols(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(account.name)} - Credit Card Statement (${escapeHtml(periodLabel)})</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600;700&display=swap');

    @page {
      size: A4 portrait;
      margin: 10mm 12mm 10mm 12mm;
    }

    *, *::before, *::after {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      color-adjust: exact !important;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: #ffffff;
      color: #0f172a;
      line-height: 1.45;
      font-size: 11px;
    }

    .mono {
      font-family: 'JetBrains Mono', Consolas, monospace;
    }

    .dossier {
      width: 100%;
      max-width: 880px;
      margin: 0 auto;
      padding: 16px;
    }

    @media print {
      .no-print { display: none !important; }
      body { background: #ffffff !important; }
      .dossier { max-width: 100% !important; padding: 0 !important; margin: 0 !important; }
      tr, .hero-card, .summary-card { page-break-inside: avoid !important; break-inside: avoid !important; }
    }

    .finsync-print-bar {
      position: sticky;
      top: 0;
      left: 0;
      right: 0;
      z-index: 9999;
      background: #0f172a;
      color: #f8fafc;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid #334155;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #4f46e5;
      padding-bottom: 12px;
      margin-bottom: 16px;
    }

    .brand {
      font-size: 20px;
      font-weight: 800;
      color: #4f46e5;
      letter-spacing: -0.5px;
    }

    .title {
      font-size: 16px;
      font-weight: 800;
      color: #0f172a;
      margin-top: 2px;
    }

    .subtitle {
      font-size: 11px;
      color: #64748b;
      margin-top: 2px;
    }

    .bill-hero {
      background: linear-gradient(135deg, #312e81 0%, #1e1b4b 100%);
      color: #ffffff;
      border-radius: 12px;
      padding: 18px;
      margin-bottom: 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .bill-amount-label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.8px;
      color: #a5b4fc;
      font-weight: 700;
    }

    .bill-amount-val {
      font-size: 28px;
      font-weight: 800;
      letter-spacing: -0.5px;
      margin-top: 4px;
    }

    .due-badge {
      background: rgba(255,255,255,0.12);
      border: 1px solid rgba(255,255,255,0.2);
      border-radius: 8px;
      padding: 10px 14px;
      text-align: right;
    }

    .due-date {
      font-size: 14px;
      font-weight: 800;
      color: #fbbf24;
      margin-top: 2px;
    }

    .summary-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 16px;
    }

    .summary-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px;
    }

    .summary-label {
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      color: #64748b;
    }

    .summary-val {
      font-size: 13px;
      font-weight: 800;
      margin-top: 4px;
      color: #0f172a;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 12px;
    }

    th {
      background: #312e81;
      color: #ffffff;
      padding: 8px 10px;
      text-align: left;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    th.num { text-align: right; }

    .footer {
      margin-top: 24px;
      padding-top: 12px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: #94a3b8;
    }
  </style>
</head>
<body>

  <!-- Sticky In-Document Print & Save Bar -->
  <div class="no-print finsync-print-bar">
    <div style="display:flex;align-items:center;gap:10px;">
      <div style="width:26px;height:26px;border-radius:6px;background:#4f46e5;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:bold;font-size:13px;">💳</div>
      <div>
        <div style="font-weight:700;font-size:12px;color:#f8fafc;">${escapeHtml(account.name)} Credit Card Statement</div>
        <div style="font-size:10px;color:#94a3b8;">High Quality A4 Vector Print & PDF Export</div>
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;">
      <button onclick="window.print()" style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:8px;background:#4f46e5;color:#ffffff;font-weight:700;font-size:11px;border:none;cursor:pointer;box-shadow:0 2px 6px rgba(79,70,229,0.4);">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
        <span>Print / Save as PDF</span>
      </button>
    </div>
  </div>

  <div class="dossier">
    <div class="header">
      <div>
        <div class="brand">FinSync</div>
        <div class="title">${escapeHtml(account.name)} - Monthly Statement</div>
        <div class="subtitle">Billing Period: ${escapeHtml(periodLabel)}</div>
      </div>
      <div style="text-align:right;font-size:10px;color:#64748b;">
        <div>Generated: <strong>${escapeHtml(generatedAt)}</strong></div>
        <div>Status: <strong style="color:${cycle.status === 'paid' ? '#16a34a' : '#dc2626'};">${escapeHtml(cycle.status.toUpperCase())}</strong></div>
      </div>
    </div>

    <!-- Hero Card -->
    <div class="bill-hero">
      <div>
        <div class="bill-amount-label">Statement Balance Due</div>
        <div class="bill-amount-val mono">${formatINR(cycle.statementBalance)}</div>
      </div>
      <div class="due-badge">
        <div style="font-size:9px;color:#a5b4fc;font-weight:700;text-transform:uppercase;">Payment Due Date</div>
        <div class="due-date mono">${escapeHtml(dueDateLabel)}</div>
        <div style="font-size:10px;color:#e0e7ff;margin-top:2px;">Min. Due: <strong>${formatINR(cycle.minimumDue || 0)}</strong></div>
      </div>
    </div>

    <!-- Breakdown Grid -->
    <div class="summary-grid">
      <div class="summary-card">
        <div class="summary-label">Total New Charges</div>
        <div class="summary-val mono" style="color:#dc2626;">+${formatINR(cycle.totalNewCharges)}</div>
      </div>
      <div class="summary-card">
        <div class="summary-label">Payments & Credits</div>
        <div class="summary-val mono" style="color:#16a34a;">-${formatINR(cycle.paymentsMade)}</div>
      </div>
      <div class="summary-card">
        <div class="summary-label">Credit Limit</div>
        <div class="summary-val mono">${formatINR(account.creditLimit || 0)}</div>
      </div>
      <div class="summary-card">
        <div class="summary-label">Billing Status</div>
        <div class="summary-val" style="font-size:11px;color:${cycle.status === 'paid' ? '#16a34a' : '#dc2626'}; font-weight:800;">${escapeHtml(cycle.status.toUpperCase())}</div>
      </div>
    </div>

    <!-- Transactions Table -->
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Transaction Particulars</th>
          <th>Category</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${txRowsHtml || '<tr><td colspan="4" style="padding:16px;text-align:center;color:#64748b;">No transactions recorded for this billing period.</td></tr>'}
      </tbody>
    </table>

    <div class="footer">
      <div>FinSync Audit Engine · Credit Card Statement</div>
      <div>Page 1 of 1</div>
    </div>
  </div>
</body>
</html>`);
}
