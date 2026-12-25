import { useEffect, useRef, useState } from 'react'

/** 戻る・進むで to 番に来たとき、実際に出す画面の番号。出せない画面は飛ばす。前に出せる画面が無ければ最初の画面、先に無ければ今の画面 */
export function land<V>(stack: V[], at: number, to: number, ok: (v: V, back: boolean) => boolean): number {
  if (to < at) { for (let i = to; i > 0; i--) if (stack[i] !== undefined && ok(stack[i], true)) return i; return 0 }
  for (let i = to; i < stack.length; i++) if (ok(stack[i], false)) return i
  return at
}

let started = false // 開発時は effect が2回動くので、最初の1回だけにする

/**
 * 画面の移り変わりを、ブラウザーの履歴（スマホの「戻る」）に合わせる。履歴には何番目の画面かだけを入れ、URL は変えない。画面の中身はここに持つ。
 * ok は、戻る・進むで出してよい画面か。leave は、今の画面を離れてよいか（保存していない変更の確認）。画面の中のボタンは、呼ぶ側で確かめる
 */
export function useNav<V>(first: () => V, ok: (v: V, back: boolean) => boolean, leave: () => boolean) {
  const [view, setView] = useState(first)
  const [n] = useState(() => ({ stack: [view], at: 0, moving: false, late: [] as (() => void)[] }))
  const latest = useRef({ ok, leave })
  latest.current = { ok, leave }
  const [nav] = useState(() => {
    const move = (d: number) => { if (d) { n.moving = true; history.go(d) } /* go(0) は読み込み直しになる */ }
    const show = (i: number) => { n.at = i; setView(n.stack[i]) }
    return {
      n, move, show,
      /** 次の画面へ進む */
      push(v: V) {
        n.stack = [...n.stack.slice(0, n.at + 1), v]
        show(n.at + 1)
        const at = n.at, add = () => history.pushState({ tabi: at }, '')
        if (n.moving) n.late.push(add); else add() // 履歴を戻っている途中なら、戻り終わってから足す
      },
      /** 今の画面を置き換える（戻っても、前の中身には戻らない） */
      replace(v: V) { n.stack[n.at] = v; setView(v) },
      /** 前に通った画面のうち、合うものへ戻る。無ければ false */
      backTo(f: (v: V) => boolean) {
        for (let i = n.at - 1; i >= 0; i--) if (f(n.stack[i])) { const d = i - n.at; show(i); move(d); return true }
        return false
      },
    }
  })
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const to: number = e.state?.tabi ?? 0
      n.moving = false
      if (n.late.length) { n.late.splice(0).forEach(f => f()); return }
      if (to === n.at) return // 画面の中のボタンで戻った分は、もう画面を変えてある
      // 欄を離れたときに保存するもの（県のメモなど）を残す。端末の「戻る」では、欄を離れた扱いにならない
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      const i = land(n.stack, n.at, to, latest.current.ok)
      if (i === n.at || !latest.current.leave()) { nav.move(n.at - to); return } // 離れないなら、履歴も元の位置に戻す
      nav.show(i)
      nav.move(i - to)
    }
    addEventListener('popstate', onPop)
    if (!started) {
      started = true
      history.scrollRestoration = 'manual' // 戻ったあとにブラウザーが前の位置へ動かすと、上に出した知らせが見えなくなる
      // 読み込み直すと画面の中身は残らず、最初の画面から始まる。履歴も最初の位置に戻す（残すと、何度戻っても画面が変わらない）
      if (history.state?.tabi > 0) nav.move(-history.state.tabi)
      else history.replaceState({ tabi: 0 }, '')
    }
    return () => removeEventListener('popstate', onPop)
  }, [n, nav])
  return { view, push: nav.push, replace: nav.replace, backTo: nav.backTo }
}

/** ページごと入れ替える前に、履歴を最初の画面の位置に戻す（残すと、入れ替えたあとに同じ一覧へ何度も戻る） */
export const rewind = () => new Promise<void>(ok => {
  const i = history.state?.tabi ?? 0
  if (!(i > 0)) return ok()
  addEventListener('popstate', () => ok(), { once: true })
  setTimeout(ok, 500)
  history.go(-i)
})
