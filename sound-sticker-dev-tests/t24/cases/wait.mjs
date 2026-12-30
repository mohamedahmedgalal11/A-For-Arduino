// slow line: one section was already sent, then "all sections": the message counts everything that will arrive
import { W, X, check, finish, gallery, reset, stats, step, tap, vote } from './h.mjs';

const heard = gallery().stickers.filter((s) => s.sound !== false).length;
await step('one section first', W, tap('pk:2:0'), 900);
reset(); const r = await step('all sections', X, tap('pk:all:0'), 3000); const packs = r.filter((t) => t.includes('PACK[')).length; const wait = r.find((t) => t.startsWith('⏳'));
check(wait && wait.includes(`${heard} ستيكر`) && wait.includes(`${packs} باكدجات`), `${wait} (${packs} packs, ${heard} stickers)`); finish();
