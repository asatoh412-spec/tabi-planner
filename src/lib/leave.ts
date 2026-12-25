import { useEffect } from 'react'

/** 開いている画面に、保存していない変更があるか */
let changed = false

/** 保存ボタンのある画面で、今の入力が保存してあるものと違うかを知らせる。閉じる・読み込み直すときは、ブラウザーの確認を出す */
export function useUnsaved(v: boolean) {
  useEffect(() => {
    changed = v
    if (!v) return
    const f = (e: BeforeUnloadEvent) => { if (changed) e.preventDefault() }
    addEventListener('beforeunload', f)
    return () => { changed = false; removeEventListener('beforeunload', f) }
  }, [v])
}

/** 画面を離れてよいか。変えた入力があるときだけ聞く */
export function canLeave() {
  if (changed && !confirm('保存していない変更があります。保存しないで移りますか？')) return false
  changed = false
  return true
}
