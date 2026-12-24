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

# その日だけの例外（日付で自動的に切れる。過ぎたあとは何も許さないので、消さなくても害はない）
#   2026-12-24（木）だけ、23:59 まで許す（改修は 23:45 で終える）。根拠（あき、2026-12-24）：
#   10:40「今日までの使用トークンリセットが配布された。日曜に行う改修とは別に、
#          今日も残りのトークンを迅速に使い切るように作業を開始して。」
#   10:42「23時を目安に毎回のリセットを行うこととする。」
#   22:44「できる限りまだ動かしてほしい。日本時間で23:45には改修作業を終了として。」
#   2026-12-25（金）0:00〜12-27（日）13:45 も許す。週の利用枠が 12/25 未明に戻り、日曜 14:00 までに使い切るため。根拠（あき、2026-12-25）：
#   01:07「リセットした。次は日曜日までに使い切らないとな。次は6時にセッションリセットだから使い切っちゃってほしい。」
#   01:08「1,2回セッション上限に達したところで週間上限まではまだまだあるし、日曜日から回したら確実に余るしな。」
EXTRA = [
    (datetime(2026, 12, 24, 0, 0, tzinfo=JST), datetime(2026, 12, 24, 23, 59, 59, tzinfo=JST)),
    (datetime(2026, 12, 25, 0, 0, tzinfo=JST), datetime(2026, 12, 27, 13, 45, 59, tzinfo=JST)),
]


def in_window(t):
    t = t.astimezone(JST)
    if any(start <= t <= end for start, end in EXTRA):
        return True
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
