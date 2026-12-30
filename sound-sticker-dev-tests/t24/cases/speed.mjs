// 46 stickers made from natural videos, a home connection of SPEED bytes/s: how long until each pack arrives?
import { U, W, check, expect, finish, net, options, reset, stats, step, tap, vote } from './h.mjs';
import { existsSync, readFileSync } from 'node:fs';
const S = Number(process.env.SPEED); const ALL = Array.from({ length: 46 }, (_, i) => i + 1); const out = [];
const go = async (name, who, m, want) => { reset(); net.times = []; const was = net.bytes; const from = Date.now(); const r = await step(name, who, m, 700); const total = (Date.now() - from) / 1000; const packs = r.filter((t) => t.includes('PACK['));
  const gaps = net.times.map((t, i) => t - (net.times[i - 1] || 0)); out.push(`${name.padEnd(28)} ${packs.length} packs of ${packs.map((p) => `${p.match(/ (\d+) animated/)[1]} (${p.match(/([\d.]+)MB/)[1]}MB${p.match(/, \d+ lighter/)?.[0] || ''})`).join(' + ')} · sent ${((net.bytes - was) / 1e6).toFixed(1)}MB · each pack after ${gaps.join(', ')}s · the last one at ${net.times.at(-1)}s`);
  expect(name, want, [...stats.inPacks, ...stats.alone]); check(gaps.every((g) => g <= 60), `${name}: every pack within a minute (${gaps})`); return r; };
await new Promise((r) => setTimeout(r, 60_000)); // the bot has been running for a minute
console.log('speed measured at the start:', existsSync('data/speed.json') ? `${Math.round(JSON.parse(readFileSync('data/speed.json')).speed / 1024)} KB/s` : 'none', `(real: ${Math.round(S / 1024)} KB/s)`);
let r = await go('user asks for 20', W, tap('pn:2:0:20'), ALL.slice(26)); 
r = await go('admin opens the 46', U, tap('pk:2:0'), ALL); check(r.some((t) => t.startsWith('⏳')), 'says it is being prepared');
r = await go('admin again', U, tap('pk:2:0'), ALL); check(net.times.at(-1) <= 20 && !r.some((t) => t.startsWith('⏳')), `from the cache: ${net.times.at(-1)}s`);
console.log('speed measured at the end:', `${Math.round(JSON.parse(readFileSync('data/speed.json')).speed / 1024)} KB/s`);
console.log('\n' + out.join('\n')); console.log('memory', Math.round(process.memoryUsage().rss / 1e6), 'MB');
finish();
