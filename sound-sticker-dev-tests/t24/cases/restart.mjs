// the bot was restarted (or the laptop slept) between sending the test pack and the answer
import * as h from './h.mjs'; const { U, W, step, check, finish, gallery, tap, say, stats, reset, vote } = h;
check(gallery().settings.packTest?.step === 'basic', 'waiting for the answer of the pack that was sent before the restart');
let r = await step('someone else presses the answer', W, tap('adm:pt:basic:ok')); check(gallery().settings.packTest?.step === 'basic' && gallery().settings.packs !== true, 'only the admin can answer');
r = await step('an answer about another step', U, tap('adm:pt:copy:ok')); check(gallery().settings.packTest?.step === 'basic', 'an old answer changes nothing');
r = await step('✅ after the restart', U, tap('adm:pt:basic:ok'), 1500); check(gallery().settings.packTest?.basic === 'ok' && gallery().settings.packs === true, 'the answer is kept');
reset(); r = await step('gallery after it', W, tap('pk:2:0'), 900); check(stats.inPacks.length === 4 && !stats.alone.length, 'all of them in the pack'); finish();
