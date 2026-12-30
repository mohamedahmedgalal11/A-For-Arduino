#!/bin/bash
# one.sh <name>: one test with its own gallery, so that a list of names can run side by side
cd "$(dirname "${BASH_SOURCE[0]}")"; . ./fixtures.sh
case $1 in
people) ./run.sh new people "$P";; restart) ./run.sh new restart "$Q4" "$RX";;
 unpatched) ./run-unpatched.sh new unpatched '[["a",2,"01"],["a",2,"01"],["a",2,"01"]]';;
 back) SPEED=61440 ./run.sh new back "$(python3 -c "import json; print(json.dumps([['a',2,'01',{'real':True}] for _ in range(12)]))")";;

 gallery) ./run.sh new gallery "$G";; v31) LIMIT=200 ./run.sh new v31 "$J";; admin) ./run.sh new admin "$A" "$AX";; silence) ./run.sh new silence "$Q";; shapes) ./run.sh new shapes "$SH";;
 wizard) ./run.sh new wizard "$WZ" "$WX";; diagnose) ./run.sh new diagnose "$Q4";; fail) ./run.sh new fail "$F";; big) ./run.sh new big "$BIG";;
esac
