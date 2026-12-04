"""
بوت تليجرام: ابعتله فيديو → يرجعلك ستيكر صوتي (Voice note بصيغة OGG/Opus)
تقدر تحفظه وتبعته على واتساب كرسالة صوتية، ومعاه نسخة MP3.

قص اختياري: اكتب في الكابشن بتاع الفيديو  مثلاً  0:05-0:12  أو  5-12
"""
import asyncio
import logging
import os
import re
import tempfile
from pathlib import Path

from telegram import Update
from telegram.ext import Application, CommandHandler, ContextTypes, MessageHandler, filters

logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s", level=logging.INFO)
log = logging.getLogger("audio-sticker-bot")

BOT_TOKEN = os.environ.get("BOT_TOKEN", "")
MAX_SECONDS = float(os.environ.get("MAX_SECONDS", "30"))
TG_DOWNLOAD_LIMIT = 20 * 1024 * 1024  # حد تحميل الملفات في Bot API

TIME_RE = re.compile(r"^\s*([\d:.]+)\s*-\s*([\d:.]+)\s*$")


def parse_time(t: str) -> float:
    secs = 0.0
    for part in t.split(":"):
        secs = secs * 60 + float(part)
    return secs


def parse_range(caption: str | None):
    if not caption:
        return None
    m = TIME_RE.match(caption)
    if not m:
        return None
    start, end = parse_time(m.group(1)), parse_time(m.group(2))
    if end <= start:
        return None
    return start, end


async def run_ffmpeg(*args: str) -> None:
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    _, err = await proc.communicate()
    if proc.returncode != 0:
        raise RuntimeError(err.decode(errors="ignore")[-500:])


async def convert(src: Path, out_dir: Path, rng) -> tuple[Path, Path]:
    cut = []
    if rng:
        start, end = rng
        cut = ["-ss", f"{start}", "-t", f"{min(end - start, MAX_SECONDS)}"]
    else:
        cut = ["-t", f"{MAX_SECONDS}"]

    voice = out_dir / "sticker.ogg"
    mp3 = out_dir / "sticker.mp3"
    # OGG/Opus mono 48kHz = نفس صيغة الرسائل الصوتية في واتساب وتليجرام
    await run_ffmpeg(*cut, "-i", str(src), "-vn", "-ac", "1", "-ar", "48000",
                     "-c:a", "libopus", "-b:a", "64k", "-application", "voip", str(voice))
    await run_ffmpeg(*cut, "-i", str(src), "-vn", "-ac", "2", "-ar", "44100",
                     "-c:a", "libmp3lame", "-b:a", "128k", str(mp3))
    return voice, mp3


async def start(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
    await update.message.reply_text(
        "أهلاً 👋\n"
        "ابعتلي أي فيديو (أو فيديو دائري / GIF بصوت) وأنا أحولهولك ستيكر صوتي 🎧\n\n"
        f"• الحد الأقصى: {int(MAX_SECONDS)} ثانية\n"
        "• عايز جزء معين؟ اكتب في الكابشن مثلاً: 0:05-0:12\n\n"
        "هرجعلك رسالة صوتية + ملف MP3.\n"
        "علشان تبعته واتساب: افتح الرسالة الصوتية ← مشاركة/Share ← واتساب."
    )


async def handle_video(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    msg = update.message
    media = msg.video or msg.video_note or msg.animation or msg.document or msg.audio or msg.voice
    if media is None:
        return
    if media.file_size and media.file_size > TG_DOWNLOAD_LIMIT:
        await msg.reply_text("الفيديو أكبر من 20MB ❌ (ده حد تليجرام للبوتات). قصّه أو ابعته بجودة أقل.")
        return

    rng = parse_range(msg.caption)
    status = await msg.reply_text("⏳ بحوّل...")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            src = tmp / "input"
            tg_file = await context.bot.get_file(media.file_id)
            await tg_file.download_to_drive(src)

            voice, mp3 = await convert(src, tmp, rng)

            with voice.open("rb") as f:
                await msg.reply_voice(f, caption="🎧 ستيكرك الصوتي")
            with mp3.open("rb") as f:
                await msg.reply_audio(f, filename="sticker.mp3", title="Audio Sticker")
        await status.delete()
    except Exception as e:  # noqa: BLE001
        log.exception("conversion failed")
        await status.edit_text("حصلت مشكلة ❌ اتأكد إن الفيديو فيه صوت وجرب تاني.\n" + str(e)[:200])


def main() -> None:
    if not BOT_TOKEN:
        raise SystemExit("حط BOT_TOKEN في متغيرات البيئة (خده من @BotFather)")
    app = Application.builder().token(BOT_TOKEN).build()
    app.add_handler(CommandHandler(["start", "help"], start))
    media_filter = (
        filters.VIDEO | filters.VIDEO_NOTE | filters.ANIMATION | filters.AUDIO | filters.VOICE
        | filters.Document.VIDEO | filters.Document.AUDIO
    )
    app.add_handler(MessageHandler(media_filter, handle_video))
    log.info("Bot is running...")
    app.run_polling()


if __name__ == "__main__":
    main()
