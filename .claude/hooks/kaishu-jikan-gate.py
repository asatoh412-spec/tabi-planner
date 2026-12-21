#!/usr/bin/env python3
"""自動改修の時刻の関所（Claude Code の PreToolUse フック、Bash 用）

決まり（あき 2026-12-21）：自作アプリの「日曜の改修」は、日本時間の日曜 06:00〜13:45 にだけ行う。
目的：日曜 14:00 に戻る週の利用枠の、余りだけを使うため。

この時間の外では、次の2つだけを止める（exit 2 で理由を返す）。
  (1) メッセージが「[自動改修]」で始まる git commit
  (2) auto-improve ブランチへの git push（--delete での後片付けは通す）
それ以外のコマンドはすべて通す（あきが頼んだ修正などは曜日を問わず要るため）。

試すとき：python3 kaishu-jikan-gate.py --now 2026-12-20T10:00 < 入力.json
（--now は手元の試し専用。settings.json からの呼び出しには付けないので、本番は必ず実際の時刻を使う）
依存：Python 3 の標準ライブラリだけ。
"""
import json
import re
import shlex
import subprocess
import sys
from datetime import datetime, timedelta, timezone

JST = timezone(timedelta(hours=9))  # Asia/Tokyo（夏時間なし）
TAG = "[自動改修]"
BRANCH = "auto-improve"


def now_jst(argv):
    if "--now" in argv:
        i = argv.index("--now")
        t = datetime.fromisoformat(argv[i + 1])
        return t.replace(tzinfo=JST) if t.tzinfo is None else t.astimezone(JST)
    return datetime.now(JST)


def in_window(t):
    # 日曜（weekday()==6）の 06:00:00〜13:45:59
    if t.weekday() != 6:
        return False
    hm = t.hour * 60 + t.minute
    return 6 * 60 <= hm <= 13 * 60 + 45


def split_segments(cmd):
    # && ; || | 改行 で区切った各コマンドを、語の並びにする
    parts = re.split(r"&&|\|\||;|\||\n", cmd)
    out = []
    for p in parts:
        try:
            words = shlex.split(p, posix=True)
        except ValueError:
            words = p.split()
        if words:
            out.append(words)
    return out


def git_sub(words):
    """git の語の並びなら (サブコマンド, 残り, -C の場所) を返す"""
    if "git" not in words:
        return None
    i = words.index("git") + 1
    cdir = None
    while i < len(words) and words[i].startswith("-"):
        if words[i] == "-C" and i + 1 < len(words):
            cdir = words[i + 1]
            i += 2
        elif words[i] == "-c" and i + 1 < len(words):
            i += 2
        else:
            i += 1
    if i >= len(words):
        return None
    return words[i], words[i + 1:], cdir


def commit_message_is_tagged(rest, raw_cmd, cwd):
    msgs = []
    i = 0
    while i < len(rest):
        w = rest[i]
        if w in ("-m", "--message") and i + 1 < len(rest):
            msgs.append(rest[i + 1]); i += 2; continue
        if w.startswith("--message="):
            msgs.append(w.split("=", 1)[1])
        elif w.startswith("-m") and len(w) > 2:
            msgs.append(w[2:])
        elif w in ("-F", "--file") and i + 1 < len(rest):
            # -F -（標準入力・ヒアドキュメント）は中身が読めないので None
            msgs.append(None if rest[i + 1] == "-" else read_file(rest[i + 1], cwd)); i += 2; continue
        elif w.startswith("--file="):
            msgs.append(read_file(w.split("=", 1)[1], cwd))
        i += 1
    if msgs and msgs[0] is not None:
        return msgs[0].lstrip().startswith(TAG)
    # ヒアドキュメントなどで渡したとき：コマンドの中にタグがあれば止める側に倒す
    return TAG in raw_cmd


def read_file(path, cwd):
    import os
    p = path if os.path.isabs(path) else os.path.join(cwd or ".", path)
    try:
        with open(p, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def current_branch(d):
    try:
        r = subprocess.run(["git", "-C", d, "symbolic-ref", "--short", "HEAD"],
                           capture_output=True, text=True, timeout=5)
        return r.stdout.strip()
    except Exception:
        return ""


def push_targets_branch(rest, cwd, cdir):
    if "--delete" in rest or "-d" in rest:
        return False
    args = [w for w in rest if not w.startswith("-")]
    refs = args[1:]  # 先頭はリモート名
    for r in refs:
        dst = r.split(":")[-1]
        if dst.lstrip("+") in (BRANCH, "refs/heads/" + BRANCH):
            return True
    if not refs:  # 引数なしの push：今のブランチを見る
        import os
        d = cdir if cdir and os.path.isabs(cdir) else os.path.join(cwd or ".", cdir or "")
        return current_branch(d) == BRANCH
    return False


def main():
    t = now_jst(sys.argv)
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0  # 読めない入力は止めない（関係ない作業を止めないため）
    if data.get("tool_name") != "Bash":
        return 0
    cmd = (data.get("tool_input") or {}).get("command") or ""
    cwd = data.get("cwd") or "."
    if "git" not in cmd or in_window(t):
        return 0
    for words in split_segments(cmd):
        g = git_sub(words)
        if not g:
            continue
        sub, rest, cdir = g
        hit = None
        if sub == "commit" and commit_message_is_tagged(rest, cmd, cwd):
            hit = "「[自動改修]」で始まるコミット"
        elif sub == "push" and push_targets_branch(rest, cwd, cdir):
            hit = "auto-improve ブランチへの push"
        if hit:
            print(
                f"止めました：{hit}は、日本時間の日曜 06:00〜13:45 だけの決まりです"
                f"（今は {t:%Y-%m-%d %a %H:%M} JST）。"
                "自作アプリの改修は、日曜 14:00 に戻る週の利用枠の余りを使うためのもので、"
                "この時間の外で行うと目的に反します（あき 2026-12-21）。"
                "改修の作業はここでやめ、作った変更は次の日曜の時間内に回してください。",
                file=sys.stderr,
            )
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
