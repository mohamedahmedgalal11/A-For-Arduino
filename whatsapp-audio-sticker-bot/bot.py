"""
بوت واتساب (WhatsApp Cloud API الرسمي): فيديو → ستيكر صوتي (Voice note) + معرض باكجات.

إزاي بيشتغل مع اللي بيستخدمه:
1. أي رسالة نصية ← "أهلاً بيك يا (اسمه على واتساب) في (اسم البوت)" + زرارين:
   🎧 معرض الستيكرات  /  🎬 إنشاء ستيكر
2. إنشاء ← يبعت الفيديو (ويقدر يقصه من واتساب نفسه قبل ما يبعته) ← يختار الباكج
   ← الستيكر يتنشر في المعرض الأول، وبعدين يوصله. مايقدرش ياخده من غير نشر.
3. المعرض ← يختار القسم ← يختار الستيكر ← يتبعتله.
• اسم ورقم اللي عمل كل ستيكر بيظهروا للأدمن بس (ADMIN_NUMBERS).
• الأدمن بيدير الباكجات برسايل: /addpack  /delpack  /renamepack  /packs
"""
import asyncio
import hashlib
import hmac
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import time
from collections import OrderedDict
from pathlib import Path

import httpx
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from fastapi.responses import PlainTextResponse

logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s", level=logging.INFO)
log = logging.getLogger("wa-audio-sticker-bot")

WHATSAPP_TOKEN = os.environ.get("WHATSAPP_TOKEN", "")
PHONE_NUMBER_ID = os.environ.get("PHONE_NUMBER_ID", "")
APP_SECRET = os.environ.get("APP_SECRET", "")
VERIFY_TOKEN = os.environ.get("VERIFY_TOKEN", "")
BOT_NAME = os.environ.get("BOT_NAME", "ستيكر صوتي")
MAX_SECONDS = float(os.environ.get("MAX_SECONDS", "30"))
# رقمك على واتساب بالكود الدولي من غير + (مثلاً 201012345678). أكتر من رقم: افصل بفاصلة
ADMIN_NUMBERS = {x for x in re.sub(r"[^\d,]", "", os.environ.get("ADMIN_NUMBERS", "")).split(",") if x}
DATA_DIR = Path(os.environ.get("DATA_DIR", Path(__file__).with_name("data")))
DB_PATH = DATA_DIR / "stickers.db"
FILES_DIR = DATA_DIR / "stickers"  # ملفات الستيكرات (.ogg)
GRAPH = f"https://graph.facebook.com/{os.environ.get('GRAPH_VERSION', 'v24.0')}"

MAX_TITLE = 40
MEDIA_TTL = 25 * 24 * 3600  # واتساب بيمسح الميديا المرفوعة بعد 30 يوم، فبنرفعها تاني قبلها
MISC_NAME = "📦 متنوع"
ALL_ID, ALL_NAME = -1, "⭐ كل الأقسام"
DEFAULT_PACKS = [
    "🎬 قفشات أفلام", "😂 ميمز مصرية", "😮 رياكشنات", "🐱 قطط", "⚽ كورة",
    "🔥 ترند تيك توك", "🎌 أنمي", "🎮 ألعاب وجيمنج", "💘 حب ورومانسية", "🤣 ضحك وكوميديا",
    "🌙 رمضان وأعياد", "🕌 ديني", "📺 مسلسلات مصرية", "🎙 برامج وإعلام",
]
TIME_RE = re.compile(r"^\s*([\d:.]+)\s*-\s*([\d:.]+)\s*$")

app = FastAPI()
_seen: OrderedDict[str, None] = OrderedDict()  # Meta ممكن تبعت نفس الرسالة أكتر من مرة


