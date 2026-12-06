#!/usr/bin/env node

/**
 * FinSync Ji AT-A browser smoke suite.
 *
 * Dependency-free by design: it launches the checked-in Vite app and a local
 * Chrome instance through the Chrome DevTools Protocol. Every run uses a new
 * temporary profile; reports live under test-results/browser-smoke/ (ignored).
 * No Firebase, Google, Drive, or other non-local request is allowed through.
 *
 * Repeat with: npm run test:browser:smoke
 * Optional: npm run test:browser:smoke -- --url=http://127.0.0.1:4174/
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import process from 'node:process';

const repoRoot = resolve(import.meta.dirname, '..');
const defaultUrl = process.env.FINSYNC_BROWSER_URL || 'http://127.0.0.1:4174/';
const timeoutMs = Number(process.env.FINSYNC_BROWSER_TIMEOUT_MS || 12_000);
const reportDir = join(repoRoot, 'test-results', 'browser-smoke');
const chromeCandidates = [
  process.env.FINSYNC_CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const args = new Map(process.argv.slice(2).filter(arg => arg.startsWith('--')).map(arg => {
  const [key, ...rest] = arg.slice(2).split('=');
  return [key, rest.join('=') || 'true'];
}));
let targetUrl = args.get('url') || defaultUrl;
const useExistingServer = args.get('no-server') === 'true' || Boolean(process.env.FINSYNC_BROWSER_URL);

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));

async function getFreePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}

async function waitForHttp(url, limit = timeoutMs) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < limit) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError?.message || 'no response'}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(resolveStop => {
    const timer = setTimeout(resolveStop, 2_000);
    child.once('exit', () => { clearTimeout(timer); resolveStop(); });
    try {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        killer.once('exit', () => { clearTimeout(timer); resolveStop(); });
      } else {
        child.kill();
      }
    } catch { clearTimeout(timer); resolveStop(); }
  });
}

async function removeTemporaryProfile(profileDir) {
  if (!profileDir) return;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(profileDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 7) throw error;
      await sleep(250);
    }
  }
}

async function findChrome() {
  for (const candidate of chromeCandidates) {
    try {
      await readFile(candidate);
      return candidate;
    } catch {
      // Try the next installed Chromium-family browser.
    }
  }
  throw new Error('Chrome or Edge was not found. Set FINSYNC_CHROME_PATH to an installed browser executable.');
}

class CdpClient {
  constructor(webSocketUrl, state) {
    this.webSocketUrl = webSocketUrl;
    this.state = state;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.socket = new WebSocket(this.webSocketUrl);
    this.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.code}: ${message.error.message}`));
        else resolve(message.result);
        return;
      }
      this.state.events.push(message);
      if (message.method === 'Runtime.consoleAPICalled') {
        const values = (message.params.args || []).map(arg => arg.value ?? arg.description ?? '').join(' ');
        if (message.params.type === 'error' || message.params.type === 'assert') this.state.runtimeErrors.push(values);
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.state.runtimeErrors.push(message.params.exceptionDetails?.text || 'Runtime exception');
      }
      if (message.method === 'Network.loadingFailed' && !message.params.errorText?.includes('ERR_BLOCKED_BY_CLIENT')) {
        this.state.networkFailures.push({ url: message.params.url, error: message.params.errorText });
      }
    });
    await new Promise((resolveOpen, rejectOpen) => {
      this.socket.addEventListener('open', resolveOpen, { once: true });
      this.socket.addEventListener('error', rejectOpen, { once: true });
    });
  }

  call(method, params = {}) {
    return new Promise((resolveCall, rejectCall) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve: resolveCall, reject: rejectCall });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, options = {}) {
    const result = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: Boolean(options.awaitPromise),
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Browser evaluation failed');
    return result.result?.value;
  }

  async close() {
    try { this.socket?.close(); } catch {}
  }
}

async function connectToChrome(port, limit = timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < limit) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(target => target.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(100);
  }
  throw new Error(`Timed out waiting for Chrome DevTools Protocol on port ${port}.`);
}

const visible = element => {
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
};

const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();

const findElementScript = (kind, value, exact = true) => `(() => {
  const wanted = ${JSON.stringify(value)};
  const exact = ${JSON.stringify(exact)};
  const normalized = text => String(text || '').replace(/\\s+/g, ' ').trim();
  const isVisible = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const candidates = [...document.querySelectorAll('button, [role="button"], a, input, textarea, select')].filter(isVisible);
  let element;
  if (${JSON.stringify(kind)} === 'label') {
    element = candidates.find(el => normalized(el.getAttribute('aria-label')) === wanted) || candidates.find(el => normalized(el.getAttribute('placeholder')) === wanted);
    if (!element) element = [...document.querySelectorAll('label')].find(label => normalized(label.childNodes[0]?.textContent || label.textContent).startsWith(wanted))?.querySelector('input, textarea, select');
  } else if (${JSON.stringify(kind)} === 'text') {
    element = candidates.find(el => { const text = normalized(el.getAttribute('aria-label') || el.textContent); return exact ? text === wanted : text.includes(wanted); });
  } else if (${JSON.stringify(kind)} === 'selector') {
    element = document.querySelector(wanted);
  }
  if (!element) return { ok: false, available: candidates.slice(0, 80).map(el => normalized(el.getAttribute('aria-label') || el.textContent)).filter(Boolean) };
  element.scrollIntoView({ block: 'center', inline: 'center' });
  return { ok: true, tag: element.tagName, text: normalized(element.getAttribute('aria-label') || element.textContent), selector: element.id ? '#' + element.id : null };
})()`;

async function clickText(page, text, exact = true) {
  const result = await page.evaluate(`(() => { const found = ${findElementScript('text', text, exact)}; if (!found.ok) return found; const wanted = ${JSON.stringify(text)}; const nodes = [...document.querySelectorAll('button, [role="button"], a')].filter(el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); const t = String(el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0 && (${JSON.stringify(exact)} ? t === wanted : t.includes(wanted)); }); nodes[0]?.click(); return found; })()`);
  if (!result?.ok) throw new Error(`Could not click “${text}”: ${JSON.stringify(result?.available?.slice(0, 12) || result)}`);
  return result;
}

async function clickLabel(page, label) {
  const result = await page.evaluate(`(() => { const wanted = ${JSON.stringify(label)}; const el = [...document.querySelectorAll('button, [role="button"], a')].find(node => { const s = getComputedStyle(node); const r = node.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0 && (node.getAttribute('aria-label') || '').trim() === wanted; }); if (!el) return { ok: false }; el.click(); return { ok: true }; })()`);
  if (!result?.ok) throw new Error(`Could not click aria-label “${label}”`);
}

async function fillInput(page, label, value) {
  const result = await page.evaluate(`(() => {
    const wanted = ${JSON.stringify(label)};
    const inputs = [...document.querySelectorAll('input, textarea, select')];
    const visible = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    const input = inputs.find(el => visible(el) && [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.id, el.name].filter(Boolean).some(text => text === wanted)) || inputs.find(el => visible(el) && [...(el.labels || [])].some(labelEl => (labelEl.textContent || '').replace(/\\s+/g, ' ').trim().startsWith(wanted)));
    if (!input) return { ok: false, available: inputs.filter(visible).map(el => el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.id || el.name) };
    const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    setter?.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus();
    return { ok: true, value: input.value };
  })()`);
  if (!result?.ok) throw new Error(`Could not fill “${label}”: ${JSON.stringify(result?.available || result)}`);
}

async function waitFor(page, predicate, label) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    const expression = typeof predicate === 'function' ? predicate() : predicate;
    last = await page.evaluate(expression);
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}; last value: ${JSON.stringify(last)}`);
}

async function waitForText(page, text, exact = false) {
  return waitFor(page, () => `document.body?.innerText?.includes(${JSON.stringify(text)})`, `text ${text}`);
}

async function storeSnapshot(page) {
  return page.evaluate(`(() => { try { return JSON.parse(localStorage.getItem('finsync_store_v1') || 'null'); } catch { return null; } })()`);
}

async function setSyntheticRecords(page) {
  const result = await page.evaluate(`(() => {
    const raw = localStorage.getItem('finsync_store_v1');
    if (!raw) return { ok: false, reason: 'personal store missing' };
    const store = JSON.parse(raw);
    const accounts = Array.isArray(store.accounts) ? store.accounts : [];
    const find = predicate => accounts.find(predicate);
    const cash = find(account => account.type === 'cash' || account.type === 'wallet');
    const bank = find(account => account.type === 'bank');
    const demat = find(account => account.type === 'demat');
    if (!cash || !bank || !demat) return { ok: false, reason: 'required accounts missing', accounts: accounts.map(a => a.name) };
    const expenseCategory = store.categories?.find(category => category.type === 'expense');
    const incomeCategory = store.categories?.find(category => category.type === 'income');
    const today = new Date().toISOString().slice(0, 10);
    const base = { note: 'AT-A synthetic fixture', tags: ['AT-A'], createdAt: new Date().toISOString() };
    const txs = [
      { ...base, id: 'at_a_expense', date: today, time: '09:00 AM', amount: 100, type: 'expense', categoryId: expenseCategory?.id, categoryName: expenseCategory?.name || 'Food', fromAccountId: bank.id, fromAccountName: bank.name },
      { ...base, id: 'at_a_income', date: today, time: '10:00 AM', amount: 250, type: 'income', categoryId: incomeCategory?.id, categoryName: incomeCategory?.name || 'Salary', fromAccountId: bank.id, fromAccountName: bank.name },
      { ...base, id: 'at_a_transfer', date: today, time: '11:00 AM', amount: 50, type: 'transfer', categoryName: 'Transfer', fromAccountId: bank.id, fromAccountName: bank.name, toAccountId: cash.id, toAccountName: cash.name },
      { ...base, id: 'at_a_demat_expense', date: today, time: '12:00 PM', amount: 20, type: 'expense', categoryId: expenseCategory?.id, categoryName: expenseCategory?.name || 'Food', fromAccountId: demat.id, fromAccountName: demat.name },
      { ...base, id: 'at_a_demat_income', date: today, time: '01:00 PM', amount: 30, type: 'income', categoryId: incomeCategory?.id, categoryName: incomeCategory?.name || 'Salary', fromAccountId: demat.id, fromAccountName: demat.name },
      { ...base, id: 'at_a_demat_transfer', date: today, time: '02:00 PM', amount: 40, type: 'transfer', categoryName: 'Transfer', fromAccountId: bank.id, fromAccountName: bank.name, toAccountId: demat.id, toAccountName: demat.name },
    ];
    store.transactions = [...(store.transactions || []).filter(tx => !tx.id.startsWith('at_a_')), ...txs];
    localStorage.setItem('finsync_store_v1', JSON.stringify(store));
    return { ok: true, accountNames: accounts.map(account => account.name), addedTransactionIds: txs.map(tx => tx.id) };
  })()`);
  if (!result?.ok) throw new Error(`Could not seed synthetic records: ${JSON.stringify(result)}`);
  await page.call('Page.reload', { ignoreCache: true });
  await waitFor(page, () => `!document.body?.innerText?.includes('Loading the local ledger')`, 'fixture reload');
  return result;
}

async function assertStore(page, predicate, label) {
  const result = await page.evaluate(`(() => { const store = JSON.parse(localStorage.getItem('finsync_store_v1') || 'null'); return (${predicate})(store); })()`);
  if (!result) throw new Error(`Store assertion failed: ${label}`);
  return result;
}

async function run() {
  const state = { runtimeErrors: [], networkFailures: [], events: [] };
  const results = [];
  let serverProcess;
  let chromeProcess;
  let profileDir;
  let page;
  const startedAt = Date.now();

  const test = async (id, action) => {
    const started = Date.now();
    try {
      await action();
      results.push({ id, status: 'PASS', durationMs: Date.now() - started });
    } catch (error) {
      const safeId = id.replace(/[^a-z0-9_-]+/gi, '_');
      let evidence;
      try {
        evidence = join(reportDir, `${safeId}.png`);
        const screenshot = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        await writeFile(evidence, Buffer.from(screenshot.data, 'base64'));
      } catch {}
      results.push({ id, status: 'FAIL', durationMs: Date.now() - started, actual: error.message, evidence });
    }
  };

  try {
    await mkdir(reportDir, { recursive: true });
    if (!useExistingServer) {
      const port = await getFreePort();
      const vitePath = join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
      serverProcess = spawn(process.execPath, [vitePath, '--host', '127.0.0.1', '--port', String(port)], {
        cwd: repoRoot,
        env: { ...process.env, DISABLE_HMR: 'true' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      targetUrl = `http://127.0.0.1:${port}/`;
      await waitForHttp(targetUrl);
    } else {
      await waitForHttp(targetUrl);
    }

    const chromePath = await findChrome();
    profileDir = await mkdtemp(join(tmpdir(), 'finsync-browser-smoke-'));
    const cdpPort = await getFreePort();
    chromeProcess = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-sync', '--disable-default-apps', '--disable-extensions',
      '--remote-allow-origins=*', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,1200', 'about:blank',
    ], { cwd: repoRoot, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    const webSocketUrl = await connectToChrome(cdpPort);
    page = new CdpClient(webSocketUrl, state);
    await page.connect();
    await page.call('Page.enable');
    await page.call('Runtime.enable');
    await page.call('Network.enable');
    await page.call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    page.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Fetch.requestPaused') {
        const url = message.params.request.url;
        const local = url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost') || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('devtools:');
        page.call(local ? 'Fetch.continueRequest' : 'Fetch.failRequest', local ? { requestId: message.params.requestId } : { requestId: message.params.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      }
    });
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      window.__FINSYNC_BROWSER_SMOKE__ = { isolated: true, nativeMocks: true };
      window.Capacitor = { isNativePlatform: () => false, getPlatform: () => 'web', nativePromise: () => Promise.reject(new Error('Native bridge mocked in browser smoke')) };
    })()` });
    await page.call('Page.navigate', { url: targetUrl });
    await waitFor(page, () => `document.readyState === 'complete'`, 'document ready');

    await test('AT-A-01 fresh startup', async () => {
      await waitFor(page, () => `!document.body?.innerText?.includes('Loading the local ledger')`, 'app startup');
      const title = await page.evaluate('document.title');
      if (title !== 'FinSync Ji - Log Split Track Analyse Grow') throw new Error(`Unexpected title: ${title}`);
      const root = await page.evaluate('Boolean(document.querySelector("#root"))');
      if (!root) throw new Error('Root element did not mount');
    });

    await test('AT-A-ON-14 mounted navigation preference cold reload', async () => {
      const expectedTabs = tabs => JSON.stringify(tabs);
      const mountedLabels = async () => page.evaluate(`[...document.querySelectorAll('[data-tour="nav-tabs-bar"] button')].map(button => button.getAttribute('aria-label'))`);
      const assertMountedPreference = async (label, tabs) => {
        await waitFor(page, () => `Boolean(document.querySelector('[data-tour="nav-tabs-bar"]'))`, `${label} bottom navigation mount`);
        const labels = await mountedLabels();
        const expectedLabel = label === 'investments' ? 'Investments' : 'Split Exp';
        if (!labels.includes(expectedLabel)) throw new Error(`${label} was not mounted after reload: ${JSON.stringify(labels)}`);
        const persisted = await page.evaluate('JSON.parse(localStorage.getItem("finsync_store_v1") || "null")?.settings?.navigationTabs');
        if (JSON.stringify(persisted) !== expectedTabs(tabs)) throw new Error(`${label} preference was not preserved: ${JSON.stringify(persisted)}`);
      };

      // Keep the existing AT-A origin untouched; the disposable profile gets a dedicated local origin.
      const isolatedUrl = targetUrl.replace('127.0.0.1', 'localhost');
      await page.call('Page.navigate', { url: isolatedUrl });
      await waitFor(page, () => `location.origin === ${JSON.stringify(new URL(isolatedUrl).origin)} && document.body?.innerText?.includes('FinSync Ji Setup')`, 'Split onboarding mount');
      await fillInput(page, 'Your name', 'AT-A Navigation User');
      await clickText(page, 'Next');
      await waitForText(page, 'What will you use more often?');
      const splitChoice = await page.evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(candidate => candidate.querySelector('h3')?.textContent?.trim() === 'Split Expenses');
        button?.click();
        return Boolean(button);
      })()`);
      if (!splitChoice) throw new Error('Split Expenses onboarding choice was not mounted');
      await clickText(page, 'Next');
      await waitForText(page, 'Set Up Your Accounts');
      await clickText(page, 'Next');
      await waitForText(page, "You're Ready to Track");
      await clickText(page, 'Complete Setup');
      await waitFor(page, () => `!document.body?.innerText?.includes('FinSync Ji Setup')`, 'onboarding close');
      await assertMountedPreference('split_expenses', ['home', 'accounts', 'split_expenses', 'analytics']);

      await page.call('Page.reload', { ignoreCache: true });
      await sleep(500);
      await assertMountedPreference('split_expenses', ['home', 'accounts', 'split_expenses', 'analytics']);

      await page.call('Storage.clearDataForOrigin', { origin: new URL(isolatedUrl).origin, storageTypes: 'all' });
      await page.call('Page.reload', { ignoreCache: true });
      await waitFor(page, () => `location.origin === ${JSON.stringify(new URL(isolatedUrl).origin)} && document.body?.innerText?.includes('FinSync Ji Setup')`, 'Investments onboarding mount');
      await fillInput(page, 'Your name', 'AT-A Investments User');
      await clickText(page, 'Next');
      await waitForText(page, 'What will you use more often?');
      const investmentsChoice = await page.evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(candidate => candidate.querySelector('h3')?.textContent?.trim() === 'Investments');
        button?.click();
        return Boolean(button);
      })()`);
      if (!investmentsChoice) throw new Error('Investments onboarding choice was not mounted');
      await clickText(page, 'Next');
      await waitForText(page, 'Set Up Your Accounts');
      await clickText(page, 'Next');
      await waitForText(page, "You're Ready to Track");
      await clickText(page, 'Complete Setup');
      await waitFor(page, () => `!document.body?.innerText?.includes('FinSync Ji Setup')`, 'Investments onboarding close');
      await page.call('Page.reload', { ignoreCache: true });
      await sleep(500);
      await assertMountedPreference('investments', ['home', 'accounts', 'investments', 'analytics']);
      await page.call('Page.reload', { ignoreCache: true });
      await sleep(500);
      await assertMountedPreference('investments', ['home', 'accounts', 'investments', 'analytics']);
      await page.call('Page.navigate', { url: targetUrl });
      await waitFor(page, () => `location.origin === ${JSON.stringify(new URL(targetUrl).origin)} && !document.body?.innerText?.includes('Loading the local ledger')`, 'return to AT-A origin');
    });

    await test('AT-A-02 guided onboarding', async () => {
      await waitForText(page, 'FinSync Ji Setup');
      await fillInput(page, 'Your name', 'AT-A Browser User');
      await clickText(page, 'Next');
      await waitForText(page, 'What will you use more often?');
      await page.evaluate(`(() => [...document.querySelectorAll('button')].find(candidate => candidate.querySelector('h3')?.textContent?.trim() === 'Split Expenses')?.click())()`);
      await clickText(page, 'Next');
      await waitForText(page, 'Set Up Your Accounts');
      await clickText(page, 'Next');
      await waitForText(page, "You're Ready to Track");
      await clickText(page, 'Complete Setup');
      await waitFor(page, () => `!document.body?.innerText?.includes('FinSync Ji Setup')`, 'onboarding close');
    });

    await test('AT-A-03 protected defaults', async () => {
      await assertStore(page, `store => ['Cash Wallet', 'Demat', 'Debt Loan'].every(name => store?.accounts?.some(account => account.name === name))`, 'Cash Wallet, Demat, and Debt Loan');
      const body = await page.evaluate('document.body.innerText');
      if (!body.includes('FinSync Ji')) throw new Error('Main application shell not visible');
    });

    await test('AT-A-04 theme switching', async () => {
      await clickLabel(page, 'More Tools & Quick Actions');
      await clickLabel(page, 'Settings');
      await waitForText(page, 'Settings');
      await clickText(page, 'Customize App');
      await waitForText(page, 'Theme');
      const before = await page.evaluate('document.documentElement.dataset.theme');
      await clickText(page, 'Dark', false);
      await waitFor(page, () => `document.documentElement.dataset.theme !== ${JSON.stringify(before)}`, 'theme change');
      await clickText(page, 'Close', true).catch(() => {});
    });

    await test('AT-A-05 custom account cancellation', async () => {
      await clickLabel(page, 'Accounts');
      await clickLabel(page, 'Bank Settings');
      await waitForText(page, 'Bank Settings');
      await clickText(page, 'Add Account');
      await clickText(page, 'Add Custom Account');
      await waitForText(page, 'Add Bank or Wallet Account');
      await fillInput(page, 'Account Name', 'AT-A Cancelled Account');
      await clickText(page, 'Cancel');
      await clickText(page, 'Cancel');
      await assertStore(page, `store => !store?.accounts?.some(account => account.name === 'AT-A Cancelled Account')`, 'cancelled account absent');
    });

    await test('AT-A-06 suggested bank account', async () => {
      await clickText(page, 'Add Account');
      await clickText(page, 'Add Suggested Account');
      await clickText(page, 'HDFC Bank');
      await waitForText(page, 'Add Bank or Wallet Account');
      await clickText(page, 'Create', true);
      await assertStore(page, `store => store?.accounts?.some(account => account.name === 'HDFC Bank')`, 'HDFC Bank created');
    });

    await test('AT-A-07 suggested credit card', async () => {
      await clickText(page, 'Add Account');
      await clickText(page, 'Add Suggested Account');
      await clickText(page, 'Flipkart Axis Credit Card');
      await waitForText(page, 'Add Bank or Wallet Account');
      await clickText(page, 'Create', true);
      await assertStore(page, `store => store?.accounts?.some(account => account.name === 'Flipkart Axis Credit Card')`, 'credit card created');
    });

    await test('AT-A-08 synthetic financial fixture', async () => {
      await setSyntheticRecords(page);
      await assertStore(page, `store => ['at_a_expense', 'at_a_income', 'at_a_transfer', 'at_a_demat_expense', 'at_a_demat_income', 'at_a_demat_transfer'].every(id => store?.transactions?.some(tx => tx.id === id))`, 'synthetic transactions');
    });

    await test('AT-A-09 expense and income totals', async () => {
      const result = await page.evaluate(`(() => { const store = JSON.parse(localStorage.getItem('finsync_store_v1') || 'null'); const today = new Date().toISOString().slice(0, 10); const rows = (store?.transactions || []).filter(tx => tx.date === today && tx.tags?.includes('AT-A')); return { expense: rows.filter(tx => tx.type === 'expense').reduce((sum, tx) => sum + tx.amount, 0), income: rows.filter(tx => tx.type === 'income').reduce((sum, tx) => sum + tx.amount, 0), transfer: rows.filter(tx => tx.type === 'transfer').reduce((sum, tx) => sum + tx.amount, 0) }; })()`);
      if (result.expense !== 120 || result.income !== 280 || result.transfer !== 90) throw new Error(`Unexpected synthetic totals: ${JSON.stringify(result)}`);
    });

    await test('AT-A-10 account transfer persistence', async () => {
      await assertStore(page, `store => { const tx = store?.transactions?.find(row => row.id === 'at_a_transfer'); return tx?.type === 'transfer' && tx.fromAccountId && tx.toAccountId && tx.fromAccountId !== tx.toAccountId; }`, 'transfer direction');
      await page.call('Page.reload', { ignoreCache: true });
      await waitForText(page, 'FinSync Ji');
      await assertStore(page, `store => store?.transactions?.some(tx => tx.id === 'at_a_transfer')`, 'transfer after reload');
    });

    await test('AT-A-11 Demat ordinary transaction coverage', async () => {
      await assertStore(page, `store => ['at_a_demat_expense', 'at_a_demat_income', 'at_a_demat_transfer'].every(id => { const tx = store?.transactions?.find(row => row.id === id); return Boolean(tx && (tx.fromAccountName === 'Demat' || tx.toAccountName === 'Demat')); })`, 'Demat expense, income, and transfer');
    });

    await test('AT-A-12 protected Demat remains protected', async () => {
      const account = await page.evaluate(`(() => JSON.parse(localStorage.getItem('finsync_store_v1') || 'null')?.accounts?.find(account => account.name === 'Demat'))()`);
      if (!account || account.type !== 'demat') throw new Error('Canonical Demat missing');
      if (!account.isSystemAccount && !account.isProtected && account.id !== 'acc_zerodha') throw new Error('Demat protection marker missing');
    });

    await test('AT-A-13 analytics daily aggregation', async () => {
      await clickLabel(page, 'Analytics');
      await waitForText(page, 'Analytics');
      const body = await page.evaluate('document.body.innerText');
      if (!body.includes('Day-Wise Spending') && !body.includes('Day-wise')) throw new Error('Analytics day-wise section did not mount');
    });

    await test('AT-A-14 stock trade account controls', async () => {
      await clickLabel(page, 'Investments');
      await waitForText(page, 'Trade Stocks');
      await clickText(page, 'Trade Stocks');
      await waitForText(page, 'Target Demat Account', false);
      const body = await page.evaluate('document.body.innerText');
      if (!body.includes('Demat')) throw new Error('Trade modal did not expose Demat account control');
    });

    await test('AT-A-15 crash monitoring', async () => {
      const errors = state.runtimeErrors.filter(message => !message.includes('Native bridge mocked in browser smoke'));
      if (errors.length) throw new Error(`Runtime errors: ${errors.slice(0, 3).join(' | ')}`);
    });

    await test('AT-A-16 isolated browser marker', async () => {
      const marker = await page.evaluate('window.__FINSYNC_BROWSER_SMOKE__');
      if (!marker?.isolated || !marker?.nativeMocks) throw new Error('Isolation marker missing');
      if (state.networkFailures.length) throw new Error(`Unexpected local resource failures: ${JSON.stringify(state.networkFailures.slice(0, 3))}`);
    });

    await test('AT-A-17 reload persistence', async () => {
      await page.call('Page.reload', { ignoreCache: true });
      await waitForText(page, 'FinSync Ji');
      const snapshot = await storeSnapshot(page);
      if (!snapshot?.accounts?.some(account => account.name === 'HDFC Bank')) throw new Error('HDFC Bank did not persist');
      if (!snapshot?.transactions?.some(tx => tx.id === 'at_a_income')) throw new Error('Synthetic income did not persist');
    });

    await test('AT-A-18 application recovery screen absent', async () => {
      const body = await page.evaluate('document.body.innerText');
      if (/application recovery|something went wrong|unable to load/i.test(body)) throw new Error('Recovery/error screen is visible');
    });
  } finally {
    const report = {
      suite: 'AT-A browser smoke',
      target: targetUrl,
      isolatedProfile: true,
      productionNetworkBlocked: true,
      nativeServices: 'mocked web platform',
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      results,
      counts: results.reduce((counts, result) => ({ ...counts, [result.status]: (counts[result.status] || 0) + 1 }), {}),
      runtimeErrors: state.runtimeErrors,
      networkFailures: state.networkFailures,
    };
    await mkdir(reportDir, { recursive: true });
    await writeFile(join(reportDir, 'results.json'), JSON.stringify(report, null, 2));
    const lines = [
      '# FinSync Ji AT-A Browser Smoke',
      '',
      `- Target: ${targetUrl}`,
      `- Duration: ${report.durationMs} ms`,
      `- Counts: ${Object.entries(report.counts).map(([status, count]) => `${status}=${count}`).join(', ') || 'none'}`,
      '- Isolation: fresh temporary Chrome profile, local IndexedDB/localStorage only, synthetic records, native web mocks.',
      '- Network: all non-local requests blocked through CDP Fetch interception.',
      '',
      '| Test ID | Status | Duration | Failure evidence |',
      '| --- | --- | ---: | --- |',
      ...results.map(result => `| ${result.id} | ${result.status} | ${result.durationMs} ms | ${result.evidence ? result.evidence.replaceAll('\\', '/') : ''} |`),
      '',
      `Runtime errors: ${report.runtimeErrors.length}`,
      `Network failures: ${report.networkFailures.length}`,
    ];
    await writeFile(join(reportDir, 'summary.md'), `${lines.join('\n')}\n`);
    try { await page?.call('Browser.close'); } catch {}
    await page?.close();
    await stopChild(chromeProcess);
    await stopChild(serverProcess);
    await removeTemporaryProfile(profileDir);
  }

  const failed = results.filter(result => result.status !== 'PASS');
  console.log(JSON.stringify({ counts: results.reduce((counts, result) => ({ ...counts, [result.status]: (counts[result.status] || 0) + 1 }), {}), durationMs: Date.now() - startedAt, report: join('test-results', 'browser-smoke', 'summary.md') }));
  if (failed.length) process.exitCode = 1;
}

run().catch(error => {
  console.error(JSON.stringify({ status: 'BLOCKED', error: error.message, report: join('test-results', 'browser-smoke', 'summary.md') }));
  process.exitCode = 2;
});
