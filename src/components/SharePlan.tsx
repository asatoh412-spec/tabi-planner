import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { fetchLive, peek } from '../lib/live'
import { nameless, planText } from '../lib/share'
import { jst } from '../lib/time'
import type { Plan, Trip } from '../types'

/** 予定を、アプリを使っていない同行者に渡す。文を作って見せ、端末の共有の画面かコピーで渡す（アプリからはどこにも送らない） */
export default function SharePlan({ trip, plan, di, today, busy, onClose }: { trip: Trip; plan: Plan; di: number; /** 旅の当日か */ today: boolean; busy: boolean; onClose: () => void }) {
  const [one, setOne] = useState(today && plan.days.length > 1) // 旅の間は、きょうの分だけを送ることが多い
  const [links, setLinks] = useState(true)
  const [home, setHome] = useState(false)
  const [note, setNote] = useState('')
  const [ready, setReady] = useState(false)
  const [msg, setMsg] = useState('')
  const [now, setNow] = useState(() => jst(new Date().toISOString()))
  const day = one ? di : undefined
  const ids = plan.days.filter((_, i) => day === undefined || i === day).flatMap(d => [...d.stops, ...(d.lodging ? [d.lodging] : [])]).map(s => s.placeId).join()
  // まだ開いていない日の場所の名前も取る（印刷と同じ。取ってあるものは取り直さない）
  useEffect(() => {
    let off = false
    if (ids.split(',').every(id => !id || peek(id))) { setReady(true); return }
    setReady(false)
    Promise.all(ids.split(',').map(fetchLive)).then(() => { if (!off) setReady(true) })
    return () => { off = true }
  }, [ids])
  // 中身を変えたら、「コピーしました」は消す（写したのは前の文）。予定を直したら、「○○時点」も新しくする
  useEffect(() => { setMsg('') }, [plan, trip, day, links, home, note])
  useEffect(() => { setNow(jst(new Date().toISOString())) }, [plan, trip])
  /** 渡すときの文。「○○時点」は、欄を開いたときでなく、渡すときの時刻にする */
  const textAt = (now: string) => planText(trip.name, trip.conditions, plan, { day, links, home, note, now })
  const fresh = () => { const t = jst(new Date().toISOString()); flushSync(() => setNow(t)); return textAt(t) }
  const text = textAt(now), late = plan.issues.filter(x => (x.kind === 'over_time' || x.kind === 'closed') && (day === undefined || x.dayIndex === day)).length, missing = nameless(plan, day).length
  const pre = useRef<HTMLPreElement>(null)
  async function send() {
    try { await navigator.share({ text: fresh() }); setMsg('') } catch (e) { if ((e as Error).name !== 'AbortError') setMsg('共有の画面を開けませんでした。「文をコピー」で写して、送る画面に貼り付けてください') }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(fresh()); setMsg('コピーしました。送る画面に貼り付けてください') } catch {
      const s = getSelection(); if (s && pre.current) s.selectAllChildren(pre.current)
      setMsg('コピーできませんでした。下の文を選んであるので、そのまま写してください')
    }
  }
  const usesHome = trip.conditions.startBasis === 'home' || trip.conditions.endBasis === 'home'
  return <div className="box share no-print">
    <h3>同行者に予定を送る</h3>
    {plan.days.length > 1 && <div className="seg small">
      <button className={one ? '' : 'on'} onClick={() => setOne(false)}>全日程</button>
      <button className={one ? 'on' : ''} onClick={() => setOne(true)}>{di + 1}日目だけ</button>
    </div>}
    <label>ひとこと（任意）<input value={note} onChange={e => setNote(e.target.value)} placeholder="例：10時に金沢駅の改札で" /></label>
    <label className="check"><input type="checkbox" checked={links} onChange={e => setLinks(e.target.checked)} />場所ごとに地図のリンクを付ける</label>
    {usesHome && <label className="check"><input type="checkbox" checked={home} onChange={e => setHome(e.target.checked)} />家を出る・家に着く時刻も入れる</label>}
    {!ready ? <p className="busy" role="status">場所の名前を取っています…</p> : missing > 0 && <p className="err" role="status">名前を取れない場所が{missing}か所あります（圏外など）。つながる所で開き直すと、名前が入ります。</p>}
    {late > 0 && <p className="err" role="status">時間に間に合わない・開いていない所が{late}件残っている予定です。送る前に、上の「確認が必要な点」を見てください。</p>}
    <div className="row wrap">
      {'share' in navigator && <button className="primary" disabled={busy || !ready} onClick={send}>送る相手を選ぶ</button>}
      <button className={'share' in navigator ? '' : 'primary'} disabled={busy || !ready} onClick={copy}>文をコピー</button>
      <button className="ghost" onClick={onClose}>閉じる</button>
    </div>
    {msg && <p className="note" role="status">{msg}</p>}
    <p className="note">この文のまま送られます。条件の「自宅」に書いた場所は入れていません。</p>
    <pre className="share-text" ref={pre}>{text}</pre>
  </div>
}
