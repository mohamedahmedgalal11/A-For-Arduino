"""
بوت واتساب (WhatsApp Cloud API الرسمي):
ابعتله فيديو → يرد عليك برسالة صوتية (Voice note) تقدر تعملها Forward لأي حد.

قص اختياري: اكتب في كابشن الفيديو مثلاً  0:05-0:12  أو  5-12
"""
import asyncio
import hashlib
import hmac
import logging
import os
import re
import tempfile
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
MAX_SECONDS = float(os.environ.get("MAX_SECONDS", "30"))
GRAPH = f"https://graph.facebook.com/{os.environ.get('GRAPH_VERSION', 'v24.0')}"

TIME_RE = re.compile(r"^\s*([\d:.]+)\s*-\s*([\d:.]+)\s*$")
HELP_TEXT = (
    "أهلاً 👋\n"
    "ابعتلي أي فيديو وأنا أحولهولك ستيكر صوتي 🎧\n\n"
    f"• الحد الأقصى: {int(MAX_SECONDS)} ثانية\n"
    "• عايز جزء معين؟ اكتب في كابشن الفيديو مثلاً: 0:05-0:12\n\n"
    "هرد عليك برسالة صوتية، اعملها Forward لأي حد ✅"
)

app = FastAPI()
_seen: OrderedDict[str, None] = OrderedDict()  # Meta ممكن تبعت نفس الرسالة أكتر من مرة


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


# ---------- WhatsApp API ----------
def _auth() -> dict:
    return {"Authorization": f"Bearer {WHATSAPP_TOKEN}"}


async def send(client: httpx.AsyncClient, payload: dict) -> None:
    r = await client.post(f"{GRAPH}/{PHONE_NUMBER_ID}/messages", headers=_auth(),
                          json={"messaging_product": "whatsapp", **payload})
    if r.is_error:
        log.error("send failed: %s %s", r.status_code, r.text)
    r.raise_for_status()


async def send_text(client, to: str, text: str) -> None:
    await send(client, {"to": to, "type": "text", "text": {"body": text}})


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


async def handle_message(msg: dict) -> None:
    sender = msg["from"]
    mtype = msg.get("type")
    async with httpx.AsyncClient(timeout=120) as client:
        media = msg.get(mtype) if mtype in ("video", "document", "audio") else None
        if mtype == "document" and not str(media.get("mime_type", "")).startswith(("video/", "audio/")):
            media = None
        if media is None:
            await send_text(client, sender, HELP_TEXT)
            return

        try:
            with tempfile.TemporaryDirectory() as tmp:
                tmp = Path(tmp)
                src, out = tmp / "input", tmp / "sticker.ogg"
                await download_media(client, media["id"], src)
                await to_voice(src, out, parse_range(media.get("caption")))
                audio_id = await upload_media(client, out)
            await send(client, {"to": sender, "type": "audio", "audio": {"id": audio_id, "voice": True}})
        except Exception:  # noqa: BLE001
            log.exception("conversion failed")
            await send_text(client, sender, "حصلت مشكلة ❌ اتأكد إن الفيديو فيه صوت وجرب تاني.")


# ---------- Webhook ----------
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
            for msg in change.get("value", {}).get("messages", []):
                mid = msg.get("id")
                if mid in _seen:
                    continue
                _seen[mid] = None
                if len(_seen) > 1000:
                    _seen.popitem(last=False)
                background.add_task(handle_message, msg)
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
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
