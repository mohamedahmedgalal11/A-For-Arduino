#!/bin/bash
# run.sh <base|new|commit> <case> [fixture json] [extra json]: runs one scenario in its own copy of the bot
S=${S:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}; R=${R:-$(cd "$S/.." && pwd)}; T=$S/t24; D=$T/run/$1-$2
D=$T/run/$1-$2${TAG:+-$TAG}; O=$T/run/$1-$2${TAG:+-$TAG}.txt; rm -rf $D; mkdir -p $D
if [ $1 = new ]; then cp $R/whatsapp-sound-sticker-bot/*.js $R/whatsapp-sound-sticker-bot/package.json $D/
else git -C $R archive $([ $1 = base ] && echo HEAD || echo $1) whatsapp-sound-sticker-bot | tar x -C $D --strip-components=1; fi
ln -sfn $R/whatsapp-sound-sticker-bot/node_modules $D/node_modules; cp $T/h.mjs $T/phone.mjs $D/; cp $T/cases/$2.mjs $D/_t.mjs; cd $D
[ -n "$3" ] && { S=$S node $T/fixture.mjs $D "$3" "$4" || exit 9; find data -type f | sort | xargs sha256sum > before.sha; }
[ -n "$PRE" ] && eval "$PRE"
S=$S ADMIN_NUMBERS=10000000000001 ASK_WAIT_MS=${WAIT:-1200} timeout ${LIMIT:-100} node --experimental-test-module-mocks _t.mjs > $O 2>&1
echo "$1-$2 $TAG exit=$? ${SECONDS}s: $(grep -a 'NO PROBLEMS\|PROBLEMS:' $O | tail -1)"
