import { lazy, Suspense, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { SiteHeader } from '../components/web/SiteHeader';
import { SiteFooter } from '../components/web/SiteFooter';
import { DownloadAppModal } from '../components/web/DownloadAppModal';
import { navigateTo } from '../utils/webRoutes';

const supportEmail = 'caricaturedlampoon@gmail.com';
const BrowserAccountDeletionPanel = lazy(() => import('../components/profile/BrowserAccountDeletionPanel'));

export function PublicSupportPage({ route, startDeletion }: { route: 'help' | 'delete_account'; startDeletion?: boolean }) {
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);
  const help = route === 'help';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SiteHeader currentRoute={route} onOpenDownloadModal={() => setIsDownloadOpen(true)} />
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
        <button type="button" onClick={() => navigateTo("/")} className="mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:underline dark:text-emerald-400">
          <ArrowLeft className="w-4 h-4" /> Back to Home
        </button>
        <article className="space-y-7 rounded-3xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-10">
          <h1 className="border-b border-slate-200 pb-6 text-3xl font-extrabold tracking-tight dark:border-slate-800">
            {help ? 'Help and Guide' : 'Delete your FinSync Ji account'}
          </h1>
          <div className="space-y-6 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {help ? <HelpTopics /> : <DeletionInstructions startDeletion={startDeletion} />}
          </div>
        </article>
      </main>
      <SiteFooter onOpenDownloadModal={() => setIsDownloadOpen(true)} />
      <DownloadAppModal isOpen={isDownloadOpen} onClose={() => setIsDownloadOpen(false)} />
    </div>
  );
}

function HelpTopics() {
  return (
    <div className="space-y-8">
      {/* Table of Contents */}
      <nav aria-label="Help topics" className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 space-y-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Guide Index</h2>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs font-medium">
          <li><a href="#getting-started" className="text-emerald-700 dark:text-emerald-400 hover:underline">1. Getting Started</a></li>
          <li><a href="#personal-finance-android" className="text-emerald-700 dark:text-emerald-400 hover:underline">2. Personal Finance (Android-only)</a></li>
          <li><a href="#group-expenses" className="text-emerald-700 dark:text-emerald-400 hover:underline">3. Group Expenses (Android &amp; Web)</a></li>
          <li><a href="#group-lifecycle" className="text-emerald-700 dark:text-emerald-400 hover:underline">4. Group Lifecycle &amp; Deletion</a></li>
          <li><a href="#backup-privacy" className="text-emerald-700 dark:text-emerald-400 hover:underline">5. Backup &amp; Privacy (Android)</a></li>
          <li><a href="#troubleshooting" className="text-emerald-700 dark:text-emerald-400 hover:underline">6. Support &amp; Troubleshooting</a></li>
        </ul>
      </nav>

      {/* 1. Getting Started */}
      <section id="getting-started" className="scroll-mt-20 space-y-3 border-t border-slate-100 dark:border-slate-800 pt-6">
        <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">1. Getting Started</h2>
        <p>Install <a href="https://play.google.com/store/apps/details?id=com.finsync.app" target="_blank" rel="noopener noreferrer" className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline">FinSync Ji from Google Play</a> on your Android device or access the standalone Group Expenses workspace directly in your browser.</p>
        <p>Sign in using your Google Account. First-time registration requires verifying your full display name and 10-digit Indian mobile number to associate group invites securely.</p>
      </section>

      {/* 2. Personal Finance — Android-Only */}
      <section id="personal-finance-android" className="scroll-mt-20 space-y-3 border-t border-slate-100 dark:border-slate-800 pt-6">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">2. Personal Finance</h2>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">Android App Only</span>
        </div>
        <p>Manage liquid bank accounts, cash wallets, credit card bills, and personal income/expense transactions in private, local-first running passbooks. Set monthly spending targets with Category Budgets.</p>
        <p>Track wealth investments including stocks, AMFI mutual funds, Systematic Investment Plans (SIPs), Sovereign Gold Bonds (SGBs), and Provident Fund contributions. Log loans, EMI amortization schedules, Individual Debts, and non-cash debt adjustments with contacts.</p>
      </section>

      {/* 3. Group Expenses — Android & Web */}
      <section id="group-expenses" className="scroll-mt-20 space-y-3 border-t border-slate-100 dark:border-slate-800 pt-6">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">3. Group Expenses</h2>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">Android &amp; Web</span>
        </div>
        <p>Create shared expense groups for trips, flatmates, or event splitting. Invite friends via WhatsApp or system sharing with a stable secret link or 8-character Joining Code.</p>
        <p>Record bills using equal, exact rupee, percentage, shares, or signed adjustment split modes with support for multiple payers per bill. Settle balances cleanly with canonical settlements or third-party recorder attribution. Changes sync in real time when online and queue safely in the local outbox when offline.</p>
      </section>

      {/* 4. Group Lifecycle */}
      <section id="group-lifecycle" className="scroll-mt-20 space-y-3 border-t border-slate-100 dark:border-slate-800 pt-6">
        <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">4. Group Lifecycle</h2>
        <p>A member can leave a shared group once their net balance is exactly ₹0.00. Active members can remove eligible zero-balance members or send fresh invitations to rejoin.</p>
        <p>The last active member can permanently close a group after completing final synchronization. On Android, closing or deleting a group offers two local deletion modes: <strong>Keep Ledger</strong> (archives source-linked history under common contacts) and <strong>Complete Deletion</strong> (purges local records per policy). In browser mode, group closure discards group records without creating private personal ledger entries.</p>
      </section>

      {/* 5. Backup & Privacy — Android */}
      <section id="backup-privacy" className="scroll-mt-20 space-y-3 border-t border-slate-100 dark:border-slate-800 pt-6">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">5. Backup &amp; Privacy</h2>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">Android App Only</span>
        </div>
        <p>On Android, your personal financial ledgers remain local-first on your device. Create client-side AES-256 encrypted backups (`.finsync.bak`) for manual storage or optional automated backup to your private Google Drive.</p>
      </section>

      {/* 6. Support & Troubleshooting */}
      <section id="troubleshooting" className="scroll-mt-20 space-y-3 border-t border-slate-100 dark:border-slate-800 pt-6">
        <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">6. Support &amp; Troubleshooting</h2>
        <p>If an invitation link or joining code does not open automatically, copy the 8-character code and paste it manually in <a href="/split" className="font-semibold text-emerald-700 dark:text-emerald-400 underline">Join Group</a> after signing in with Google.</p>
        <p>For support, feedback, or account deletion inquiries, reach our team directly at <a href={`mailto:${supportEmail}`} className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline">{supportEmail}</a> or download the app on <a href="https://play.google.com/store/apps/details?id=com.finsync.app" target="_blank" rel="noopener noreferrer" className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline">Google Play</a>.</p>
      </section>
    </div>
  );
}

