import { useEffect, useRef, useState } from 'react'
import { addTripEvents, getSettings, listAreas, newId, saveTrip } from '../db'
import { CostMeter, fetchEvents, gatherCandidates, generatePlan, timeProblem } from '../lib/generate'
import { saveFirst } from '../lib/finish'
import { ensureHomeTravel, ensureOrigin } from '../lib/geo'
import type { Plan, Trip } from '../types'
import type { StartRequest } from './ConditionsForm'

/** できたのに端末に保存できなかった旅行。partial は、途中で失敗して案が足りないときの理由 */
export interface Unsaved { req: StartRequest; trip: Trip; partial: string }

export default function Generating({ req: req0, onDone, onSaved, onMaking, onFailed, onUnsaved, onCancel }: { req: StartRequest; onDone: (tripId: string) => void; onSaved: (req: StartRequest) => void; onMaking: (req: StartRequest, on: boolean) => void; onFailed: (msg: string) => void; onUnsaved: (u: Unsaved) => void; onCancel: () => void }) {
  const [req, setReq] = useState(req0)
  const [needTravel, setNeedTravel] = useState('')
  const [travelIn, setTravelIn] = useState('')
  const [log, setLog] = useState<string[]>([])
  const [cost, setCost] = useState('')
  const [error, setError] = useState('')
  const started = useRef(false)
  const stop = useRef(false)
  const stopWait = useRef(() => {}) // 見頃・イベントの返事を待つのをやめる
  const [stopping, setStopping] = useState(false)
  // できたのに端末に保存できなかった旅行（費用がかかっているので捨てず、保存し直せるようにする）
  const [unsaved, setUnsaved] = useState<Trip | null>(null)
  // 端末の「戻る」などでほかの画面に移っても捨てず、旅行一覧から保存し直せるようにする
  const keep = useRef<Unsaved | null>(null)
  useEffect(() => () => { if (keep.current) onUnsaved(keep.current) }, [onUnsaved])
  const [partial, setPartial] = useState<{ id: string; msg: string } | null>(null)
  // ほかの画面に移ったあとに完成しても、開いている画面から引き戻さない（旅行一覧に出る）
  const shown = useRef(true)
  useEffect(() => { shown.current = true; return () => { shown.current = false } }, [])

  useEffect(() => {
    if (started.current) return
    started.current = true
    setNeedTravel('')
    const meter = new CostMeter()
    const progress = (m: string) => { setLog(l => [...l, m]); setCost(meter.summary()) }
    onMaking(req0, true)
    let making = true
    const made = () => { if (making) { making = false; onMaking(req0, false) } }
    ;(async () => {
      try {
        const s = await getSettings()
        const missing = [!s.googleKey && 'Google', !s.anthropicKey && 'Claude'].filter(Boolean)
        if (missing.length) throw new Error(`${missing.join('・')}のAPIキーが未設定です（設定タブ）`)
        const c = structuredClone(req.conditions)
        // 家の時刻を基準にするなら、先に家⇄玄関口の所要時間を決める。分からないまま0分で組むことはしない
        const byHome = c.startBasis === 'home' || c.endBasis === 'home'
        const problem = timeProblem(c, c.homeTravelMin ?? 0)
        if (problem) throw new Error(`${problem}。条件の「日程と移動」で直してください`)
        if (byHome && !c.homeTravelMin && (!c.home || !c.origin)) {
          const why = !c.origin ? '玄関口が決まっていない' : '自宅が入っていない'
          setNeedTravel(why)
          if (!shown.current) onFailed(`「${req.name}」のプランを作れませんでした：家からの所要時間が分かりません（${why}）`)
          return
        }
        if (byHome && c.home && c.origin && !c.homeTravelMin) {
          progress('家から玄関口までの所要時間を調べています')
          await ensureOrigin(s, c)
          const t = await ensureHomeTravel(s, c, u => meter.add(u))
          if (!t) {
            setNeedTravel(c.homeTravelSource ?? '不明'); setCost(meter.summary())
            if (!shown.current) onFailed(`「${req.name}」のプランを作れませんでした：家から玄関口までの所要時間を調べられませんでした。条件の「日程と移動」→「時刻を細かく指定」で入れてください`)
            return
          }
          const p2 = timeProblem(c, t.minutes)
          if (p2) throw new Error(`${p2}（片道 約${t.minutes}分）。条件の「日程と移動」で直してください`)
          progress(`家から${c.origin.label}まで 約${Math.floor(t.minutes / 60)}時間${t.minutes % 60}分（${c.homeTravelSource}）`)
        }
        const areas = (await listAreas()).filter(a => c.areaIds.includes(a.id))
        if (!areas.length) throw new Error('範囲が選ばれていません')
        const pool = await gatherCandidates(s, c, areas, meter, progress)
        progress(`候補 ${pool.all.length}か所を集めました`)
        if (!pool.all.length) throw new Error('候補の場所が1つも見つかりませんでした。条件の「行き先」で名前や半径を変えてください') // 候補なしで Claude を呼んでも空の案しかできない
        const missingMust = c.wishes.filter(w => w.priority === 'must' && !pool.wishPlace[w.id])
        if (missingMust.length) progress(`注意：必須「${missingMust.map(w => w.text).join('、')}」が範囲内で見つかりませんでした`)
        const angles = c.angles.length ? c.angles : ['バランス']
        const plans: Plan[] = []
        let failed = ''
        for (const a of angles) {
          if (stop.current && plans.length) break // 1案もできていないうちは、最初の案ができるまで続ける
          try { plans.push(await generatePlan(s, c, areas, pool, a, meter, progress)) } catch (e) {
            // できている案（費用がかかっている）は捨てずに保存する
            if (!plans.length) throw e
            failed = `「${a}」の案を作る途中で失敗しました（${(e as Error).message}）。先にできた${plans.length}案は保存しました`
            break
          }
          setCost(meter.summary())
        }
        const trip: Trip = { id: newId(), name: req.name, conditions: c, plans, adoptedPlanId: null, events: [], createdAt: new Date().toISOString() }
        try {
          await saveFirst(trip, {
            events: req.withEvents && !stop.current && !failed ? () => fetchEvents(s, areas, c, meter) : undefined,
            stopped: new Promise<void>(ok => { stopWait.current = ok }),
            save: saveTrip, add: addTripEvents, progress,
            onSaved: () => { onSaved(req0); made() }, // 保存できたら、見頃を待っている間も「作っています」とは出さない（もう一覧にある）
          })
        } catch (e) {
          if (!shown.current) { onUnsaved({ req: req0, trip, partial: failed }); return } // この画面はもう無いので、旅行一覧から保存し直せるようにする
          keep.current = { req: req0, trip, partial: failed }; setUnsaved(trip); throw e
        }
        progress(`完了：${meter.summary()}`)
        if (failed && !shown.current) onFailed(`「${req.name}」：${failed}`)
        if (failed) setPartial({ id: trip.id, msg: failed })
        else if (shown.current) onDone(trip.id)
      } catch (e) {
        setError((e as Error).message)
        if (!shown.current) onFailed(`「${req.name}」のプランを作れませんでした：${(e as Error).message}`)
      } finally { made() }
    })()
  }, [req, req0, onDone, onSaved, onMaking, onFailed, onUnsaved])

  return (
    <section className="page">
      <h1>{unsaved ? 'プランを保存できませんでした' : error ? 'プランを作れませんでした' : partial ? '作れなかった案があります' : needTravel ? '片道の所要時間を入れてください' : 'プランを作っています'}</h1>
      <ol className="log">{log.map((l, i) => <li key={i}>{l}</li>)}</ol>
      {cost && <p className="note">費用の目安：{cost}</p>}
      {needTravel && <div className="box warn-box">
        <p>「{req.conditions.home ?? '自宅'}」から「{req.conditions.origin?.label ?? '玄関口'}」までの所要時間を調べられませんでした（{needTravel}）。乗換案内などで調べた片道の所要時間を入れてください。</p>
        <div className="row"><input type="number" min={1} value={travelIn} onChange={e => setTravelIn(e.target.value)} placeholder="分（例：220）" />
          <button className="primary" disabled={!(Number(travelIn) >= 1)} onClick={() => { started.current = false; setLog([]); setReq({ ...req, conditions: { ...req.conditions, homeTravelMin: Math.round(Number(travelIn)) } }) }}>この時間で作る</button></div>
      </div>}
      {error
        ? <><p className="err">{error}</p>
          {unsaved && <><p className="note">プランはできています。空き容量を作ってから、この画面のまま保存し直してください（ほかの画面に移っても、「旅行」の一覧から保存し直せます。アプリを閉じるか読み込み直すと消えます）。</p>
            <button className="primary" onClick={() => saveTrip(unsaved).then(() => { keep.current = null; onSaved(req0); onDone(unsaved.id) }, e => setError((e as Error).message))}>もう一度保存する</button></>}
          <button onClick={onCancel}>条件に戻る</button></>
        : partial
          ? <><p className="err">{partial.msg}</p><button className="primary" onClick={() => onDone(partial.id)}>できた案を見る</button></>
          : needTravel
            ? <button onClick={onCancel}>条件に戻る</button>
            : <button disabled={stopping} onClick={() => { stop.current = true; setStopping(true); stopWait.current() }}>{stopping ? '今の案ができたら止めます' : '今の案で止める'}</button>}
    </section>
  )
}
