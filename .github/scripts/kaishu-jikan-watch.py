#!/usr/bin/env python3
"""自動改修の時刻の見張り（GitHub Actions 用）。取り消すコミットを選ぶ。

決まり（あき 2026-12-21）：自作アプリの「日曜の改修」は日本時間の日曜 06:00〜13:45 だけ。
目的：日曜 14:00 に戻る週の利用枠の、余りだけを使うため。
.claude/hooks/kaishu-jikan-gate.py と同じものだけを対象にする。
  (1) メッセージが「[自動改修]」で始まり、コミットした時刻がその時間の外のコミット
  (2) その時間の外に push された auto-improve ブランチの新しいコミット（全部）
それ以外は何もしない。

使い方：kaishu-jikan-watch.py <ブランチ名> <push の時刻（unix 秒）> <コミットの SHA>...
取り消すコミットの SHA を、新しいものから順に1行ずつ出す（git revert をこの順で行う）。
試すとき：環境変数ではなく引数で時刻を渡すので、本番は push の実際の時刻を使う。
"""
import subprocess
import sys
from datetime import datetime, timedelta, timezone

JST = timezone(timedelta(hours=9))
TAG = "[自動改修]"
BRANCH = "auto-improve"


def in_window(t):
    t = t.astimezone(JST)
    if t.weekday() != 6:
        return False
    hm = t.hour * 60 + t.minute
    return 6 * 60 <= hm <= 13 * 60 + 45


def info(sha):
    out = subprocess.run(["git", "show", "-s", "--format=%ct%n%s", sha],
                         capture_output=True, text=True, check=True).stdout
    ct, subject = out.split("\n", 1)
    return datetime.fromtimestamp(int(ct), JST), subject.strip()


def main():
    branch, pushed_at, shas = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
    pushed = datetime.fromtimestamp(pushed_at, JST)
    out = []
    for sha in shas:  # 古い順で渡される
        ct, subject = info(sha)
        if branch == BRANCH and not in_window(pushed):
            why = f"auto-improve への push（{pushed:%m/%d %a %H:%M} JST）"
        elif subject.startswith(TAG) and not in_window(ct):
            why = f"[自動改修] のコミット（{ct:%m/%d %a %H:%M} JST にコミット）"
        else:
            continue
        print(f"::error::時間外のため取り消します：{sha[:7]} {subject} ／ {why}", file=sys.stderr)
        out.append(sha)
    for sha in reversed(out):
        print(sha)


if __name__ == "__main__":
    main()
