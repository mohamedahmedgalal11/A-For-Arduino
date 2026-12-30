import { U, W, check, expect, finish, options, reset, say, stats, step, tap } from './h.mjs';
let r = await step('user', W, tap('pk:2:0'), 1200); expect('one by one', [1, 2, 3], stats.alone); check(!stats.inPacks.length && !options().some((o) => o.includes('واحد واحد')), 'no pack is tried');
reset(); await step('admin', U, tap('pk:2:0'), 1200); expect('one by one', [1, 2, 3], stats.alone); check(!options().some((o) => o.startsWith('🧪')), 'no test offered');
r = await step('settings', U, tap('adm:settings')); check(r[0].includes('npm.cmd install') && !options().some((o) => o.includes('باكدجات')), 'says how to fix it');
r = await step('/packtest', U, say('/packtest')); check(r[0].includes('npm.cmd install'), 'same'); finish();
