// agent.ts
import { Agent } from 'agents';
import type { Env, Side } from './types';
import { fetchSpot, fetchOHLC } from './lib/market';

// -----------------------------
// Utilities
// -----------------------------

function extractAIText(out: any): string {
  if (!out) return '';
  if (typeof out.response === 'string') return out.response;
  const arr = out.output || out.outputs || out.result || out.choices;
  if (Array.isArray(arr)) {
    const parts = arr
      .map((p: any) => p?.content ?? p?.text ?? (typeof p === 'string' ? p : ''))
      .filter(Boolean);
    if (parts.length) return parts.join('\n');
  }
  if (typeof out.text === 'string') return out.text;
  try { return JSON.stringify(out); } catch { return String(out); }
}

type MarketBody = { side?: 'buy' | 'sell'; symbol?: string; usd?: number };
type WatchAddBody = { symbol?: string };
type BacktestBody = { symbol?: string; fast?: number; slow?: number };

const isSide = (v: unknown): v is Side => v === 'buy' || v === 'sell';
const toNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(v));

async function readJson<T>(req: Request): Promise<T | null> {
  try { return (await req.json()) as T; } catch { return null; }
}

function jsonOk(data: unknown, status = 200) {
  return Response.json(data, { status });
}

function jsonErr(error: string, status = 400, extra?: Record<string, unknown>) {
  return Response.json({ error, ...(extra ?? {}) }, { status });
}

// -----------------------------
// Durable Object Agent
// -----------------------------
export class CryptoAgent extends Agent<Env> {
  declare env: Env;
  private tablesReady = false;

  constructor(state: any, env: Env) {
    super(state, env);
    this.env = env;
  }

  async onStart() {
    await this.ensureTables();
    await this.sql`CREATE TABLE IF NOT EXISTS holdings (symbol TEXT PRIMARY KEY, amount REAL, avgPrice REAL);`;
    await this.sql`CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, ts DATETIME DEFAULT CURRENT_TIMESTAMP, side TEXT, symbol TEXT, usd REAL, price REAL, amount REAL);`;
    await this.sql`CREATE TABLE IF NOT EXISTS watchlist (symbol TEXT PRIMARY KEY);`;
    await this.sql`CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT, type TEXT, value REAL);`;
  }

  private async ensureTables() {
    if (this.tablesReady) return;
    await this.sql`CREATE TABLE IF NOT EXISTS holdings (symbol TEXT PRIMARY KEY, amount REAL, avgPrice REAL);`;
    await this.sql`CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, ts DATETIME DEFAULT CURRENT_TIMESTAMP, side TEXT, symbol TEXT, usd REAL, price REAL, amount REAL);`;
    await this.sql`CREATE TABLE IF NOT EXISTS watchlist (symbol TEXT PRIMARY KEY);`;
    await this.sql`CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT, type TEXT, value REAL);`;
    this.tablesReady = true;
  }

  private withTimeout<T>(p: Promise<T>, ms = 15000) {
    const t = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
    return Promise.race([p, t]) as Promise<T>;
  }

  // ---------- Public methods (used internally too) ----------

  async chat(input: string) {
    const system = { role: 'system', content: 'You are Crypto Companion. Educational only. No financial advice. Emphasize risk management. Keep it simple.' };
    const res = await this.env.AI.run('@cf/meta/llama-3.3-70b-instruct', {
      messages: [system, { role: 'user', content: input }],
    });
    return { text: (res as any).output_text?.trim() || '' };
  }

  async addWatch(symbol: string) {
    await this.ensureTables();
    symbol = String(symbol || '').toLowerCase().trim();
    if (!symbol) return { ok: false, reason: 'symbol required' };
    await this.sql`INSERT OR IGNORE INTO watchlist(symbol) VALUES(${symbol});`;
    return { ok: true };
  }

  async getWatch() {
    await this.ensureTables();
    const rows: any[] = await this.sql`SELECT symbol FROM watchlist ORDER BY symbol ASC;`;
    return rows.map((r) => r.symbol);
  }

  async spot(symbol: string) {
    return { symbol, usd: await fetchSpot(symbol) };
  }

