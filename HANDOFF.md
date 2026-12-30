# Handoff: WhatsApp sound-sticker bot

> **بالعربي باختصار:** الملف ده للـ AI اللي هيكمّل الشغل. فيه البوت بيعمل إيه، وكل ملف فيه إيه، والنسخ اللي اتعملت، والتجارب محفوظة فين وبتتشغّل إزاي، وإزاي صاحب البوت بيحب الشغل يتعمل.
> لو هتبدأ مع AI جديد، قوله: «اقرا `HANDOFF.md` في الريبو الأول وكمّل من نسخة 31».

Last updated at **v31** (commit `45ec366`, branch `claude/telegram-video-to-audio-sticker-zo58r7`).

---

## 1. What this is

An **unofficial WhatsApp bot** built on [Baileys](https://github.com/WhiskeySockets/Baileys) 7.0.1, Node.js ESM. It:

- turns videos into **sound stickers**, or photo + voice, or silent video + voice;
- keeps a **gallery** of sound stickers in sections (😂 ميمز مصرية, 🎬 قفشات أفلام, …);
- sends gallery stickers to people as **WhatsApp sticker packs with the sound inside each sticker**.

All texts are in **Egyptian Arabic**. Code comments are mostly Arabic too.

- **Live code:** `whatsapp-sound-sticker-bot/`. Only this folder matters.
- **Old experiments, not used:** `telegram-audio-sticker-bot/` and `whatsapp-audio-sticker-bot/` (Python).
- **Not part of the bot:** `index.html` and `privacy.html` at the root.

### Where it runs

- **Main place:** the owner's **Windows laptop**, in `C:\Users\User\Downloads\bot_new\A-For-Arduino-claude-telegram-video-to-audio-sticker-zo58r7\whatsapp-sound-sticker-bot`. That folder is the GitHub zip of this branch, unpacked.
- **Other option:** an Android phone with Termux (`termux-setup.sh`).
- **The owner's phone is an iPhone.** They also use WhatsApp Web in Edge, with an admin account and a normal account.
- **The agent cannot reach the laptop.** `list_computer_folders` was empty. Everything is tested in the cloud container with mocks. **Nothing has been tested on a real phone by the agent.**

### Update command the owner runs (PowerShell)

Give this command after every new version, with the version number changed:

```powershell
$b = "$HOME\Downloads\bot_new\A-For-Arduino-claude-telegram-video-to-audio-sticker-zo58r7\whatsapp-sound-sticker-bot"; & "$b\stop.bat"; $s = "$b\data\stickers"; $n = @(Get-ChildItem $s -Filter *.webp).Count; Copy-Item "$b\data" "$HOME\Downloads\bot_backup_$(Get-Date -Format MMdd_HHmm)" -Recurse; cd $HOME\Downloads; Invoke-WebRequest -Uri "https://github.com/mohamedahmedgalal11/A-For-Arduino/archive/refs/heads/claude/telegram-video-to-audio-sticker-zo58r7.zip" -OutFile bot.zip; Expand-Archive bot.zip -DestinationPath bot_new -Force; cd $b; npm.cmd install; start .\start-background.vbs; Select-String "VERSION =" .\bot.js; "stickers: $n -> $(@(Get-ChildItem $s -Filter *.webp).Count)"
```

What it does:

1. Stops the bot.
2. Backs up `data/`.
3. Downloads the branch zip over the old folder. `data/`, `auth/` and `.env` are kept, because they are not in git.
4. Runs `npm.cmd install`. Its `postinstall` runs `patch-baileys.js`.
5. Starts the bot in the background.
6. Prints `VERSION = 'N'` and the sticker count before and after. The two counts must be the same.

Windows notes:

- Use `npm.cmd`, not `npm`.
- Run `.bat` files with `.\`.

---

## 2. How the owner wants to work (important)

- **The owner:** writes in short **Egyptian Arabic**, often voice-typed, so it is ambiguous. Answer in **short, simple Egyptian Arabic**. Every version ends with the **update command** and one line on what changed. They don't want long explanations.
- **Never delete stickers or chat messages.** "ما تشيلش اي حاجة ولا تحذف اي ستيكر من اللي انا ضفتهم" / "مش عايز يحذف الرسائل خالص". The only deletion is the admin's explicit, confirmed delete. Since v31 even that moves the files to `data/deleted/`.
- **All old stickers must keep working after every update.** The `old-*` tests check this.
- **Every pack must arrive within about a minute.**
- **They have no second phone** to test with.
- **The app/website idea was cancelled.** Don't bring it back.
- **Workflow for every change:**
  1. Edit the code.
  2. Run the tests (in parallel, at most 4 at a time).
  3. Bump `VERSION` in `bot.js`.
  4. Update `README.md`.
  5. Run the **privacy grep** (section 7).
  6. Commit and push to `claude/telegram-video-to-audio-sticker-zo58r7`.
  7. Reply in Arabic with the update command.
- **Git:**
  - Push only to that branch. Never open a PR unless asked.
  - No model names in commits or code.
  - Commits end with the `Co-Authored-By` / `Claude-Session` trailer the session gives you.

---

## 3. Files (`whatsapp-sound-sticker-bot/`)

| File | What's in it |
|---|---|
| `bot.js` (~2200 lines) | The whole bot: connection, menus, the create flow, gallery, packs, admin panel and commands. `VERSION` is near the top (line ~39). |
| `texts.js` | Every message: `T.*` are texts, `B.*` are button titles, `fill(text, {vars})`, the default sections and `STICKER_LABEL` (`Meedo GelGel Sound Sticker`). |
| `db.js` | `DB` class over `data/db.json`. Holds stickers, sections (`packs`), `settings` and `nextSticker`. Files live in `data/stickers/{id}.webp` and `{id}.ogg`. `num(s)` is the sticker's position (only used in logs now). `deleteSticker` moves the files plus a JSON copy to `data/deleted/` (v31). |
| `soundsticker.js` | ffmpeg work: `buildSoundSticker` (video to webp + ogg), `videoPicture` (moving picture of a video without sound, v31), `videoSound`, `importSound`, `makeStillWebp`, `isSilent`/`waveform` (silence check; `SILENCE=100` is about −50 dBFS), and webp tools (`webpInfo`, `stillToAnimated`, `centred`, `firstFrames`, `lighter`, `pictureId`, `addExif`/`readExif`, `labelSticker`). Also the **protobuf patch** for sending a sound sticker (`sendSoundSticker`, `installPatch`, `soundOf`). |
| `stickerpack.js` | WhatsApp **sticker packs with sound**: `makeStickerPack` (zip, upload, message; pads to 3 by repeating), `sendStickerPack`, `fitPack` (512×512, size and length limits; **no longer cuts sound** in v31), `packProblem` (`size`/`heavy`/`slow`/`long`), `openPack`/`rawPack`/`describePack` (reading a received pack), `sizesOf`. |
| `patch-baileys.js` | Run on `npm install`. Patches Baileys so pack messages and the sound field survive. |
| `start.bat`, `start-background.vbs`, `stop.bat`, `autostart-on.bat`, `autostart-off.bat` | Windows run helpers. |
| `termux-setup.sh` | Android/Termux install. |
| `.env.example` | `ADMIN_NUMBERS`, `PAIR_NUMBER`, `BOT_NAME`, `STICKER_SECONDS`, `MAX_MB`, `BUTTONS`, `DATA_DIR`, `AUTH_DIR`, `ASK_WAIT_MS`, `LOG_LEVEL`. |
| `README.md` | Owner-facing guide in Arabic. Keep it in step with every change. |

Not in git: `node_modules/`, `auth/` (the WhatsApp login, **never share**), `data/` (the gallery), `.env`, and the logs.

### WhatsApp facts the code relies on

- **Pack limits:**
  - 3–30 stickers per pack, all animated or all still.
  - 512×512 pixels.
  - Animated stickers ≤500 KB and ≤10 s; still stickers ≤100 KB.
  - Sound inside a pack: Ogg Opus, **≤30 s**, ≤1,000,000 bytes.
  - Sources: WhatsApp FAQ 1056840314992666, and `sound_sticker_max_sound_duration_ms = 30000` in the WhatsApp Web code.
- **Sound pack wire format:** `Message{142:{1:{86: StickerPackMessage}}}`. The sound is sticker field 8. Zip order: pictures, then sounds, then the tray png.
- **Single sound sticker:** `Message 134 → 1 → 26 (StickerMessage)` with field 24 = 0 and field 26 = AudioMessage.
- **Inside a pack**, WhatsApp shows the pack name under a sticker, not that sticker's EXIF label.
- **Admin's number:** WhatsApp often hides it (LID). `creatorLine` shows `B.you` ("👑 ده انت (الأدمن)") for the admin's own stickers.

---

## 4. Behaviour as of v31 (what users see)

- **Welcome menu:** 🎧 المعرض · 🎬 إنشاء ستيكر · ➕ ضيف ستيكرات عندك · (admin) 🛠 لوحة الأدمن · ✅ إنهاء.
- **Menus are polls by default** (`/buttons` changes this). A typed number picks that option.
- **Creating stickers:**
  - Video → reply "🎬 رقم 1 ✅" → the user sends `تمام` → the bot asks for a section for each number → publish.
  - Up to 20 items at a time, 10 of them videos. Up to 60 s of sound per sticker.
- **Photo + voice:** the two halves wait for each other for 10 minutes (`halves`). A video captioned `صوت` gives its sound to the photo.
- **Silent video (v31):** a video with no audio track, or a silent one, becomes the waiting "picture" (`muteVideo`). The next voice makes it a moving sound sticker.
- **Adding stickers:** forwarded sound stickers, or **a whole WhatsApp pack (v31, `addPack`)**.
  - New stickers with sound are added.
  - Silent ones and duplicates are skipped and counted.
  - One section question covers the whole pack.
- **After publishing:**
  - **Every** new sticker goes back to its maker, in a pack if there are two or more.
  - It also goes to the admin chats (`tellAdmins`, `settings.adminChats`, saved when an admin messages the bot).
- **Gallery:**
  - A section asks "عايز كام؟" only if it has more than 6. The admin is never asked.
  - Everything goes in packs from 2 stickers up (2 stickers → one repeated → 3).
  - **⭐ كل الأقسام** sends one pack per section, named `Meedo GelGel Sound Sticker • <section>`.
  - The admin also gets a `🔇 من غير صوت` pack and per-person packs with names under them (`adminGroups`, `packInfo`).
- **Long sounds (v31):** a sticker over 29.5 s is **not cut**. It comes **alone after the pack with its whole sound**, with the `T.packAlone` note.
- **No IDs anywhere (v31):**
  - The sticker label is `Meedo GelGel Sound Sticker • <sticker name or section>`.
  - The EXIF carries a hidden `meedo-sticker: <db id>` so the bot can recognise its own stickers (`findSticker`: key first, then sound sha, then picture).
- **Any gallery sticker sent to the bot** comes back alone with its full sound (`sendWithSound`). This fixes "the sound didn't play in the pack".
- **`ستيكراتي`:** sends the person's own stickers (`myStickers`).
- **Admin, by sending the sticker (v31, `stickerWaits`):**
  - `امسح` or 🗑 → "ابعتلي الستيكر" → confirm → delete.
  - `/stickerrename <name>` (or `-`) → send the sticker.
  - `/soundrename` → send the sticker → send the new voice.
  - Typed sticker numbers were **removed**.
- **Other admin commands:** `/addpack`, `/delpack`, `/packrename`, `/packs`, `/buttons …`, `/stickername …`, `/stickerpack on|off`, `/packtest` (step-by-step test of whether packs open with sound on the phone), `/clean on|off`.
- **Silence:** silent sounds are refused when they arrive. Old silent ones found at start (`findQuiet`, `quiet` set) are hidden from people. The admin sees their count.

### Version history (short)

| Version | Commit | What changed |
|---|---|---|
| v22 | 058a804 | packs with sound |
| v23 | b7978d6 | packs like WhatsApp's own, ≤1 min each |
| v24 | 989fd9e | packs from 2; silent sounds refused; per-person admin packs |
| v25–v27 | — | admin "👑 ده انت"; ID after publishing; "send the sticker back" hint |
| v28 | b4f4723 | a pack per section |
| v29 | b509061 | a sticker sent back returns with its whole sound |
| v30 | 38447df | the wait message counts everything |
| **v31** | 45ec366 | everything in section 4 marked v31 |

Full history: `git log --oneline`.

### Open points / not done yet

- Nothing has been checked on a real iPhone, including whether packs open with sound in WhatsApp Web/Edge.
- The owner never answered whether the admin's gallery should come one by one or in packs. It is packs now.
- A v30 manual test checklist was given in chat. It is out of date for v31: the ID steps are gone, and delete, add-pack and silent video are new.

---

## 5. Tests (`sound-sticker-dev-tests/`)

These were copied from the original sandbox. They mock Baileys/WhatsApp entirely. Nothing goes out to the network or WhatsApp.

**Layout.** `S` is the folder itself:

```
sound-sticker-dev-tests/
  assets/                anim.webp, still.webp, other.ogg, other2.ogg, photo.jpg
  small.mp4              default test video
  video/out/             real video stickers (bikes/bunny), used as "other people's" packs
  t23/long.ogg           35 s sound for the long-sound fixtures
  t24/
    h.mjs                the harness: fake socket, uploads, polls, opens every pack
                         and checks it (sizes, sound = gallery file, no ID on labels,
                         no cut sounds, unique copy ids…). stats.inPacks / stats.alone
                         hold gallery positions.
    phone.mjs            builds a pack "made by a phone" (phonePack) to send to the bot
    fixture.mjs          builds a gallery in data/ without the chat (kinds a/p/x/y, options long/quiet/webp/sameSoundAs)
    fixtures.sh          named fixtures (G, A, AX, P, Q, Q4, RX, WZ, WX, F, BIG, SH, J)
    run.sh               run.sh new <case> '<fixture>' '<extra>': copies the bot into t24/run/new-<case>/ and runs cases/<case>.mjs
    one.sh               one.sh <name> for the named cases (gallery admin people silence wizard diagnose fail big shapes back restart unpatched v31)
    cases/*.mjs          the scenarios. v31.mjs covers all the v31 features.
    unit/sound.mjs       unit tests of soundsticker/stickerpack
    e2e/e2e.mjs          end to end against real Baileys code (copy stickerpack.js, soundsticker.js, patch-baileys.js next to it first)
```

**Setup in a fresh container:**

1. In `whatsapp-sound-sticker-bot/`, run `npm install`. The tests symlink this `node_modules`.
2. In `sound-sticker-dev-tests/t24/`, run `npm install`. This installs `sharp` for the fixtures.
3. The harness needs the official WhatsApp proto at `sound-sticker-dev-tests/packs25/_wppconnect_wa-proto/package/WAProto.proto`:
   ```bash
   mkdir -p packs25/_wppconnect_wa-proto && cd packs25/_wppconnect_wa-proto && npm pack @wppconnect/wa-proto@2.3000.1060696341 && tar xzf *.tgz
   ```
4. `unpatched` also needs `t22/unpatched/node_modules`, a Baileys install made **without** `patch-baileys.js` (`npm install --ignore-scripts`).
5. ffmpeg/ffprobe must be on PATH.

**Run everything:**

```bash
cd sound-sticker-dev-tests/t24
printf '%s\n' v31 gallery admin people silence wizard diagnose fail big shapes back restart unpatched | xargs -P 4 -I{} ./one.sh {}
# each line ends "NO PROBLEMS (n packs opened)"; details in t24/run/new-<name>.txt
S=$PWD/.. node unit/sound.mjs
```

All of these passed at v31. `unpatched` passed only in the original sandbox, which had its node_modules.

Gotchas:

- In a case file, import `soundsticker.js` with `await import()` **after** `h.mjs`. A static import binds the real Baileys before the mock and breaks every single-sticker send.
- `ADMIN_NUMBERS` in the tests is the fake `10000000000001`. Test users are fake numbers too.
- **Not included** (too big or private):
  - The 12 old v21 regression scenarios (`reg.sh`).
  - The `old-*` checks that open real old galleries (`t22/chain`) with the new code.
  - `saved.sh`/`usesaved`.
  - The light-copy test (`unit/light`).
  - The pretend Windows laptop used to test the update command with pwsh.

---

## 6. Ideas for checking a change

- Does every old sticker still load and send? Open each section as admin and as a normal user.
- Is any pack over a minute? Packs are cached for 12 h (`packCache`). Upload speed is measured (`uploadSpeed()`, default 150 KB/s), and heavy animations get `lighter()` copies.
- Is there any text with an ID or a number for a sticker? The owner asked for none.
- Is any message, poll or sticker in the chat deleted? It must never be (`/clean` is off by default).

---

## 7. Privacy rules

- **Never** put any of these in the repo, commits, test data or outside requests:
  - the owner's phone number, LID or email;
  - the private number they once sent;
  - any token (an ngrok token once appeared in a screenshot; never repeat it).
- Before every commit, look for real numbers in what you're adding. Test data uses only fake ones (`2010000000NN`, `201999999999`, `201888888888`, `201777777777`, admin `10000000000001`). For example:
  ```bash
  git diff --cached | grep -nE "[0-9]{9,}" | grep -vE "20100000000|201999999999|201888888888|201777777777|10000000000001"
  ```
  Look at every hit before you commit. (The first agent kept its own list of the owner's private strings to grep for. That list is deliberately not written here.)
- Tell the owner never to share `auth/` or post secrets in screenshots.
