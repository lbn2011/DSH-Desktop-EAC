#!/usr/bin/env bash
# t186 — 负对照：在与插件同构的 spawn 形态下（stdio 三条全管道、stdin 立即 EOF、
# 宿主一次 hello 都不发），Qt 应用是否仍然把首窗映射出来。
# 这不是 Windows 上的 SW_HIDE/nsExec，不能替代 Windows 侧对照；它只能证明
# 「首窗是否依赖宿主握手 / 是否被管道化 stdio 压住」这一层与平台无关的逻辑。
set -u
APP="$1"
export DISPLAY=:99
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/tmp/t186-xvfb.log 2>&1 &
XPID=$!
sleep 2
QT_QPA_PLATFORM=xcb "$APP" </dev/null >/tmp/t186-app.out 2>/tmp/t186-app.err &
APID=$!
sleep 5
echo "== app alive after 5 s =="
kill -0 "$APID" 2>/dev/null && echo yes || echo no
echo "== top-level windows (xwininfo -root -tree) =="
xwininfo -root -tree | sed -n '1,20p'
WIN=$(xwininfo -root -tree | awk '/1280x800/ {print $1; exit}')
echo "== map state of the app window ($WIN) =="
[ -n "$WIN" ] && xwininfo -id "$WIN" | grep -E "Map State|Width|Height|Override Redirect"
echo "== stdout (protocol frames the app emitted with no host at all) =="
sed -n '1,3p' /tmp/t186-app.out
echo "== stderr (first 3 lines) =="
sed -n '1,3p' /tmp/t186-app.err
kill "$APID" 2>/dev/null; sleep 1; kill "$XPID" 2>/dev/null; wait 2>/dev/null