# ======================= قاعدة البيانات =======================
def db() -> sqlite3.Connection:
    FILES_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS packs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS stickers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL DEFAULT '',
            wa_id TEXT NOT NULL,
            creator TEXT NOT NULL DEFAULT '',
            pack_id INTEGER NOT NULL DEFAULT 0,
            media_id TEXT,
            media_at REAL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS pending (wa_id TEXT PRIMARY KEY, media_id TEXT NOT NULL, caption TEXT);
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
        """
    )
    if not conn.execute("SELECT 1 FROM meta WHERE key = 'seeded'").fetchone():
        conn.executemany("INSERT OR IGNORE INTO packs (name) VALUES (?)", [(n,) for n in DEFAULT_PACKS])
        conn.execute("INSERT INTO meta (key, value) VALUES ('seeded', '1')")
        conn.commit()
    return conn


def q_all(sql, args=()):
    with db() as c:
        return c.execute(sql, args).fetchall()


def q_one(sql, args=()):
    with db() as c:
        return c.execute(sql, args).fetchone()


def q_exec(sql, args=()) -> int:
    with db() as c:
        return c.execute(sql, args).lastrowid


def plain(name: str) -> str:
    return re.sub(r"^[^\w]+", "", name).strip()


def label(name: str) -> str:
    return name if plain(name) != name else f"📦 {name}"


def list_packs():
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


def find_pack(name: str):
    for row in q_all("SELECT * FROM packs"):
        if name in (row["name"], plain(row["name"])) or plain(name) == plain(row["name"]):
            return row
    return None


def pack_stickers(pid: int, offset: int, limit: int):
    where, args = ("", ()) if pid == ALL_ID else ("WHERE pack_id = ?", (pid,))
    total = q_one(f"SELECT COUNT(*) FROM stickers {where}", args)[0]
    rows = q_all(f"SELECT * FROM stickers {where} ORDER BY id DESC LIMIT ? OFFSET ?", (*args, limit, offset))
    return rows, total


def get_sticker(sid: int):
    return q_one("SELECT * FROM stickers WHERE id = ?", (sid,))


def sticker_file(sid: int) -> Path:
    return FILES_DIR / f"{sid}.ogg"


def display_title(row) -> str:
    return row["title"] or f"ستيكر #{row['id']}"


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


async def to_voice(src: Path, dst: Path, rng) -> None:
    cut = ["-ss", str(rng[0]), "-t", str(min(rng[1] - rng[0], MAX_SECONDS))] if rng else ["-t", str(MAX_SECONDS)]
    # OGG + Opus + mono = الصيغة اللي واتساب بيعرضها كرسالة صوتية
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *cut, "-i", str(src),
        "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "64k",
        "-application", "voip", str(dst),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    _, err = await proc.communicate()
    if proc.returncode != 0 or not dst.exists() or dst.stat().st_size == 0:
        raise RuntimeError(err.decode(errors="ignore")[-300:] or "no audio")


# ======================= WhatsApp API =======================
def _auth() -> dict:
    return {"Authorization": f"Bearer {WHATSAPP_TOKEN}"}


def cut(text: str, n: int) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"


class WA:
    """إرسال الرسايل لشخص واحد."""

    def __init__(self, client: httpx.AsyncClient, to: str):
        self.client, self.to = client, to

    async def send(self, payload: dict) -> dict:
        r = await self.client.post(f"{GRAPH}/{PHONE_NUMBER_ID}/messages", headers=_auth(),
                                   json={"messaging_product": "whatsapp", "to": self.to, **payload})
        if r.is_error:
            log.error("send failed: %s %s", r.status_code, r.text)
        r.raise_for_status()
        return r.json()

    async def text(self, body: str) -> None:
        await self.send({"type": "text", "text": {"body": body}})

    async def buttons(self, body: str, btns: list[tuple[str, str]]) -> None:
        """لحد 3 أزرار (العنوان لحد 20 حرف)"""
        await self.send({"type": "interactive", "interactive": {
            "type": "button", "body": {"text": body},
            "action": {"buttons": [
                {"type": "reply", "reply": {"id": i, "title": cut(t, 20)}} for i, t in btns[:3]
            ]},
        }})

    async def list(self, body: str, button: str, rows: list[tuple[str, str, str]]) -> None:
        """قايمة لحد 10 اختيارات (العنوان لحد 24 حرف، الوصف لحد 72)"""
        await self.send({"type": "interactive", "interactive": {
            "type": "list", "body": {"text": body},
            "action": {"button": cut(button, 20), "sections": [{"title": cut(BOT_NAME, 24), "rows": [
                {"id": i, "title": cut(t, 24), **({"description": cut(d, 72)} if d else {})}
                for i, t, d in rows[:10]
            ]}]},
        }})

    async def voice(self, media_id: str) -> None:
        await self.send({"type": "audio", "audio": {"id": media_id, "voice": True}})


async def download_media(client, media_id: str, dst: Path) -> None:
    r = await client.get(f"{GRAPH}/{media_id}", headers=_auth())
    r.raise_for_status()
    async with client.stream("GET", r.json()["url"], headers=_auth()) as resp:
        resp.raise_for_status()
        with dst.open("wb") as f:
            async for chunk in resp.aiter_bytes():
                f.write(chunk)


async def upload_media(client, path: Path) -> str:
    with path.open("rb") as f:
        r = await client.post(
            f"{GRAPH}/{PHONE_NUMBER_ID}/media", headers=_auth(),
            data={"messaging_product": "whatsapp", "type": "audio/ogg"},
            files={"file": (path.name, f, "audio/ogg")},
        )
    r.raise_for_status()
    return r.json()["id"]


async def sticker_media_id(client, row) -> str:
    """الـ media id بتاع الستيكر، ولو قرّب يخلص نرفع الملف تاني."""
    if row["media_id"] and row["media_at"] and time.time() - row["media_at"] < MEDIA_TTL:
        return row["media_id"]
    mid = await upload_media(client, sticker_file(row["id"]))
    q_exec("UPDATE stickers SET media_id = ?, media_at = ? WHERE id = ?", (mid, time.time(), row["id"]))
    return mid


# ======================= الشاشات =======================
PER_PAGE = 7  # 7 اختيارات + السابق + التالي + رجوع = 10 (حد واتساب)


def paged_rows(items: list[tuple[str, str, str]], page: int, nav_id: str, back: tuple[str, str, str]):
    """يقسم الاختيارات صفحات. nav_id فيه {} مكان رقم الصفحة."""
    pages = max(1, (len(items) + PER_PAGE - 1) // PER_PAGE)
    page = min(max(page, 0), pages - 1)
    rows = items[page * PER_PAGE:(page + 1) * PER_PAGE]
    if page > 0:
        rows.append((nav_id.format(page - 1), "⬅️ السابق", f"صفحة {page} من {pages}"))
    if page < pages - 1:
        rows.append((nav_id.format(page + 1), "➡️ المزيد", f"صفحة {page + 2} من {pages}"))
    rows.append(back)
    return rows, page, pages


HOME_ROW = ("home", "🏠 القائمة الرئيسية", "")


async def show_welcome(wa: WA, name: str) -> None:
    await wa.buttons(
        f"أهلاً بيك يا *{name}* في *{BOT_NAME}* 🎧✨\n\n"
        "هنا بتحوّل أي فيديو لـ *ستيكر صوتي* في ثواني،\n"
        "تحفظه وتبعته لصحابك 😎\n\n"
        "وكمان تقدر تتفرج على باكجات الستيكرات اللي الناس عملتها وتحمّل اللي يعجبك 🔥\n\n"
        "اختار من تحت 👇",
        [("gal", "🎧 معرض الستيكرات"), ("new", "🎬 إنشاء ستيكر")],
    )


async def show_create(wa: WA) -> None:
    await wa.buttons(
        "🎬 *يلا نعمل ستيكر!*\n\n"
        "ابعتلي الفيديو دلوقتي 🎥\n\n"
        "✂️ *عايز جزء معين بس؟* قصّ الفيديو من واتساب نفسه قبل ما تبعته:\n"
        "اختار الفيديو ← هيظهرلك شريط فوق ← اسحب أطرافه للجزء اللي عايزه ← ابعت.\n"
        "أو اكتب الوقت مع الفيديو، مثلاً: 0:05-0:12\n\n"
        "✍️ عايز تسميه؟ اكتب الاسم مع الفيديو (الكابشن)\n"
        f"⏱ أقصى مدة: {int(MAX_SECONDS)} ثانية\n\n"
        "📦 بعد ما تبعته هتختار الباكج، والستيكر هيتنشر في المعرض ويوصلك على طول.",
        [("home", "🏠 القائمة الرئيسية")],
    )


async def show_choose_pack(wa: WA, page: int = 0) -> None:
    packs = [p for p in list_packs() if p["id"] != 0]
    items = [(f"go:{p['id']}", label(p["name"]), "") for p in packs]
    rows, page, pages = paged_rows(items, page, "gop:{}", ("cancel", "❌ إلغاء", "مش عايز أعمل الستيكر ده"))
    await wa.list("📦 *اختار الباكج* اللي الستيكر بتاعك هينزل فيه 👇", "📦 اختار الباكج", rows)


async def show_gallery(wa: WA, page: int = 0) -> None:
    packs = list_packs()
    total = sum(p["n"] for p in packs)
    if not total:
        await wa.buttons("المعرض فاضي لسه 🙈\nاعمل أول ستيكر وتبقى انت الأول!",
                         [("new", "🎬 إنشاء ستيكر"), ("home", "🏠 القائمة الرئيسية")])
        return
    items = [(f"pk:{ALL_ID}:0", ALL_NAME, f"{total} ستيكر")]
    items += [(f"pk:{p['id']}:0", label(p["name"]), f"{p['n']} ستيكر") for p in packs]
    rows, page, pages = paged_rows(items, page, "gal:{}", HOME_ROW)
    await wa.list(f"🎧 *معرض الستيكرات*\n{total} ستيكر\n\nاختار القسم 👇", "🎧 الأقسام", rows)


async def show_pack(wa: WA, pid: int, page: int, is_admin: bool) -> None:
    name = pack_name(pid)
    if name is None:
        await show_gallery(wa)
        return
    _, total = pack_stickers(pid, 0, 1)
    if total == 0:
        await wa.buttons(f"*{label(name)}*\n\nالقسم ده فاضي لسه 🙈\nاعمل ستيكر وابقى أول واحد فيه!",
                         [("new", "🎬 إنشاء ستيكر"), ("gal", "🎧 كل الأقسام")])
        return
    pages = (total + PER_PAGE - 1) // PER_PAGE
    page = min(max(page, 0), pages - 1)
    rows_db, _ = pack_stickers(pid, page * PER_PAGE, PER_PAGE)
    items = []
    for r in rows_db:
        desc = label(pack_name(r["pack_id"]) or MISC_NAME) if pid == ALL_ID else ""
        if is_admin:
            desc = (desc + " • " if desc else "") + f"👤 {r['creator']} +{r['wa_id']}"
        items.append((f"get:{r['id']}", f"🎵 {display_title(r)}", desc))
    # الاختيارات بتاعة الصفحة دي بس + التنقل
    nav = []
    if page > 0:
        nav.append((f"pk:{pid}:{page - 1}", "⬅️ السابق", f"صفحة {page} من {pages}"))
    if page < pages - 1:
        nav.append((f"pk:{pid}:{page + 1}", "➡️ المزيد", f"صفحة {page + 2} من {pages}"))
    rows = items + nav + [("gal", "🎧 كل الأقسام", "")]
    await wa.list(f"*{label(name)}* ({total} ستيكر)\nصفحة {page + 1} من {pages}\n\nاختار الستيكر يتبعتلك 👇",
                  "🎵 الستيكرات", rows)


async def send_sticker(wa: WA, sid: int, user_wa: str, is_admin: bool) -> None:
    row = get_sticker(sid)
    if not row:
        await wa.text("الستيكر ده اتمسح 🙈")
        await show_gallery(wa)
        return
    await wa.voice(await sticker_media_id(wa.client, row))
    info = f"🎵 *{display_title(row)}*\n{label(pack_name(row['pack_id']) or MISC_NAME)}"
    if is_admin:
        info += f"\n👤 {row['creator']} (+{row['wa_id']})"
    btns = [(f"pk:{row['pack_id']}:0", "🔙 رجوع للقسم"), ("gal", "🎧 كل الأقسام")]
    if row["wa_id"] == user_wa or is_admin:
        btns.append((f"del:{sid}", "🗑 امسحه"))
    await wa.buttons(info + "\n\nاعمله Forward لأي حد ✅", btns)


async def publish(wa: WA, user_wa: str, creator: str, pid: int) -> None:
    """يحوّل الفيديو المستني، ينشره في الباكج، وبعدين يبعت الستيكر."""
    pending = q_one("SELECT * FROM pending WHERE wa_id = ?", (user_wa,))
    if not pending:
        await wa.text("ابعت الفيديو الأول 🎬")
        return
    q_exec("DELETE FROM pending WHERE wa_id = ?", (user_wa,))
    name = pack_name(pid) or MISC_NAME
    await wa.text(f"⏳ بحوّل وبنشر في *{label(name)}*...")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp) / "input", Path(tmp) / "sticker.ogg"
            await download_media(wa.client, pending["media_id"], src)
            rng = parse_range(pending["caption"])
            await to_voice(src, out, rng)
            title = "" if rng else " ".join((pending["caption"] or "").split())[:MAX_TITLE]
            sid = q_exec("INSERT INTO stickers (title, wa_id, creator, pack_id) VALUES (?, ?, ?, ?)",
                         (title, user_wa, creator, pid))
            shutil.copy(out, sticker_file(sid))
    except Exception:  # noqa: BLE001
        log.exception("conversion failed")
        await wa.text("حصلت مشكلة ❌ اتأكد إن الفيديو فيه صوت وجرب تاني.")
        return
    # اتنشر خلاص ← نبعتله الستيكر
    row = get_sticker(sid)
    await wa.voice(await sticker_media_id(wa.client, row))
    await wa.buttons(
        f"🎧 ستيكرك الصوتي جاهز!\n📢 اتنشر في *{label(name)}* في المعرض\n\nاعمله Forward لأي حد ✅",
        [("new", "🎬 ستيكر تاني"), ("gal", "🎧 المعرض"), (f"del:{sid}", "🗑 امسحه")],
    )


DELETE_WORDS = ("امسح بياناتي", "امسح كل بياناتي", "delete my data")


def is_delete_request(text: str) -> bool:
    t = " ".join(text.lower().split())
    return any(w in t for w in DELETE_WORDS)


def delete_user_data(user_wa: str) -> int:
    """يمسح كل ستيكرات الشخص وملفاتها والفيديو المستني (سياسة الخصوصية)."""
    rows = q_all("SELECT id FROM stickers WHERE wa_id = ?", (user_wa,))
    for r in rows:
        sticker_file(r["id"]).unlink(missing_ok=True)
    with db() as c:
        c.execute("DELETE FROM stickers WHERE wa_id = ?", (user_wa,))
        c.execute("DELETE FROM pending WHERE wa_id = ?", (user_wa,))
    return len(rows)


# ======================= أوامر الأدمن =======================
async def admin_command(wa: WA, text: str) -> None:
    cmd, _, arg = text.partition(" ")
    cmd, arg = cmd.lower(), arg.strip()
    if cmd == "/addpack":
        names = [n.strip()[:MAX_TITLE] for n in arg.split(",") if n.strip()]
        if not names:
            await wa.text("اكتب اسم الباكج بعد الأمر، مثلاً:\n/addpack 🐶 كلاب\nأو أكتر من واحد:\n/addpack 🐶 كلاب, 🚗 عربيات")
            return
        done, skipped = [], []
        for n in names:
            if find_pack(n):
                skipped.append(n)
            else:
                q_exec("INSERT INTO packs (name) VALUES (?)", (n,))
                done.append(n)
        msg = ("✅ اتضاف: " + "، ".join(done)) if done else ""
        if skipped:
            msg += ("\n" if msg else "") + "⚠️ موجود قبل كده: " + "، ".join(skipped)
        await wa.text(msg)
    elif cmd == "/delpack":
        row = find_pack(arg) if arg else None
        if not row:
            await wa.text("اكتب اسم الباكج، مثلاً:\n/delpack قطط\n\nشوف الأسامي بـ /packs")
            return
        with db() as c:
            c.execute("UPDATE stickers SET pack_id = 0 WHERE pack_id = ?", (row["id"],))
            c.execute("DELETE FROM packs WHERE id = ?", (row["id"],))
        await wa.text(f"🗑 اتمسح «{row['name']}»، والستيكرات اللي فيه اتنقلت لـ «{MISC_NAME}».")
    elif cmd == "/renamepack":
        old, sep, new = arg.partition("=")
        row = find_pack(old.strip()) if sep and old.strip() and new.strip() else None
        if not row:
            await wa.text("اكتبها كده:\n/renamepack قطط = 🐱 قطط وحيوانات")
            return
        if find_pack(new.strip()):
            await wa.text("⚠️ فيه باكج بالاسم الجديد ده أصلاً.")
            return
        q_exec("UPDATE packs SET name = ? WHERE id = ?", (new.strip()[:MAX_TITLE], row["id"]))
        await wa.text(f"✅ «{row['name']}» بقى اسمه «{new.strip()}»")
    else:  # /packs
        lines = [f"{label(p['name'])} — {p['n']}" for p in list_packs()] or ["مافيش باكجات."]
        await wa.text("\n".join(lines) + "\n\nأوامر الأدمن:\n/addpack اسم (أو كذا اسم بفاصلة)\n"
                      "/delpack اسم\n/renamepack القديم = الجديد")


# ======================= استقبال الرسايل =======================
async def handle_message(msg: dict, contact_name: str) -> None:
    user_wa = msg["from"]
    is_admin = user_wa in ADMIN_NUMBERS
    name = contact_name or "صاحبي"
    mtype = msg.get("type")
    async with httpx.AsyncClient(timeout=120) as client:
        wa = WA(client, user_wa)
        try:
            if mtype in ("video", "document", "audio"):
                media = msg[mtype]
                if mtype == "document" and not str(media.get("mime_type", "")).startswith(("video/", "audio/")):
                    await wa.text("ابعتلي *فيديو* علشان أعملهولك ستيكر 🎬")
                    return
                with db() as c:
                    c.execute("INSERT OR REPLACE INTO pending (wa_id, media_id, caption) VALUES (?, ?, ?)",
                              (user_wa, media["id"], media.get("caption")))
                if any(p["id"] != 0 for p in list_packs()):
                    await show_choose_pack(wa)
                else:
                    await publish(wa, user_wa, name, 0)

            elif mtype == "interactive":
                inter = msg["interactive"]
                choice = (inter.get("button_reply") or inter.get("list_reply") or {}).get("id", "")
                await on_choice(wa, choice, user_wa, name, is_admin)

            elif mtype == "text":
                text = msg["text"]["body"].strip()
                if is_delete_request(text):
                    n = delete_user_data(user_wa)
                    await wa.text(f"🗑 اتمسحت كل بياناتك: {n} ستيكر، وأي فيديو كان مستني.\n"
                                  "ولو بعتلنا تاني هنعتبرك مستخدم جديد 👋")
                elif is_admin and text.split(" ")[0].lower() in ("/addpack", "/delpack", "/renamepack", "/packs"):
                    await admin_command(wa, text)
                else:
                    await show_welcome(wa, name)

            else:
                await show_welcome(wa, name)
        except Exception:  # noqa: BLE001
            log.exception("handling failed")


async def on_choice(wa: WA, choice: str, user_wa: str, name: str, is_admin: bool) -> None:
    action, *args = choice.split(":")
    nums = [int(a) for a in args if re.fullmatch(r"-?\d+", a)]
    if action == "home":
        await show_welcome(wa, name)
    elif action == "new":
        await show_create(wa)
    elif action == "gal":
        await show_gallery(wa, nums[0] if nums else 0)
    elif action == "pk":
        await show_pack(wa, nums[0], nums[1] if len(nums) > 1 else 0, is_admin)
    elif action == "get":
        await send_sticker(wa, nums[0], user_wa, is_admin)
    elif action == "gop":
        await show_choose_pack(wa, nums[0])
    elif action == "go":
        if pack_name(nums[0]) is None:
            await wa.text("الباكج ده اتمسح، اختار غيره 🙏")
            await show_choose_pack(wa)
        else:
            await publish(wa, user_wa, name, nums[0])
    elif action == "cancel":
        q_exec("DELETE FROM pending WHERE wa_id = ?", (user_wa,))
        await wa.text("تمام، اتلغى ✅")
        await show_welcome(wa, name)
    elif action == "del":
        row = get_sticker(nums[0])
        if not row:
            await wa.text("اتمسح خلاص ✅")
        elif row["wa_id"] != user_wa and not is_admin:
            await wa.text("مش انت اللي عامل الستيكر ده ❌")
        else:
            q_exec("DELETE FROM stickers WHERE id = ?", (row["id"],))
            sticker_file(row["id"]).unlink(missing_ok=True)
            await wa.buttons("🗑 اتمسح من المعرض ✅", [("gal", "🎧 المعرض"), ("home", "🏠 القائمة الرئيسية")])
    else:
        await show_welcome(wa, name)


# ======================= Webhook =======================
@app.get("/webhook")
async def verify(request: Request):
    p = request.query_params
    if p.get("hub.mode") == "subscribe" and VERIFY_TOKEN and p.get("hub.verify_token") == VERIFY_TOKEN:
        return PlainTextResponse(p.get("hub.challenge", ""))
    raise HTTPException(403)


@app.post("/webhook")
async def webhook(request: Request, background: BackgroundTasks):
    body = await request.body()
    if APP_SECRET:
        expected = "sha256=" + hmac.new(APP_SECRET.encode(), body, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, request.headers.get("X-Hub-Signature-256", "")):
            raise HTTPException(403)

    data = await request.json()
    for entry in data.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            names = {c.get("wa_id"): c.get("profile", {}).get("name", "") for c in value.get("contacts", [])}
            for msg in value.get("messages", []):
                mid = msg.get("id")
                if mid in _seen:
                    continue
                _seen[mid] = None
                if len(_seen) > 1000:
                    _seen.popitem(last=False)
                background.add_task(handle_message, msg, names.get(msg.get("from"), ""))
    return {"ok": True}  # لازم نرد بسرعة وإلا Meta تعيد الإرسال


@app.get("/")
async def health():
    return {"status": "running"}


if __name__ == "__main__":
    import uvicorn

    missing = [k for k in ("WHATSAPP_TOKEN", "PHONE_NUMBER_ID", "VERIFY_TOKEN") if not os.environ.get(k)]
    if missing:
        raise SystemExit("ناقص متغيرات: " + ", ".join(missing) + "  (بص على .env.example)")
    if not APP_SECRET:
        log.warning("APP_SECRET مش متحدد: مش هيتم التأكد إن الرسايل جاية من Meta")
    if not ADMIN_NUMBERS:
        log.warning("ADMIN_NUMBERS مش متحدد: مش هتقدر تدير الباكجات ولا تشوف مين عمل الستيكرات")
    db().close()
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
