import type { Env } from './types';
export default {
async fetch(_req: Request, env: Env) {
const id = env.CryptoAgent.idFromName('user-1');
const stub = env.CryptoAgent.get(id);
return stub.fetch('https://do/recap');
}
}