function DeletionInstructions({ startDeletion }: { startDeletion?: boolean }) {
  const requestLink = 'mailto:' + supportEmail + '?subject=FinSync%20Ji%20account%20deletion%20request';
  return (
    <>
      <section className="space-y-2">
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">Delete account directly</h2>
        <p>Review the financial requirements and what is retained below. To delete your account, verify the same Google account you originally registered with FinSync Ji. On Android, you can go to Settings → Legal and Support → Delete My Account.</p>
        {startDeletion ? (
          <Suspense fallback={<p role="status">Loading account deletion…</p>}>
            <BrowserAccountDeletionPanel />
          </Suspense>
        ) : (
          <button type="button" onClick={() => navigateTo('/delete-account?start=1')}
            className="rounded-xl bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-600">Delete My Account</button>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">Request deletion assistance</h2>
        <p>For help, email FinSync Ji support from the email address associated with your account. Support may ask you to verify ownership. Sending an email starts a support request and does not delete the account automatically.</p>
        <a href={requestLink} className="inline-flex rounded-xl bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-500">Email an account deletion request</a>
        <p className="break-all">{supportEmail}</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">Financial prerequisites</h2>
        <p>In a shared group with other active members, your balance must be exactly ₹0.00 before you can leave. As the last active member, you can close the group and discard remaining obligations, including allocations to members who have yet to join. Finish synchronization and resolve any conflicts or rejected changes before deletion.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">Data deleted and retained</h2>
        <p>Completed deletion removes your FinSync sign-in, profile, and covered account-specific cloud records. Browser deletion also clears eligible FinSync account data in this browser. Other participants retain their shared history, and group closure records may remain.</p>
        <p>Browser deletion cannot erase Android-local personal records, local-only groups on another device, independent Google Drive backups, previously exported reports, downloaded files, or external bank and payment records. Your Google Account and Google Drive permissions remain separate.</p>
      </section>
    </>
  );
}
