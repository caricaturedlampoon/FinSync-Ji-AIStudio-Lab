/**
 * FinSync Ji Backend Server
 * Provides market data proxy routes (/api/yahoo, /api/goldprice) for web preview/production
 * and serves static production assets from dist/.
 */

import express, { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const MAX_UPSTREAM_TIMEOUT_MS = 8000;

app.use(express.json({ limit: '100kb' }));

function isAllowedOrigin(origin: string, hostHeader?: string): boolean {
  try {
    const parsed = new URL(origin);
    if (
      parsed.origin === 'https://localhost' ||
      parsed.origin === 'capacitor://localhost' ||
      parsed.origin === 'ionic://localhost'
    ) {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    if (hostHeader && parsed.host === hostHeader) {
      return true;
    }
    const envOrigins = (process.env.ALLOWED_ORIGIN || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return envOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

// Enable allowlisted CORS for mobile Capacitor app, same-origin preview, and local development
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin, req.headers.host)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'FinSync Ji Backend Server',
    timestamp: new Date().toISOString(),
  });
});

async function proxyJsonGet(
  targetBase: string,
  allowedPrefixes: string[],
  req: Request,
  res: Response
) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const rawSuffix = req.url || '/';
    const normalizedSuffix = rawSuffix.startsWith('/') ? rawSuffix : `/${rawSuffix}`;

    if (
      normalizedSuffix.startsWith('//') ||
      normalizedSuffix.includes('..') ||
      normalizedSuffix.includes('\\') ||
      normalizedSuffix.includes('@') ||
      !allowedPrefixes.some((prefix) => normalizedSuffix.startsWith(prefix))
    ) {
      return res.status(400).json({ error: 'Invalid market data endpoint path' });
    }

    const expectedOrigin = new URL(targetBase).origin;
    const targetUrl = new URL(normalizedSuffix, targetBase);
    if (targetUrl.origin !== expectedOrigin) {
      return res.status(400).json({ error: 'Invalid upstream target origin' });
    }

    const upstream = await fetch(targetUrl.toString(), {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(MAX_UPSTREAM_TIMEOUT_MS),
    });
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    res.send(text);
  } catch (error: any) {
    res.status(502).json({
      error: 'Upstream market data request failed',
      message: error?.message || 'Unknown upstream error',
    });
  }
}

app.use('/api/yahoo', (req: Request, res: Response) => {
  void proxyJsonGet('https://query1.finance.yahoo.com', ['/v1/', '/v7/', '/v8/'], req, res);
});

app.use('/api/goldprice', (req: Request, res: Response) => {
  void proxyJsonGet('https://api.goldprice.dev', ['/v1/'], req, res);
});

// Serve frontend in production if dist exists
const distPath = path.join(__dirname, 'dist');
app.use(express.static(distPath));
app.get('*', (_req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[FinSync Ji Backend] Server running on port ${PORT}`);
  });
}

export default app;