  async placeOrder(side: Side, symbol: string, usd: number) {
    await this.ensureTables();

    const cleanSide: Side = isSide(side) ? side : 'buy';
    const cleanSymbol = String(symbol || 'bitcoin').toLowerCase();
    const orderUsd = Number.isFinite(usd) && usd > 0 ? usd : 100;

    const price = (await fetchSpot(cleanSymbol)) ?? 0;
    if (!price) return { ok: false, reason: 'no price' };

    const amount = orderUsd / price;

    const existing: any[] =
      await this.sql`SELECT amount, avgPrice FROM holdings WHERE symbol=${cleanSymbol};`;

    const prev = existing[0] || { amount: 0, avgPrice: 0 };
    const amt = Number(prev.amount) || 0;
    const avg = Number(prev.avgPrice) || 0;

    if (cleanSide === 'buy') {
      const newAmt = amt + amount;
      const newAvg = newAmt === 0 ? 0 : (amt * avg + amount * price) / newAmt;
      await this.sql`INSERT OR REPLACE INTO holdings(symbol, amount, avgPrice)
                     VALUES(${cleanSymbol}, ${newAmt}, ${newAvg});`;
    } else {
      const newAmt = Math.max(0, amt - amount);
      await this.sql`INSERT OR REPLACE INTO holdings(symbol, amount, avgPrice)
                     VALUES(${cleanSymbol}, ${newAmt}, ${avg});`;
    }

    await this.sql`INSERT INTO orders(side, symbol, usd, price, amount)
                   VALUES(${cleanSide}, ${cleanSymbol}, ${orderUsd}, ${price}, ${amount});`;

    return { ok: true, side: cleanSide, symbol: cleanSymbol, usd: orderUsd, price, amount };
  }

  async portfolio() {
    await this.ensureTables();
    const rows: any[] = await this.sql`SELECT symbol, amount, avgPrice FROM holdings ORDER BY symbol ASC;`;
    const positions: any[] = [];
    let equity = 0;

    for (const r of rows) {
      const spot = await fetchSpot(r.symbol);
      const value = (spot || 0) * Number(r.amount);
      equity += value;
      positions.push({ symbol: r.symbol, amount: Number(r.amount), avgPrice: Number(r.avgPrice), spot, value });
    }
    return { positions, equity };
  }

  async backtestSMA(symbol: string, fast = 10, slow = 50) {
    const candles = await fetchOHLC(symbol, 120);

    function sma(arr: number[], n: number, i: number) {
      const start = Math.max(0, i - n + 1);
      const slice = arr.slice(start, i + 1);
      const sum = slice.reduce((a, b) => a + b, 0);
      return sum / slice.length;
    }

    const closes = candles.map((c) => c.close);
    let inPos = false, entry = 0, pnl = 0;
    const trades: Array<{ type: 'buy' | 'sell' | 'sell*'; price: number; i?: number }> = [];

    for (let i = 0; i < closes.length; i++) {
      const f = sma(closes, fast, i);
      const s = sma(closes, slow, i);

      if (!inPos && f > s) {
        inPos = true; entry = closes[i];
        trades.push({ type: 'buy', price: entry, i });
      } else if (inPos && f < s) {
        inPos = false; const exit = closes[i];
        pnl += (exit - entry) / entry;
        trades.push({ type: 'sell', price: exit, i });
      }
    }

    if (inPos) {
      const final = closes[closes.length - 1];
      pnl += (final - entry) / entry;
      trades.push({ type: 'sell*', price: final });
    }

    return { symbol, fast, slow, trades, returnPct: +(pnl * 100).toFixed(2) };
  }

