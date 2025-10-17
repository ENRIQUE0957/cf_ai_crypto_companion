// src/lib/market.ts

// ---- tiny runtime type-helpers (keep TS happy in strict mode)
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object';

const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

type SimplePriceResponse = Record<string, { usd?: number }>;

function isSimplePriceResponse(v: unknown): v is SimplePriceResponse {
  if (!isObj(v)) return false;
  // sample-check one entry shape; we won't iterate the whole object
  for (const val of Object.values(v)) {
    if (isObj(val) && ('usd' in val ? isNum((val as any).usd) || (val as any).usd === undefined : true)) {
      return true; // good enough shape-check
    }
    break;
  }
  return true; // CoinGecko sometimes returns empty object for bad id
}

type MarketChartResponse = { prices?: unknown };

function isMarketChartResponse(v: unknown): v is { prices?: [number, number][] } {
  if (!isObj(v)) return false;
  const prices = (v as any).prices;
  if (prices === undefined) return true;
  if (!Array.isArray(prices)) return false;
  // spot-check first tuple
  const first = prices[0];
  return (
    first === undefined ||
    (Array.isArray(first) && first.length >= 2 && isNum(first[0]) && isNum(first[1]))
  );
}

/**
 * Simple spot price (USD) via CoinGecko.
 * Returns `number` on success, `null` on HTTP or shape failure.
 */
export async function fetchSpot(symbol: string = 'bitcoin'): Promise<number | null> {
  const id = String(symbol).toLowerCase().trim() || 'bitcoin';
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd`;

  const r = await fetch(url, { cf: { cacheTtl: 30, cacheEverything: true } as any }).catch(() => null);
  if (!r || !r.ok) return null;

  const raw = (await r.json()) as unknown;
  if (!isSimplePriceResponse(raw)) return null;

  const usd = (raw[id] && (raw[id] as any).usd) as unknown;
  return isNum(usd) ? usd : null;
}

/**
 * Naive daily candles from market_chart prices.
 * Returns [] on failure; dates are ISO (yyyy-mm-dd).
 */
export async function fetchOHLC(
  symbol: string = 'bitcoin',
  days: number = 120
): Promise<Array<{ date: string; open: number; high: number; low: number; close: number }>> {
  const id = String(symbol).toLowerCase().trim() || 'bitcoin';
  // clamp days to a reasonable range per API limits
  const d = Math.max(1, Math.min(365, Math.floor(Number(days) || 120)));

  const url = `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(
    id
  )}/market_chart?vs_currency=usd&days=${d}`;

  const r = await fetch(url, { cf: { cacheTtl: 60, cacheEverything: true } as any }).catch(() => null);
  if (!r || !r.ok) return [];

  const raw = (await r.json()) as unknown;
  if (!isMarketChartResponse(raw)) return [];

  const prices = (isObj(raw) && Array.isArray((raw as any).prices) ? (raw as any).prices : []) as [number, number][];

  if (!prices.length) return [];

  // group intraday points into yyyy-mm-dd buckets
  const byDay = new Map<string, number[]>();
  for (const tuple of prices) {
    // Guard each tuple
    if (!Array.isArray(tuple) || tuple.length < 2) continue;
    const [ts, price] = tuple;
    if (!isNum(ts) || !isNum(price)) continue;

    const date = new Date(ts).toISOString().slice(0, 10);
    const arr = byDay.get(date);
    if (arr) arr.push(price);
    else byDay.set(date, [price]);
  }

  // produce O/H/L/C per day, sorted by date asc
  const candles = Array.from(byDay.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, arr]) => {
      const open = arr[0] ?? arr.at(0)!;
      const close = arr[arr.length - 1] ?? arr.at(-1)!;
      const high = Math.max(...arr);
      const low = Math.min(...arr);
      return { date, open, high, low, close };
    });

  return candles;
}

