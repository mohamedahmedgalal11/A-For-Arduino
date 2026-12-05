"""
بوت تليجرام: ابعتله فيديو → يرجعلك ستيكر صوتي (رسالة صوتية OGG/Opus + MP3)
تقدر تحفظه وتبعته على واتساب.

• قص اختياري: اكتب في الكابشن بتاع الفيديو  مثلاً  0:05-0:12  أو  5-12
• معرض: كل ستيكر بيتعمل بينزل المعرض تلقائي. الناس كلها تشوف الستيكرات،
  لكن يوزر اللي عمل كل ستيكر بيظهر للأدمن بس (ADMIN_IDS).
"""
import asyncio
import html
import logging
import os
import re
import sqlite3
import tempfile
from pathlib import Path

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import (
    Application, CallbackQueryHandler, CommandHandler, ContextTypes, MessageHandler, filters,
)

logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s", level=logging.INFO)
log = logging.getLogger("audio-sticker-bot")

BOT_TOKEN = os.environ.get("BOT_TOKEN", "")
MAX_SECONDS = float(os.environ.get("MAX_SECONDS", "30"))
# الـ ID بتاعك في تليجرام: يخليك تشوف يوزر صاحب كل ستيكر وتمسح أي ستيكر. هاته من @userinfobot
ADMIN_IDS = {int(x) for x in os.environ.get("ADMIN_IDS", "").replace(" ", "").split(",") if x}
DB_PATH = os.environ.get("DB_PATH", str(Path(__file__).with_name("stickers.db")))
TG_DOWNLOAD_LIMIT = 20 * 1024 * 1024  # حد تحميل الملفات في Bot API
PAGE_SIZE = 8
MAX_TITLE = 40

TIME_RE = re.compile(r"^\s*([\d:.]+)\s*-\s*([\d:.]+)\s*$")


# ---------- قاعدة البيانات (المعرض) ----------
def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """CREATE TABLE IF NOT EXISTS stickers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            file_id TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            user_id INTEGER NOT NULL,
            creator TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )"""
    )
    return conn


def add_sticker(file_id: str, title: str, user_id: int, creator: str) -> int:
    with db() as conn:
        return conn.execute(
            "INSERT INTO stickers (file_id, title, user_id, creator) VALUES (?, ?, ?, ?)",
            (file_id, title, user_id, creator),
        ).lastrowid


def get_page(page: int):
    with db() as conn:
        total = conn.execute("SELECT COUNT(*) FROM stickers").fetchone()[0]
        rows = conn.execute(
            "SELECT * FROM stickers ORDER BY id DESC LIMIT ? OFFSET ?", (PAGE_SIZE, page * PAGE_SIZE)
        ).fetchall()
    return rows, total


def get_sticker(sid: int):
    with db() as conn:
        return conn.execute("SELECT * FROM stickers WHERE id = ?", (sid,)).fetchone()


def delete_sticker(sid: int) -> None:
    with db() as conn:
        conn.execute("DELETE FROM stickers WHERE id = ?", (sid,))


def display_title(row) -> str:
    return row["title"] or f"ستيكر #{row['id']}"


def creator_name(user) -> str:
    return f"@{user.username}" if user.username else (user.full_name or "مجهول")


# ---------- التحويل ----------
def parse_time(t: str) -> float:
    secs = 0.0
    for part in t.split(":"):
        secs = secs * 60 + float(part)
    return secs


def parse_range(caption: str | None):
    m = TIME_RE.match(caption or "")
    if not m:
        return None
    start, end = parse_time(m.group(1)), parse_time(m.group(2))
    return (start, end) if end > start else None


async def run_ffmpeg(*args: str) -> None:
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    _, err = await proc.communicate()
    if proc.returncode != 0:
        raise RuntimeError(err.decode(errors="ignore")[-500:])


async def convert(src: Path, out_dir: Path, rng) -> tuple[Path, Path]:
    if rng:
        cut = ["-ss", str(rng[0]), "-t", str(min(rng[1] - rng[0], MAX_SECONDS))]
    else:
        cut = ["-t", str(MAX_SECONDS)]
    voice, mp3 = out_dir / "sticker.ogg", out_dir / "sticker.mp3"
    # OGG/Opus mono 48kHz = نفس صيغة الرسائل الصوتية في واتساب وتليجرام
    await run_ffmpeg(*cut, "-i", str(src), "-vn", "-ac", "1", "-ar", "48000",
                     "-c:a", "libopus", "-b:a", "64k", "-application", "voip", str(voice))
    await run_ffmpeg(*cut, "-i", str(src), "-vn", "-ac", "2", "-ar", "44100",
                     "-c:a", "libmp3lame", "-b:a", "128k", str(mp3))
    return voice, mp3


