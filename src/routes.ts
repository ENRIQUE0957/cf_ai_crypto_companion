// routes.ts
import { Router } from 'itty-router';
import type { Env } from './types';
import type { ExecutionContext } from '@cloudflare/workers-types';
import { CryptoAgent } from './agent';

export { CryptoAgent };

// --- tiny helpers -----------------------------------------------------------
const router = Router();

// Safely convert Headers -> plain Record<string,string>
// Convert Headers -> plain object safely (no .entries())
const toHeadersInit = (h: any): Record<string, string> => {
  const out: Record<string, string> = {};
  // h may be a Headers; use forEach if available
  if (h && typeof h.forEach === 'function') {
    h.forEach((v: string, k: string) => (out[k] = v));
  }
  return out;
};

// Add CORS headers
const withCORS = (res: any): Response => {
  const out = res instanceof Response ? new Response(res.body, res) : new Response(res?.body ?? null, res);
  out.headers.set('access-control-allow-origin', '*');
  out.headers.set('access-control-allow-headers', 'content-type');
  out.headers.set('access-control-allow-methods', 'GET,POST,OPTIONS');
  return out;
};

// Timeout helper

// Durable Object stub (name-shard as you like)
function getStub(env: Env) {
  const id = env.CryptoAgent.idFromName('user-1');
  return env.CryptoAgent.get(id);
}
// Add a timeout to a promise
const withTimeout = <T,>(p: Promise<T>, ms = 8000) =>
  Promise.race<T>([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)) as any,
  ]);
async function callDO(env: Env, path: string, init?: RequestInit) {
  try {
    const stub = getStub(env);
    const isChat = path.startsWith('/chat');
    const res = await withTimeout(stub.fetch('https://do' + path, init as any), isChat ? 15000 : 8000);
    // return raw; callers will wrap with withCORS() to normalize types
    return res as any;
  } catch (err: any) {
    const msg = (err && (err.stack || err.message || String(err))) || 'unknown';
    console.error('[routes] DO call failed', path, msg);
    return new Response(JSON.stringify({ error: 'do_unavailable', path, detail: msg }), {
      status: msg === 'timeout' ? 504 : 500,
      headers: { 'content-type': 'application/json' },
    });
  }
}



// Serve static assets; always use GET so a stray POST to "/" doesn’t explode
async function serveAsset(request: Request, env: Env, forcedPath?: string) {
  if (!(env as any).ASSETS) {
    return new Response('Static assets binding (ASSETS) missing. Check wrangler.toml [assets].', { status: 500 });
  }
  const url = new URL(request.url);
  const assetPath = forcedPath ?? (url.pathname === '/' ? '/index.html' : url.pathname);
  const assetURL = new URL(assetPath, url);
  const reqForAsset = new Request(assetURL.toString(), { method: 'GET', headers: request.headers });
  return (env as any).ASSETS.fetch(reqForAsset);
}


// --- CORS preflight ---------------------------------------------------------
router.options('/api/*', () =>
  withCORS(new Response(null, { status: 204 }))
);

// --- API routes -------------------------------------------------------------
router.get('/api/ping', () => withCORS(new Response('ok')));

router.get('/api/watchlist', async (_req, env: Env) =>
  withCORS(await callDO(env, '/watchlist'))
);

router.post('/api/watchlist/add', async (req, env: Env) => {
  const body = await req.text();
  const hdrs = new Headers(req.headers);
  if (!hdrs.get('content-type')) hdrs.set('content-type', 'application/json');
  const res = await callDO(env, '/watchlist/add', {
    method: 'POST',
    body,
    headers: toHeadersInit(hdrs),
  });
  return withCORS(res);
});

// --- Hardened /api/chat -----------------------------------------------------
///Hardened /api/chat: timeout + clean JSON on stall
router.post('/api/chat', async (req: Request, env: Env) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), 15000);

  try {
    // safest clone preserves method/headers/body regardless of types
    const stub = getStub(env);

    let res: any;
    try {
      res = await stub.fetch('https://do/chat', { 
        method: req.method,
        headers: toHeadersInit(req.headers),
        body: await req.text(),
        signal: controller.signal
      } as any);
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        return withCORS(
          new Response(JSON.stringify({ error: 'ai_timeout', detail: 'timeout' }), {
            status: 504,
            headers: { 'content-type': 'application/json' },
          })
        );
      }
      throw e;
    }

    // normalize + CORS
    return withCORS(res);
  } catch (e: any) {
    const errMsg = e?.message || String(e);
    return withCORS(
      new Response(JSON.stringify({ error: 'internal_error', detail: errMsg }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })
    );
  } finally {
    clearTimeout(timer);
  }
});
router.post('/api/order/market', async (req: Request, env: Env) => {
  const body = await req.text();
  const hdrs = new Headers(req.headers);
  if (!hdrs.get('content-type')) hdrs.set('content-type', 'application/json');
  const res = await callDO(env, '/order/market', { method: 'POST', body, headers: toHeadersInit(hdrs) });
  return withCORS(res);
});

router.get('/api/portfolio', async (_req, env: Env) =>
  withCORS(await callDO(env, '/portfolio'))
);

router.post('/api/backtest/sma', async (req, env: Env) => {
  const body = await req.text();
  const hdrs = new Headers(req.headers);
  if (!hdrs.get('content-type')) hdrs.set('content-type', 'application/json');
  const res = await callDO(env, '/backtest/sma', {
    method: 'POST',
    body,
    headers: toHeadersInit(hdrs),
  });
  return withCORS(res);
});

router.all('/api/*', () =>
  withCORS(new Response('Not found', { status: 404 }))
);

// --- Worker entry -----------------------------------------------------------
export default {
  async fetch(request: Request, env: Env, ctx: any) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      return router.fetch(request as any, env as any, ctx as any);
    }

    if (url.pathname === '/' || url.pathname === '/index.html')
      return serveAsset(request, env, '/index.html');
    if (url.pathname === '/app.js')
      return serveAsset(request, env, '/app.js');
    if (url.pathname === '/styles.css')
      return serveAsset(request, env, '/styles.css');

    return serveAsset(request, env);
  },
};
