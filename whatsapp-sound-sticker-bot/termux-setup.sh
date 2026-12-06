#!/data/data/com.termux/files/usr/bin/bash
# تشغيل بوت ستيكر الصوت على موبايل أندرويد بدل اللاب (في تطبيق Termux).
# الصق السطر ده في Termux، وهو بيسطّب كل حاجة. وهو نفسه اللي بيحدّث البوت بعد كده:
#   curl -fsSL https://raw.githubusercontent.com/mohamedahmedgalal11/A-For-Arduino/claude/telegram-video-to-audio-sticker-zo58r7/whatsapp-sound-sticker-bot/termux-setup.sh | bash
# بعد كده علشان تشغّل البوت: افتح Termux واكتب  bot
set -e
REPO=https://github.com/mohamedahmedgalal11/A-For-Arduino
BRANCH=claude/telegram-video-to-audio-sticker-zo58r7
DIR="$HOME/meedo-bot"

echo "📦 بسطّب Node.js و ffmpeg... ممكن ياخد كام دقيقة"
pkg update -y -o Dpkg::Options::=--force-confnew
pkg install -y -o Dpkg::Options::=--force-confnew nodejs-lts ffmpeg curl unzip

echo "⬇️ بنزّل البوت..."
tmp=$(mktemp -d)
curl -fsSL "$REPO/archive/refs/heads/$BRANCH.zip" -o "$tmp/bot.zip"
unzip -q "$tmp/bot.zip" -d "$tmp"
mkdir -p "$DIR"
# بيحدّث ملفات البوت بس: الإعدادات (.env) والمعرض (data) وتسجيل الدخول (auth) بيفضلوا زي ما هما
cp -r "$tmp"/*/whatsapp-sound-sticker-bot/. "$DIR/"
rm -rf "$tmp"
cd "$DIR"
npm install --omit=dev --no-audit --no-fund

if [ ! -f .env ]; then
  cp .env.example .env
  echo
  read -r -p "📞 رقمك انت (الأدمن) بالكود الدولي، ولو ليك رقم lid اكتبه بعده بفاصلة: " ADMIN < /dev/tty
  read -r -p "🤖 رقم البوت بالكود الدولي: " PAIR < /dev/tty
  ADMIN=$(printf '%s' "$ADMIN" | tr -cd '0-9,')
  PAIR=$(printf '%s' "$PAIR" | tr -cd '0-9')
  sed -i "s/^ADMIN_NUMBERS=.*/ADMIN_NUMBERS=$ADMIN/; s/^PAIR_NUMBER=.*/PAIR_NUMBER=$PAIR/" .env
fi

# أمر bot: يقفل البوت لو شغال، ويشغّله من جديد
cat > "$PREFIX/bin/bot" <<SCRIPT
#!/data/data/com.termux/files/usr/bin/bash
cd "$DIR" || exit 1
if [ -f bot.pid ] && grep -q bot.js "/proc/\$(cat bot.pid)/cmdline" 2>/dev/null; then kill "\$(cat bot.pid)"; sleep 1; fi
termux-wake-lock 2>/dev/null || true
exec node --env-file-if-exists=.env bot.js "\$@"
SCRIPT
chmod +x "$PREFIX/bin/bot"

# لو منزّل تطبيق Termux:Boot، البوت بيشتغل لوحده لما الموبايل يفتح
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/meedo-bot" <<SCRIPT
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
cd "$DIR" && exec node --env-file-if-exists=.env bot.js >> bot.log 2>&1
SCRIPT
chmod +x "$HOME/.termux/boot/meedo-bot"

echo
echo "✅ خلصنا! علشان تشغّل البوت اكتب:  bot"
