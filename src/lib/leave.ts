import { useEffect } from 'react'

/** 開いている画面に、保存していない変更があるか */
let changed = false
/** 読み込み直すと失われるものがあるか（保存している途中も含む） */
let fragile = false

/**
 * 保存ボタンのある画面で、今の入力が保存してあるものと違うかを知らせる。閉じる・読み込み直すときは、ブラウザーの確認を出す。
 * saving は保存している途中か（ほかの画面へ移っても保存は続くが、読み込み直すと途中で切れて残らない）
 */
export function useUnsaved(v: boolean, saving = false) {
  const risky = v || saving
  useEffect(() => {
    changed = v; fragile = risky
    if (!risky) return
    const f = (e: BeforeUnloadEvent) => { if (fragile) e.preventDefault() }
    addEventListener('beforeunload', f)
    return () => { changed = fragile = false; removeEventListener('beforeunload', f) }
  }, [v, risky])
}

/** 画面を離れてよいか。変えた入力があるときだけ聞く。reload は、アプリごと読み込み直すとき */
export function canLeave(reload = false) {
  if ((reload ? fragile : changed) && !confirm(changed ? '保存していない変更があります。保存しないで移りますか？' : '記録を保存しているところです。今読み込み直すと残りません。読み込み直しますか？')) return false
  changed = fragile = false
  return true
}
