"""
بوت تليجرام: ابعتله فيديو → يرجعلك ستيكر صوتي (رسالة صوتية OGG/Opus + MP3)
تقدر تحفظه وتبعته على واتساب.

• المعرض مقسم باكجات. بعد ما يبعت الفيديو بيختار الباكج، والستيكر بيتنشر الأول وبعدين يوصله.
• يوزر اللي عمل كل ستيكر بيظهر للأدمن بس (ADMIN_IDS).
• الأدمن بيدير الباكجات بالأوامر: /addpack  /delpack  /renamepack  /packs
• قص اختياري: اكتب في الكابشن مثلاً 0:05-0:12 (أو قص الفيديو من تليجرام نفسه قبل ما تبعته)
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
# الـ ID بتاعك في تليجرام: يخليك تشوف يوزر صاحب كل ستيكر، وتدير الباكجات، وتمسح أي ستيكر. هاته من @userinfobot
ADMIN_IDS = {int(x) for x in os.environ.get("ADMIN_IDS", "").replace(" ", "").split(",") if x}
DB_PATH = os.environ.get("DB_PATH", str(Path(__file__).with_name("stickers.db")))
TG_DOWNLOAD_LIMIT = 20 * 1024 * 1024  # حد تحميل الملفات في Bot API
PAGE_SIZE = 8
MAX_TITLE = 40
MISC_NAME = "📦 متنوع"  # الستيكرات اللي مالهاش باكج (pack_id = 0)
ALL_ID, ALL_NAME = -1, "⭐ كل الأقسام"  # بيعرض كل الستيكرات مع بعض
# الباكجات اللي بتتعمل أول مرة البوت يشتغل (تقدر تغيرها بعد كده بأوامر الأدمن)
DEFAULT_PACKS = [
    "🎬 قفشات أفلام", "😂 ميمز مصرية", "😮 رياكشنات", "🐱 قطط", "⚽ كورة",
    "🔥 ترند تيك توك", "🎌 أنمي", "🎮 ألعاب وجيمنج", "💘 حب ورومانسية", "🤣 ضحك وكوميديا",
    "🌙 رمضان وأعياد", "🕌 ديني", "📺 مسلسلات مصرية", "🎙 برامج وإعلام",
]

TIME_RE = re.compile(r"^\s*([\d:.]+)\s*-\s*([\d:.]+)\s*$")


# ======================= قاعدة البيانات =======================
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
    conn.execute("CREATE TABLE IF NOT EXISTS packs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL)")
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(stickers)")}
    if "pack_id" not in cols:  # نسخة قديمة من قاعدة البيانات
        conn.execute("ALTER TABLE stickers ADD COLUMN pack_id INTEGER NOT NULL DEFAULT 0")
    conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
    if not conn.execute("SELECT 1 FROM meta WHERE key = 'seeded'").fetchone():
        # أول مرة بس: نضيف الباكجات الأساسية (لو الأدمن مسح واحد بعد كده مش هيرجع)
        conn.executemany("INSERT OR IGNORE INTO packs (name) VALUES (?)", [(n,) for n in DEFAULT_PACKS])
        conn.execute("INSERT INTO meta (key, value) VALUES ('seeded', '1')")
        conn.commit()
    return conn


def q_all(sql: str, args=()):
    with db() as conn:
        return conn.execute(sql, args).fetchall()


def q_one(sql: str, args=()):
    with db() as conn:
        return conn.execute(sql, args).fetchone()


def q_exec(sql: str, args=()) -> int:
    with db() as conn:
        return conn.execute(sql, args).lastrowid


# --- الباكجات ---
def list_packs():
    """كل الباكجات ومعاها عدد الستيكرات، و'متنوع' في الآخر لو فيه ستيكرات من غير باكج."""
    packs = [dict(r) for r in q_all(
        "SELECT p.id, p.name, COUNT(s.id) AS n FROM packs p "
        "LEFT JOIN stickers s ON s.pack_id = p.id GROUP BY p.id ORDER BY p.id"
    )]
    misc = q_one("SELECT COUNT(*) FROM stickers WHERE pack_id = 0")[0]
    if misc:
        packs.append({"id": 0, "name": MISC_NAME, "n": misc})
    return packs


def pack_name(pid: int) -> str | None:
    if pid == ALL_ID:
        return ALL_NAME
    if pid == 0:
        return MISC_NAME
    row = q_one("SELECT name FROM packs WHERE id = ?", (pid,))
    return row["name"] if row else None


def add_pack(name: str) -> bool:
    if find_pack(name):  # موجود (حتى لو بإيموجي مختلف)
        return False
    try:
        q_exec("INSERT INTO packs (name) VALUES (?)", (name,))
        return True
    except sqlite3.IntegrityError:
        return False


def plain(name: str) -> str:
    """الاسم من غير الإيموجي اللي في أوله، علشان الأدمن يقدر يكتب /delpack قطط من غير 🐱"""
    return re.sub(r"^[^\w]+", "", name).strip()


def find_pack(name: str):
    for row in q_all("SELECT * FROM packs"):
        if name in (row["name"], plain(row["name"])) or plain(name) == plain(row["name"]):
            return row
    return None


def label(name: str) -> str:
    """لو الاسم مافيهوش إيموجي في أوله نحط 📦"""
    return name if plain(name) != name else f"📦 {name}"


def grid(buttons: list, per_row: int = 2) -> list:
    return [buttons[i:i + per_row] for i in range(0, len(buttons), per_row)]


def delete_pack(pid: int) -> None:
    with db() as conn:  # الستيكرات بتاعته بتروح 'متنوع' مش بتتمسح
        conn.execute("UPDATE stickers SET pack_id = 0 WHERE pack_id = ?", (pid,))
        conn.execute("DELETE FROM packs WHERE id = ?", (pid,))


# --- الستيكرات ---
def add_sticker(file_id: str, title: str, user_id: int, creator: str, pack_id: int = 0) -> int:
    return q_exec(
        "INSERT INTO stickers (file_id, title, user_id, creator, pack_id) VALUES (?, ?, ?, ?, ?)",
        (file_id, title, user_id, creator, pack_id),
    )


def get_sticker(sid: int):
    return q_one("SELECT * FROM stickers WHERE id = ?", (sid,))


def set_sticker_pack(sid: int, pid: int) -> None:
    q_exec("UPDATE stickers SET pack_id = ? WHERE id = ?", (pid, sid))


def delete_sticker(sid: int) -> None:
    q_exec("DELETE FROM stickers WHERE id = ?", (sid,))


def pack_page(pid: int, page: int):
    where, args = ("", ()) if pid == ALL_ID else ("WHERE pack_id = ?", (pid,))
    total = q_one(f"SELECT COUNT(*) FROM stickers {where}", args)[0]
    rows = q_all(
        f"SELECT * FROM stickers {where} ORDER BY id DESC LIMIT ? OFFSET ?",
        (*args, PAGE_SIZE, page * PAGE_SIZE),
    )
    return rows, total


def display_title(row) -> str:
    return row["title"] or f"ستيكر #{row['id']}"


def creator_name(user) -> str:
    return f"@{user.username}" if user.username else (user.full_name or "مجهول")


# ======================= التحويل =======================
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


# ======================= الرسايل والأزرار =======================
def btn(text: str, data: str) -> InlineKeyboardButton:
    return InlineKeyboardButton(text, callback_data=data)


HOME_BTN = [btn("🏠 القائمة الرئيسية", "home")]


def main_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [btn("🎧 الدخول لمعرض الستيكرات", "gal")],
        [btn("🎬 إنشاء ستيكر ونشره", "new")],
    ])


def welcome_text(bot_name: str, first_name: str) -> str:
    return (
        f"أهلاً بيك يا <b>{html.escape(first_name)}</b> في <b>{html.escape(bot_name)}</b> 🎧✨\n\n"
        "هنا بتحوّل أي فيديو لـ <b>ستيكر صوتي</b> في ثواني،\n"
        "تحفظه وتبعته لصحابك على واتساب وتليجرام 😎\n\n"
        "وكمان تقدر تتفرج على باكجات الستيكرات اللي الناس عملتها وتحمّل اللي يعجبك 🔥\n\n"
        "اختار من تحت 👇"
    )


def create_text() -> str:
    return (
        "🎬 <b>يلا نعمل ستيكر!</b>\n\n"
        "ابعتلي الفيديو دلوقتي (فيديو عادي، فيديو دائري، أو GIF بصوت)\n\n"
        "✂️ <b>عايز جزء معين بس؟</b> قصّ الفيديو من تليجرام نفسه قبل ما تبعته:\n"
        "اختار الفيديو ← دوس عليه قبل الإرسال ← اسحب أطراف الشريط اللي تحت ← ابعت.\n"
        "أو اكتب الوقت في الكابشن، مثلاً: <code>0:05-0:12</code>\n\n"
        "✍️ عايز تسميه؟ اكتب الاسم في <b>كابشن</b> الفيديو\n"
        f"⏱ أقصى مدة: {int(MAX_SECONDS)} ثانية\n\n"
        "📦 بعد ما تبعته هتختار الباكج، والستيكر هيتنشر في المعرض ويوصلك على طول."
    )


def choose_pack_kb(prefix: str, with_misc: bool = False) -> InlineKeyboardMarkup | None:
    """أزرار اختيار باكج. prefix مثلاً 'go' أو 'set:12'"""
    packs = [p for p in list_packs() if p["id"] != 0]
    if not packs:
        return None
    buttons = [btn(label(p["name"]), f"{prefix}:{p['id']}") for p in packs]
    if with_misc:
        buttons.append(btn(MISC_NAME, f"{prefix}:0"))
    return InlineKeyboardMarkup(grid(buttons))


def packs_view():
    packs = list_packs()
    total = sum(p["n"] for p in packs)
    if not packs and not total:
        return "المعرض فاضي لسه 🙈\nاعمل أول ستيكر وتبقى انت الأول!", main_menu()
    rows = [[btn(f"{ALL_NAME} ({total})", f"pk:{ALL_ID}:0")]]
    rows += grid([btn(f"{label(p['name'])} ({p['n']})", f"pk:{p['id']}:0") for p in packs])
    rows.append(HOME_BTN)
    return f"🎧 <b>معرض الستيكرات</b>\n{total} ستيكر\n\nاختار القسم 👇", InlineKeyboardMarkup(rows)


def pack_view(pid: int, page: int, is_admin: bool):
    name = pack_name(pid)
    rows_db, total = pack_page(pid, page)
    if name is None:
        return packs_view()
    if total == 0:
        return (f"<b>{html.escape(label(name))}</b>\n\nالقسم ده فاضي لسه 🙈\nاعمل ستيكر وابقى أول واحد فيه!",
                InlineKeyboardMarkup([[btn("🎬 إنشاء ستيكر", "new")], [btn("🎧 كل الأقسام", "gal")]]))
    pages = (total + PAGE_SIZE - 1) // PAGE_SIZE
    rows = [
        [btn(f"🎵 {display_title(r)}" + (f" — {r['creator']}" if is_admin else ""), f"get:{r['id']}")]
        for r in rows_db
    ]
    nav = []
    if page > 0:
        nav.append(btn("⬅️ السابق", f"pk:{pid}:{page - 1}"))
    if page < pages - 1:
        nav.append(btn("التالي ➡️", f"pk:{pid}:{page + 1}"))
    if nav:
        rows.append(nav)
    rows.append([btn("🎧 رجوع للأقسام", "gal")])
    text = (f"<b>{html.escape(label(name))}</b> ({total} ستيكر)\n"
            f"صفحة {page + 1} من {pages}\n\nدوس على أي ستيكر يتبعتلك 👇")
    return text, InlineKeyboardMarkup(rows)


def after_save_kb(sid: int) -> InlineKeyboardMarkup:
    rows = [[btn("🎧 افتح المعرض", "gal")]]
    if choose_pack_kb("x"):
        rows.append([btn("📦 غيّر الباكج", f"mv:{sid}")])
    rows.append([btn("🗑 امسحه من المعرض", f"del:{sid}")])
    rows.append([btn("🎬 اعمل ستيكر تاني", "new")])
    return InlineKeyboardMarkup(rows)


async def show(q, text: str, kb) -> None:
    """يعدّل الرسالة لو نصية، أو يبعت رسالة جديدة (لو الرسالة صوت مثلاً)."""
    if q.message.text:
        await q.edit_message_text(text, parse_mode="HTML", reply_markup=kb)
    else:
        await q.message.reply_text(text, parse_mode="HTML", reply_markup=kb)


# ======================= الأوامر =======================
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.message.reply_text(
        welcome_text(context.bot.first_name, update.effective_user.first_name or ""),
        parse_mode="HTML", reply_markup=main_menu(),
    )


async def gallery_cmd(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
    text, kb = packs_view()
    await update.message.reply_text(text, parse_mode="HTML", reply_markup=kb)


def admin_only(func):
    async def wrapper(update: Update, context: ContextTypes.DEFAULT_TYPE):
        if update.effective_user.id not in ADMIN_IDS:
            return  # الأوامر دي للأدمن بس، والباقيين مش بيشوفوا رد
        await func(update, context)
    return wrapper


@admin_only
async def addpack_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    names = [n.strip() for n in " ".join(context.args).split(",") if n.strip()]
    if not names:
        await update.message.reply_text("اكتب اسم الباكج بعد الأمر، مثلاً:\n/addpack ضحك\nأو أكتر من واحد:\n/addpack ضحك, أفلام, ماتشات")
        return
    done = [n for n in names if add_pack(n[:MAX_TITLE])]
    skipped = [n for n in names if n not in done]
    msg = ("✅ اتضاف: " + "، ".join(done)) if done else ""
    if skipped:
        msg += ("\n" if msg else "") + "⚠️ موجود قبل كده: " + "، ".join(skipped)
    await update.message.reply_text(msg)


@admin_only
async def delpack_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    name = " ".join(context.args).strip()
    row = find_pack(name) if name else None
    if not row:
        await update.message.reply_text("اكتب اسم الباكج بالظبط، مثلاً:\n/delpack ضحك\n\nشوف الأسامي بـ /packs")
        return
    delete_pack(row["id"])
    await update.message.reply_text(f"🗑 اتمسح باكج «{name}»، والستيكرات اللي كانت فيه اتنقلت لـ «{MISC_NAME}».")


@admin_only
async def renamepack_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    old, sep, new = " ".join(context.args).partition("=")
    old, new = old.strip(), new.strip()[:MAX_TITLE]
    row = find_pack(old) if sep and old and new else None
    if not row:
        await update.message.reply_text("اكتبها كده:\n/renamepack الاسم القديم = الاسم الجديد")
        return
    try:
        q_exec("UPDATE packs SET name = ? WHERE id = ?", (new, row["id"]))
    except sqlite3.IntegrityError:
        await update.message.reply_text("⚠️ فيه باكج بالاسم الجديد ده أصلاً.")
        return
    await update.message.reply_text(f"✅ «{old}» بقى اسمه «{new}»")


@admin_only
async def packs_cmd(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
    packs = list_packs()
    lines = [f"📦 {p['name']} — {p['n']} ستيكر" for p in packs] or ["مافيش باكجات لسه."]
    await update.message.reply_text(
        "\n".join(lines) + "\n\nأوامر الأدمن:\n"
        "/addpack اسم  (أو كذا اسم بينهم فاصلة)\n"
        "/delpack اسم\n"
        "/renamepack القديم = الجديد"
    )


async def handle_video(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """يستلم الفيديو ويطلب اختيار الباكج. التحويل والنشر بيحصلوا بعد الاختيار."""
    msg = update.message
    media = msg.video or msg.video_note or msg.animation or msg.document or msg.audio or msg.voice
    if media is None:
        return
    if media.file_size and media.file_size > TG_DOWNLOAD_LIMIT:
        await msg.reply_text("الفيديو أكبر من 20MB ❌ (ده حد تليجرام للبوتات). قصّه أو ابعته بجودة أقل.")
        return

    replaced = "pending" in context.user_data
    context.user_data["pending"] = {"file_id": media.file_id, "caption": msg.caption}
    kb = choose_pack_kb("go")
    if kb is None:  # مافيش باكجات لسه: ينزل في 'متنوع' على طول
        await publish(msg, context, update.effective_user, 0)
        return
    note = "\n(الفيديو اللي قبله اتلغى، هنكمل بده)" if replaced else ""
    await msg.reply_text(
        f"📦 <b>اختار الباكج</b> اللي الستيكر بتاعك هينزل فيه 👇{note}",
        parse_mode="HTML", reply_markup=kb,
    )


async def publish(reply_to, context: ContextTypes.DEFAULT_TYPE, user, pid: int) -> None:
    """يحوّل الفيديو المستني، ينشره في الباكج، وبعدين يبعت الستيكر للشخص."""
    pending = context.user_data.pop("pending", None)
    if not pending:
        await reply_to.reply_text("ابعت الفيديو الأول 🎬", reply_markup=main_menu())
        return
    status = await reply_to.reply_text("⏳ بحوّل وبنشر...")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            src = tmp / "input"
            tg_file = await context.bot.get_file(pending["file_id"])
            await tg_file.download_to_drive(src)
            rng = parse_range(pending["caption"])
            voice, mp3 = await convert(src, tmp, rng)

            name = pack_name(pid) or MISC_NAME
            with voice.open("rb") as f:
                sent = await reply_to.reply_voice(f, caption=f"🎧 ستيكرك الصوتي\n📢 اتنشر في باكج «{name}»")
            title = "" if rng else " ".join((pending["caption"] or "").split())[:MAX_TITLE]
            sid = add_sticker(sent.voice.file_id, title, user.id, creator_name(user), pid)
            await sent.edit_reply_markup(reply_markup=after_save_kb(sid))
            with mp3.open("rb") as f:
                await reply_to.reply_audio(f, filename="sticker.mp3", title="Audio Sticker")
        await status.delete()
    except Exception as e:  # noqa: BLE001
        log.exception("conversion failed")
        await status.edit_text("حصلت مشكلة ❌ اتأكد إن الفيديو فيه صوت وجرب تاني.\n" + str(e)[:200])


DELETE_WORDS = ("امسح بياناتي", "امسح كل بياناتي", "delete my data")


async def handle_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    t = " ".join(update.message.text.lower().split())
    if any(w in t for w in DELETE_WORDS):  # سياسة الخصوصية: المستخدم يمسح بياناته
        n = q_one("SELECT COUNT(*) FROM stickers WHERE user_id = ?", (update.effective_user.id,))[0]
        q_exec("DELETE FROM stickers WHERE user_id = ?", (update.effective_user.id,))
        context.user_data.clear()
        await update.message.reply_text(f"🗑 اتمسحت كل بياناتك: {n} ستيكر.")
        return
    await update.message.reply_text("اختار من تحت 👇", reply_markup=main_menu())


def can_edit(row, user) -> bool:
    return row["user_id"] == user.id or user.id in ADMIN_IDS


async def on_button(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    q = update.callback_query
    parts = q.data.split(":")
    action, args = parts[0], [int(x) for x in parts[1:]]
    user = update.effective_user
    is_admin = user.id in ADMIN_IDS

    if action == "home":
        await q.answer()
        await show(q, welcome_text(context.bot.first_name, user.first_name or ""), main_menu())

    elif action == "new":
        await q.answer()
        await show(q, create_text(), InlineKeyboardMarkup([HOME_BTN]))

    elif action == "go":  # اختار الباكج بعد ما بعت الفيديو: نحوّل وننشر
        name = pack_name(args[0])
        if name is None:
            await q.answer("الباكج ده اتمسح، اختار غيره 🙏", show_alert=True)
            return
        if "pending" not in context.user_data:
            await q.answer("ابعت الفيديو تاني 🙏", show_alert=True)
            return
        await q.answer(f"📦 {name}")
        await q.edit_message_text(f"📦 الباكج: <b>{html.escape(name)}</b>", parse_mode="HTML")
        await publish(q.message, context, user, args[0])

    elif action == "gal":
        await q.answer()
        await show(q, *packs_view())

    elif action == "pk":
        await q.answer()
        await show(q, *pack_view(args[0], args[1], is_admin))

    elif action == "get":
        row = get_sticker(args[0])
        if not row:
            await q.answer("الستيكر ده اتمسح 🙈", show_alert=True)
            return
        await q.answer()
        buttons = [[btn("📦 رجوع للباكج", f"pk:{row['pack_id']}:0")]]
        if can_edit(row, user):
            buttons.append([btn("🗑 امسحه من المعرض", f"del:{row['id']}")])
        caption = f"🎵 {display_title(row)}\n📦 {pack_name(row['pack_id']) or MISC_NAME}"
        if is_admin:
            caption += f"\n👤 {row['creator']}"
        await q.message.reply_voice(row["file_id"], caption=caption, reply_markup=InlineKeyboardMarkup(buttons))

    elif action in ("mv", "set", "del"):
        row = get_sticker(args[0])
        if not row:
            await q.answer("الستيكر ده اتمسح 🙈", show_alert=True)
            return
        if not can_edit(row, user):
            await q.answer("مش انت اللي عامل الستيكر ده ❌", show_alert=True)
            return

        if action == "mv":  # يعرض أزرار الباكجات علشان يغيّر
            await q.answer()
            await q.edit_message_caption("📦 تحب تنقله لأنهي باكج؟ 👇", reply_markup=choose_pack_kb(f"set:{row['id']}"))

        elif action == "set":
            name = pack_name(args[1])
            if name is None:
                await q.answer("الباكج ده اتمسح، اختار غيره 🙏", show_alert=True)
                return
            set_sticker_pack(row["id"], args[1])
            await q.answer(f"✅ اتحط في {name}")
            await q.edit_message_caption(
                f"🎧 ستيكرك الصوتي\n📢 اتنشر في باكج «{name}»", reply_markup=after_save_kb(row["id"])
            )

        else:  # del
            delete_sticker(row["id"])
            await q.answer("اتمسح من المعرض ✅", show_alert=True)

    else:
        await q.answer()


def main() -> None:
    if not BOT_TOKEN:
        raise SystemExit("حط BOT_TOKEN في متغيرات البيئة (خده من @BotFather)")
    if not ADMIN_IDS:
        log.warning("ADMIN_IDS مش متحدد: مش هتقدر تضيف باكجات ولا تشوف يوزرات اللي عملوا الستيكرات")
    db().close()  # يعمل ملف قاعدة البيانات لو مش موجود
    app = Application.builder().token(BOT_TOKEN).build()
    app.add_handler(CommandHandler(["start", "help"], start))
    app.add_handler(CommandHandler("gallery", gallery_cmd))
    app.add_handler(CommandHandler("addpack", addpack_cmd))
    app.add_handler(CommandHandler("delpack", delpack_cmd))
    app.add_handler(CommandHandler("renamepack", renamepack_cmd))
    app.add_handler(CommandHandler("packs", packs_cmd))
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
