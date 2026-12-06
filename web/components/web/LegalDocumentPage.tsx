import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';
import { DownloadAppModal } from './DownloadAppModal';
import { navigateTo } from '../../utils/webRoutes';

interface LegalSection {
  id: string;
  heading: string;
  paragraphs: string[];
}

function parseDocument(text: string) {
  const [frontMatter, ...blocks] = text.trim().split(/\r?\n[ \t]*\r?\n/);
  const [title, ...dates] = frontMatter.split(/\r?\n/);
  const sections: LegalSection[] = [];
  let current: LegalSection | undefined;

  for (const block of blocks) {
    const heading = /^(\d+)\. [^\r\n]+$/.exec(block);
    if (heading) {
      current = { id: 'section-' + heading[1], heading: block, paragraphs: [] };
      sections.push(current);
    } else if (current) {
      current.paragraphs.push(block);
    }
  }

  return { title, dates, sections };
}

const linkStyle = 'break-words font-medium text-emerald-700 underline hover:text-emerald-800 dark:text-emerald-400';
const linkPattern = /(https:\/\/[^\s<>()]+(?<![.,:;!?])|caricaturedlampoon@gmail\.com)/g;

function renderParagraph(paragraph: string) {
  return paragraph.split(linkPattern).map((part, index) => {
    if (index % 2 === 0) return part;
    const href = part.startsWith('https://') ? part : 'mailto:' + part;
    return <a key={index} href={href} className={linkStyle}>{part}</a>;
  });
}

export function LegalDocumentPage({ route, text }: { route: 'privacy' | 'terms'; text: string }) {
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);
  const { title, dates, sections } = parseDocument(text);

  useEffect(() => {
    const anchor = window.location.hash.slice(1);
    if (!anchor) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(anchor)?.scrollIntoView();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [route]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SiteHeader currentRoute={route} onOpenDownloadModal={() => setIsDownloadOpen(true)} />
      <main className="mx-auto flex-1 w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        <button
          type="button"
          onClick={() => navigateTo('/')}
          className="mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Home
        </button>

        <article className="space-y-7 rounded-3xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-10">
          <header className="space-y-2 border-b border-slate-200 pb-6 dark:border-slate-800">
            <h1 className="text-3xl font-extrabold tracking-tight">{title}</h1>
            {dates.map(date => <p key={date} className="text-sm text-slate-600 dark:text-slate-300">{date}</p>)}
          </header>

          <nav aria-label="Table of contents" className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-slate-950 sm:p-5">
            <h2 className="text-base font-bold">Table of contents</h2>
            <ul className="grid max-h-64 grid-cols-1 gap-x-6 gap-y-2 overflow-y-auto text-sm sm:max-h-none sm:grid-cols-2">
              {sections.map(section => (
                <li key={section.id}><a className={linkStyle} href={'#' + section.id}>{section.heading}</a></li>
              ))}
            </ul>
          </nav>

          {sections.map(section => (
            <section
              key={section.id}
              id={section.id}
              aria-labelledby={section.id + '-title'}
              className="scroll-mt-24 space-y-3"
            >
              <h2 id={section.id + '-title'} className="text-lg font-bold">{section.heading}</h2>
              {section.paragraphs.map((paragraph, index) => (
                <p key={index} className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 sm:text-base">
                  {renderParagraph(paragraph)}
                </p>
              ))}
            </section>
          ))}
        </article>
      </main>
      <SiteFooter onOpenDownloadModal={() => setIsDownloadOpen(true)} />
      <DownloadAppModal isOpen={isDownloadOpen} onClose={() => setIsDownloadOpen(false)} />
    </div>
  );
}
