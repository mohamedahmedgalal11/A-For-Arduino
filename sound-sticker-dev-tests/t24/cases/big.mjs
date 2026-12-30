import { U, W, check, expect, finish, net, options, reset, stats, step, tap, vote } from './h.mjs';
// 130 stickers in one section, one sound used by two stickers. every pack must have 3 to 30 stickers (the mock checks it)
const all = Array.from({ length: 130 }, (_, i) => i + 1); let got = []; const sizes = (r) => r.filter((t) => t.includes('PACK[')).map((t) => Number(t.match(/ (\d+) animated/)[1])).join('+');
await step('user opens', W, tap('pk:2:0')); check(options().length <= 12 && options().includes('50 ستيكر'), `${options().length} options`);
reset(); let r = await step('50', W, vote('50 ستيكر', W), 2000); got.push(...stats.inPacks); check(sizes(r) === '25+25' && r[0].includes('باكدجين') && !stats.alone.length, `50 in packs: ${sizes(r)}`); check(options().length <= 12, `${options().length} options after`);
reset(); await step('50 more', W, vote('50 ستيكر', W), 2000); got.push(...stats.inPacks);
reset(); r = await step('the rest', W, vote('⭐ الكل (30)', W), 2000); got.push(...stats.inPacks); check(sizes(r) === '30', `30 in one pack: ${sizes(r)}`); expect('user got them all', all, got);
for (const [n, want] of [[31, '16+15'], [4, '4'], [2, '3'], [59, '30+29'], [60, '30+30']]) { reset(); r = await step(`${n}`, W, tap(`pn:2:0:${n}`), 1500); check((sizes(r) === want || sizes(r) === want.split('+').reverse().join('+')) && stats.inPacks.length === n, `${n} = ${sizes(r)}`); }
// asking for all but one brings the last one too: it must not be left to come alone
reset(); r = await step('from 80: 49 of 50', W, tap('pn:2:80:49'), 2000); check(stats.inPacks.length === 50 && !stats.alone.length && !options().some((o) => /^\d|الكل/.test(o)), `${stats.inPacks.length} came`);
await step('from 124: 6 are left', W, tap('pn:2:119:5'), 1500); check(options()[0] === '⭐ الكل (6)' && !options().includes('5 ستيكر'), `6 left: ${options().slice(0, 2).join(' | ')}`);
got = []; reset(); r = await step('admin opens', U, tap('pk:2:0'), 2500); got.push(...stats.inPacks); check(got.length === 60 && !stats.alone.length, `60 at a time: ${sizes(r)}`);
while (options().some((o) => o.startsWith('➕'))) { reset(); await step('more', U, vote('➕', U), 2500); got.push(...stats.inPacks); check(!stats.alone.length, 'nothing alone'); }
expect('admin got them all', all, got);
got = []; reset(); await step('one by one', U, tap('po:2:0:60'), 1800); got.push(...stats.alone); check(got.length === 20, 'one by one stays 20 at a time');
await step('more', U, vote('➕', U), 1800); check(stats.alone.length === 40 && !stats.inPacks.length, 'and continues one by one');
finish();