# ---------- الأزرار ----------
def main_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("🎧 الدخول لمعرض الستيكرات", callback_data="gal:0")],
        [InlineKeyboardButton("🎬 إنشاء ستيكر ونشره", callback_data="new")],
    ])


def back_home() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[InlineKeyboardButton("🏠 القائمة الرئيسية", callback_data="home")]])


def welcome_text(bot_name: str, first_name: str) -> str:
    return (
        f"أهلاً بيك يا {html.escape(first_name)} في <b>{html.escape(bot_name)}</b> 🎧✨\n\n"
        "هنا بتحوّل أي فيديو لـ <b>ستيكر صوتي</b> في ثواني،\n"
        "تحفظه وتبعته لصحابك على واتساب وتليجرام 😎\n\n"
        "وكمان تقدر تتفرج على ستيكرات الناس في المعرض وتحمّل اللي يعجبك 🔥\n\n"
        "اختار من تحت 👇"
    )


def create_text() -> str:
    return (
        "🎬 <b>يلا نعمل ستيكر!</b>\n\n"
        "ابعتلي الفيديو دلوقتي (فيديو عادي، فيديو دائري، أو GIF بصوت)\n\n"
        "✍️ عايز تسميه؟ اكتب الاسم في <b>كابشن</b> الفيديو\n"
        "✂️ عايز جزء معين؟ اكتب في الكابشن الوقت، مثلاً: <code>0:05-0:12</code>\n"
        f"⏱ أقصى مدة: {int(MAX_SECONDS)} ثانية\n\n"
        "📢 الستيكر هينزل في المعرض تلقائي أول ما يخلص."
    )


def gallery_view(page: int, is_admin: bool = False):
    rows, total = get_page(page)
    if total == 0:
        return "المعرض فاضي لسه 🙈\nاعمل أول ستيكر وتبقى انت الأول!", main_menu()
    pages = (total + PAGE_SIZE - 1) // PAGE_SIZE
    buttons = [
        [InlineKeyboardButton(
            f"🎵 {display_title(r)}" + (f" — {r['creator']}" if is_admin else ""),
            callback_data=f"get:{r['id']}",
        )]
        for r in rows
    ]
    nav = []
    if page > 0:
        nav.append(InlineKeyboardButton("⬅️ السابق", callback_data=f"gal:{page - 1}"))
    if page < pages - 1:
        nav.append(InlineKeyboardButton("التالي ➡️", callback_data=f"gal:{page + 1}"))
    if nav:
        buttons.append(nav)
    buttons.append([InlineKeyboardButton("🏠 القائمة الرئيسية", callback_data="home")])
    text = f"🎧 معرض الستيكرات ({total})\nصفحة {page + 1} من {pages}\n\nدوس على أي ستيكر يتبعتلك 👇"
    return text, InlineKeyboardMarkup(buttons)


# ---------- الأوامر ----------
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.message.reply_text(
        welcome_text(context.bot.first_name, update.effective_user.first_name or ""),
        parse_mode="HTML", reply_markup=main_menu(),
    )


