import type { DurableObjectNamespace, VectorizeIndex, Fetcher } from '@cloudflare/workers-types';

export interface Env {
AI: any;
CryptoAgent: DurableObjectNamespace;
VectorIndex?: VectorizeIndex;
ASSETS?:Fetcher;
}

export type Side = 'buy' | 'sell';

export interface Holding { symbol: string; amount: number; avgPrice: number; }