  // -----------------------------
  // Durable Object fetch router
  // -----------------------------
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);

    try {
      if (pathname === '/ping') return new Response('ok');

      // ---- watchlist GET
      if (pathname === '/watchlist' && request.method === 'GET') {
        await this.ensureTables();
        const rows: any[] = await this.sql`SELECT symbol FROM watchlist ORDER BY symbol ASC`;
        return jsonOk(rows.map((r) => r.symbol));
      }

      // ---- watchlist/add POST
      if (pathname === '/watchlist/add' && request.method === 'POST') {
        await this.ensureTables();
        const body = (await readJson<WatchAddBody>(request)) ?? {};
        const symbol = String(body.symbol || '').toLowerCase().trim();
        if (!symbol) return jsonErr('symbol required', 400);
        await this.sql`INSERT OR IGNORE INTO watchlist (symbol) VALUES (${symbol})`;
        return jsonOk({ ok: true });
      }

      // ---- chat POST (fast model + fallback)
      if (pathname === '/chat' && request.method === 'POST') {
        const body = (await readJson<{ input?: string }>(request)) ?? {};
        const input = String(body.input || '').trim();
        if (!input) return jsonErr('empty_input', 400);

        if (!this.env?.AI) {
          const fallback = `RSI is a momentum oscillator (0–100) using average gains/losses, typical levels 70/30. Combine with trend filter & risk limits.`;
          return jsonOk({ text: fallback });
        }

        const model = '@cf/meta/llama-3.1-8b-instruct';
        try {
          const raw: any = await this.withTimeout(
            this.env.AI.run(model, {
              messages: [
                { role: 'system', content: 'You are Crypto Companion. Be concise and practical. Educational only.' },
                { role: 'user', content: input },
              ],
            }),
            10_000
          );
          const text = extractAIText(raw)?.trim();
          if (text) return jsonOk({ text });
          throw new Error('empty_ai_response');
        } catch {
          const q = input.toLowerCase();
          const fallback =
            q.includes('rsi')
              ? 'RSI: 14-period oscillator; >70 overbought, <30 oversold. Best used with trend/volume, not alone.'
              : q.includes('sma')
              ? 'SMA crossover: buy when fast SMA crosses above slow SMA, sell on cross-under. Add risk limits.'
              : `Quick take: "${input}". Combine signals, size small, define exits.`;
          return jsonOk({ text: fallback });
        }
      }

      // ---- order/market POST
      if (pathname === '/order/market' && request.method === 'POST') {
        await this.ensureTables();
        const body = (await readJson<MarketBody>(request)) ?? {};
        const reqSide = body.side;
        const reqSymbol = body.symbol ?? 'bitcoin';
        const reqUsd = toNumber(body.usd);

        const cleanSide: Side = isSide(reqSide) ? reqSide : 'buy';
        const cleanSymbol = String(reqSymbol || 'bitcoin').toLowerCase().trim();
        const orderUsd = Number.isFinite(reqUsd) && reqUsd > 0 ? reqUsd : 100;

        const price = (await fetchSpot(cleanSymbol)) ?? 0;
        if (!price) return jsonErr('no price', 502);

        const amount = +(orderUsd / price).toFixed(8);

        const rows = await this.sql`SELECT amount, avgPrice FROM holdings WHERE symbol=${cleanSymbol}`;
        let newAmt: number = amount;
        let newAvg: number = price;

        if (cleanSide === 'buy') {
          if (rows.length) {
            const row = rows[0] as { amount: number; avgPrice: number };
            const curAmt = Number(row.amount) || 0;
            const curAvg = Number(row.avgPrice) || 0;
            const totalCost = curAmt * curAvg + orderUsd;
            newAmt = +(curAmt + amount).toFixed(8);
            newAvg = newAmt > 0 ? totalCost / newAmt : price;
            await this.sql`UPDATE holdings SET amount=${newAmt}, avgPrice=${newAvg} WHERE symbol=${cleanSymbol}`;
          } else {
            await this.sql`INSERT INTO holdings (symbol, amount, avgPrice) VALUES (${cleanSymbol}, ${newAmt}, ${newAvg})`;
          }
        } else {
          if (!rows.length) return jsonErr('no position', 400);
          const row = rows[0] as { amount: number; avgPrice: number };
          const curAmt = Number(row.amount) || 0;
          const curAvg = Number(row.avgPrice) || 0;
          newAmt = +(curAmt - amount).toFixed(8);
          if (newAmt <= 0) {
            await this.sql`DELETE FROM holdings WHERE symbol=${cleanSymbol}`;
          } else {
            await this.sql`UPDATE holdings SET amount=${newAmt} WHERE symbol=${cleanSymbol}`;
          }
          newAvg = curAvg;
        }

        await this.sql`INSERT INTO orders (side, symbol, usd, price, amount) VALUES (${cleanSide}, ${cleanSymbol}, ${orderUsd}, ${price}, ${amount})`;
        return jsonOk({ side: cleanSide, symbol: cleanSymbol, usd: orderUsd, price, amount, position: { amount: newAmt, avgPrice: newAvg } });
      }

      // ---- portfolio GET
      if (pathname === '/portfolio' && request.method === 'GET') {
        await this.ensureTables();
        const rows = await this.sql`SELECT symbol, amount, avgPrice FROM holdings ORDER BY symbol ASC`;
        return jsonOk(rows);
      }

      // ---- backtest/sma POST
      if (pathname === '/backtest/sma' && request.method === 'POST') {
        const body = (await readJson<BacktestBody>(request)) ?? {};
        const symbol = String(body.symbol ?? 'bitcoin').toLowerCase().trim();
        const fast = Math.floor(toNumber(body.fast) || 10);
        const slow = Math.floor(toNumber(body.slow) || 50);

        if (!(fast > 0 && slow > 0 && fast < slow)) {
          return jsonErr('fast < slow and both > 0', 400);
        }

        const candles = await fetchOHLC(symbol, 180);
        if (!candles.length) return jsonErr('no data', 502);

        const closes = candles.map((c) => c.close);
        const sma = (arr: number[], n: number, i: number) =>
          i + 1 >= n ? arr.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n : NaN;

        let pos = 0, cash = 1000, units = 0;
        for (let i = 0; i < closes.length; i++) {
          const f = sma(closes, fast, i), s = sma(closes, slow, i);
          if (Number.isNaN(f) || Number.isNaN(s)) continue;
          if (f > s && pos <= 0) { units = cash / closes[i]; cash = 0; pos = 1; }
          else if (f < s && pos >= 0) { cash = units * closes[i]; units = 0; pos = -1; }
        }
        const final = cash + units * closes.at(-1)!;
        return jsonOk({ symbol, fast, slow, start: 1000, end: +final.toFixed(2) });
      }

      return new Response('Not found', { status: 404 });
    } catch (err: any) {
      console.error('[DO] error', err?.stack || err);
      return jsonErr('internal_error', 500, { message: String(err?.message || err) });
    }
  }
}






  

