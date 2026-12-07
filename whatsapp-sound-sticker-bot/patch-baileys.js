// بيتشغّل لوحده بعد npm install: بيعلّم Baileys إن رسالة باكدج الستيكرات نوعها
// mediatype="sticker_pack" (من غيرها الموبايل ممكن ما يعرضش الباكدج).
// آمن لو اتشغّل أكتر من مرة، ولو الملف اتغيّر في نسخة جديدة بيسيبه زي ما هو.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const MARK = "'sticker_pack'";
const ANCHOR = 'else if (message.listMessage) {';
try {
  const require = createRequire(import.meta.url);
  const file = join(require.resolve('@whiskeysockets/baileys'), '..', 'Socket', 'messages-send.js');
  const src = readFileSync(file, 'utf8');
  if (src.includes(MARK)) {
    console.log('✅ Baileys: sticker packs already enabled');
  } else if (src.split(ANCHOR).length !== 2) {
    console.warn('⚠️ Baileys: could not enable sticker packs (unknown version); stickers will be sent one by one');
  } else {
    writeFileSync(file, src.replace(ANCHOR, `else if (message.stickerPackMessage) {\n            return ${MARK};\n        }\n        ${ANCHOR}`));
    console.log('✅ Baileys: sticker packs enabled');
  }
} catch (e) {
  console.warn('⚠️ Baileys: could not enable sticker packs:', e.message);
}