async def gallery_cmd(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
    text, kb = gallery_view(0, update.effective_user.id in ADMIN_IDS)
    await update.message.reply_text(text, reply_markup=kb)


async def handle_video(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    msg = update.message
    media = msg.video or msg.video_note or msg.animation or msg.document or msg.audio or msg.voice
    if media is None:
        return
    if media.file_size and media.file_size > TG_DOWNLOAD_LIMIT:
        await msg.reply_text("الفيديو أكبر من 20MB ❌ (ده حد تليجرام للبوتات). قصّه أو ابعته بجودة أقل.")
        return

    status = await msg.reply_text("⏳ بحوّل...")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            src = tmp / "input"
            tg_file = await context.bot.get_file(media.file_id)
            await tg_file.download_to_drive(src)

            rng = parse_range(msg.caption)
            voice, mp3 = await convert(src, tmp, rng)

            with mp3.open("rb") as f:
                await msg.reply_audio(f, filename="sticker.mp3", title="Audio Sticker")
            with voice.open("rb") as f:
                sent = await msg.reply_voice(f, caption="🎧 ستيكرك الصوتي")

        # ينزل المعرض تلقائي. الكابشن يبقى اسم الستيكر (لو مش وقت قص)
        title = "" if rng else " ".join((msg.caption or "").split())[:MAX_TITLE]
        user = update.effective_user
        sid = add_sticker(sent.voice.file_id, title, user.id, creator_name(user))
        await sent.edit_caption(
            "🎧 ستيكرك الصوتي\n📢 اتضاف لمعرض الستيكرات",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("🎧 افتح المعرض", callback_data="gal:0")],
                [InlineKeyboardButton("🗑 امسحه من المعرض", callback_data=f"del:{sid}")],
            ]),
        )
        await status.delete()
    except Exception as e:  # noqa: BLE001
        log.exception("conversion failed")
        await status.edit_text("حصلت مشكلة ❌ اتأكد إن الفيديو فيه صوت وجرب تاني.\n" + str(e)[:200])


async def handle_text(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
    await update.message.reply_text("اختار من تحت 👇", reply_markup=main_menu())


async def on_button(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    q = update.callback_query
    action, _, arg = q.data.partition(":")
    user = update.effective_user
    is_admin = user.id in ADMIN_IDS

    if action == "home":
        await q.answer()
        text = welcome_text(context.bot.first_name, user.first_name or "")
        if q.message.text:
            await q.edit_message_text(text, parse_mode="HTML", reply_markup=main_menu())
        else:
            await q.message.reply_text(text, parse_mode="HTML", reply_markup=main_menu())

    elif action == "new":
        await q.answer()
        await q.message.reply_text(create_text(), parse_mode="HTML", reply_markup=back_home())

    elif action == "gal":
        await q.answer()
        text, kb = gallery_view(int(arg), is_admin)
        if q.message.text:  # رسالة نصية نقدر نعدلها
            await q.edit_message_text(text, reply_markup=kb)
        else:
            await q.message.reply_text(text, reply_markup=kb)

    elif action == "get":
        row = get_sticker(int(arg))
        if not row:
            await q.answer("الستيكر ده اتمسح 🙈", show_alert=True)
            return
        await q.answer()
        buttons = [[InlineKeyboardButton("🎧 رجوع للمعرض", callback_data="gal:0")]]
        if row["user_id"] == user.id or is_admin:
            buttons.append([InlineKeyboardButton("🗑 امسحه من المعرض", callback_data=f"del:{row['id']}")])
        await q.message.reply_voice(
            row["file_id"],
            caption=f"🎵 {display_title(row)}" + (f"\n👤 {row['creator']}" if is_admin else ""),
            reply_markup=InlineKeyboardMarkup(buttons),
        )

    elif action == "del":
        row = get_sticker(int(arg))
        if not row:
            await q.answer("اتمسح خلاص ✅")
            return
        if row["user_id"] != user.id and not is_admin:
            await q.answer("مش انت اللي عامل الستيكر ده ❌", show_alert=True)
            return
        delete_sticker(row["id"])
        await q.answer("اتمسح من المعرض ✅", show_alert=True)

    else:
        await q.answer()


def main() -> None:
    if not BOT_TOKEN:
        raise SystemExit("حط BOT_TOKEN في متغيرات البيئة (خده من @BotFather)")
    db().close()  # يعمل ملف قاعدة البيانات لو مش موجود
    app = Application.builder().token(BOT_TOKEN).build()
    app.add_handler(CommandHandler(["start", "help"], start))
    app.add_handler(CommandHandler("gallery", gallery_cmd))
    media_filter = (
        filters.VIDEO | filters.VIDEO_NOTE | filters.ANIMATION | filters.AUDIO | filters.VOICE
        | filters.Document.VIDEO | filters.Document.AUDIO
    )
    app.add_handler(MessageHandler(media_filter, handle_video))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_text))
    app.add_handler(CallbackQueryHandler(on_button))
    log.info("Bot is running...")
    app.run_polling()


if __name__ == "__main__":
    main()
