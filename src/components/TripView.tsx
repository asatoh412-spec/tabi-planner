import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { getSettings, getTrip, listAreas, newId, saveTrip } from '../db'
import { photoUrl, placesCandidates, type Candidate } from '../api/clients'
import { CostMeter, LODGING_KM, chooseLodging, combinePlans, fetchHotels, fetchOfficialInfo, nextNight, regenerateDay, stayOf, stayOn, timeProblem, type Remake } from '../lib/generate'
import { addStop, canUndo, kindOf, undoOf, undone, type Undo } from '../lib/edit'
import { fetchLive, googleKey, known, learnWords, peek, remember, useLive, wordOf } from '../lib/live'
import { isEnter } from '../lib/key'
import Icon from './Icon'
import { KIND, LEGMODE } from '../lib/words'
import { CHECKIN_BY, PACE_LIMITS, coordOf, dayMove, dropStaleTransit, homeArrive, legMin, nameOf, rideMin, scheduleAndValidate, showTime, showsLeg } from '../lib/schedule'
import { fmtDate, fmtSpan, fromMin, jst, shiftTime, toMin } from '../lib/time'
import { END, doneStops, followEdit, forecast, loadMark, remakeToday, startFromNow, storeMark, todayOf, type Mark, type Row } from '../lib/today'
import { bookingLinks, transitLinks } from '../lib/transit'
import { normalizeConditions, type Conditions, type Day, type LatLng, type Leg, type MapArea, type Plan, type Stop, type Trip, type Wish } from '../types'
import { GoogleRouteMap, PLAN_COLORS } from './Maps'
import SharePlan from './SharePlan'
import TodayCard from './TodayCard'


/** 実行中の処理（旅行ごと）。一覧に戻って開き直しても、終わるまで次の操作を受け付けず、終わったら読み直すため、画面の外に置く */
const jobs = new Map<string, Promise<string>>()
/** 直前の状態に戻すための控え（旅行ごと、新しいものが後ろ）。アプリを閉じるか読み込み直すと消える */
const undos = new Map<string, Undo[]>()

/** 計算の途中で決まったこと（取り直した玄関口の座標、見つかった希望の場所）を、保存する条件に移す。移さないと、毎回取り直して費用がかかる */
function carryOver(to: Conditions, used: Conditions): Conditions {
  const o = used.origin
  return {
    ...to,
    origin: o && o.placeId && o.placeId === to.origin?.placeId ? o : to.origin,
    wishes: to.wishes.map(w => ({ ...w, placeId: used.wishes.find(x => x.id === w.id)?.placeId ?? w.placeId })),
  }
}

export default function TripView({ tripId, onBack, onRegenerate }: { tripId: string; onBack: () => void; onRegenerate: (c: Conditions, name: string) => void }) {
  const [trip, setTrip] = useState<Trip | null>(null)
  const [sel, setSel] = useState<string>('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const [gone, setGone] = useState(false)

  useEffect(() => {
    let off = false
    const load = () => getTrip(tripId).then(t => { if (!off) setGone(!t); if (t && !off) { t = { ...t, conditions: normalizeConditions(t.conditions) }; learnWords(t.conditions.wishes); setTrip(old => (old && JSON.stringify(old) === JSON.stringify(t) ? old /* 同じなら描き直さない（地図を読み込み直さないため） */ : t!)); setSel(s => (s === 'compare' ? t!.plans.length > 1 : t!.plans.some(p => p.id === s)) ? s : (t!.adoptedPlanId ?? t!.plans[0]?.id ?? '')) } })
    load()
    const job = jobs.get(tripId)
    if (job) { setBusy('前の操作の続きをしています'); job.then(async n => { await load(); if (!off) { setBusy(''); setNote(n) } }) }
    // ほかのタブで変えたり消したりしたものを、この画面に戻ったときに読み直す（計算中は、終わったときの保存に任せる）
    const back = () => { if (document.visibilityState === 'visible' && !jobs.has(tripId)) load() }
    addEventListener('focus', back); document.addEventListener('visibilitychange', back)
    // 作ったあとに調べ終わった見頃・イベント。予定は替えない（地図を読み込み直さないため）
    const found = (e: Event) => { const { id, events } = (e as CustomEvent<{ id: string; events: Trip['events'] }>).detail; if (id === tripId) setTrip(t => t && { ...t, events }) }
    addEventListener('tabi-trip-events', found)
    return () => { off = true; removeEventListener('tabi-trip-events', found); removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [tripId])

  /**
   * 保存は、必ず保存されている最新の旅行に対して行う。時間のかかる処理（公式情報の取得など）の間に採用・削除されたものを、
   * 処理を始めたときの古い写しで上書きしない。旅行ごと消されていたら何もしない（消した旅行が戻らないように）
   */
  const update = useCallback(async (fn: (t: Trip) => Trip, used?: Conditions) => {
    const cur = await getTrip(tripId)
    if (!cur) { setGone(true); return }
    const c0 = normalizeConditions(cur.conditions)
    const t = fn({ ...cur, conditions: used ? carryOver(c0, used) : c0 })
    await saveTrip(t); setTrip(t)
    setSel(x => (x === 'compare' || t.plans.some(p => p.id === x) ? x : t.plans[0]?.id ?? '')) // 開いていた案が（ほかのタブなどで）消えていたら、残っている案を出す
  }, [tripId])
  const replacePlan = (p: Plan) => update(t => ({ ...t, plans: t.plans.map(x => (x.id === p.id ? p : x)) }), trip?.conditions)

  /** 画面の下の知らせ。操作した所からは、上に出る結果が見えないため。失敗は、閉じるまで出しておく */
  const [bar, setBar] = useState<{ text: string; failed?: boolean } | null>(null)
  useEffect(() => { if (!bar || bar.failed) return; const t = setTimeout(() => setBar(null), 12000); return () => clearTimeout(t) }, [bar])

  /** 計算中に次の操作をすると、古い予定をもとにした結果で上書きしてしまうので、終わるまで受け付けない。fn が文を返したら、予定を手直ししたものとして、元に戻せるようにする（文は、何をしたか） */
  async function run(label: string, fn: (meter: CostMeter, progress: (m: string) => void) => Promise<string | void>) {
    if (jobs.has(tripId)) return
    let end: (note: string) => void = () => {}
    jobs.set(tripId, new Promise(ok => { end = ok }))
    let result = '', did = '', was: Trip | undefined
    setBusy(label); setNote(''); setBar(null)
    const meter = new CostMeter()
    try {
      // 並べて開いたほかのタブで予定が変わっていたら、画面の古い予定で上書きせず、読み直してから操作してもらう
      const cur = await getTrip(tripId)
      if (!cur) { setGone(true); throw new Error('この旅行は、ほかの画面（タブ）で削除されています') }
      if (JSON.stringify(cur.plans) !== JSON.stringify(trip!.plans)) {
        setTrip({ ...cur, conditions: normalizeConditions(cur.conditions) })
        setSel(x => (x === 'compare' || cur.plans.some(p => p.id === x) ? x : cur.plans[0]?.id ?? ''))
        throw new Error('ほかの画面（タブ）で予定が変わっていたので、読み直しました。もう一度操作してください')
      }
      was = cur
      did = await fn(meter, m => setBusy(m)) ?? ''; result = `完了：${meter.summary()}` } catch (e) { result = `失敗：${(e as Error).message}` }
    try {
      const now = did && was ? await getTrip(tripId) : undefined, u = now && undoOf(did, was!, now)
      if (u) { undos.set(tripId, [...(undos.get(tripId) ?? []), u].slice(-20)); setBar({ text: did }) }
    } catch { /* 控えられなくても、手直しは済んでいる */ }
    if (result.startsWith('失敗')) setBar({ text: result, failed: true })
    jobs.delete(tripId)
    end(result)
    setNote(result)
    setBusy('')
  }

  if (gone) return <section className="page"><button className="link" onClick={onBack}>← 旅行一覧</button><p className="note">この旅行は削除されています。</p></section>
  if (!trip) return <section className="page"><p className="note">読み込み中…</p></section>
  const plan = trip.plans.find(p => p.id === sel)
  const c = trip.conditions
  const last = undos.get(tripId)?.at(-1), undo = last && canUndo(last, trip) ? last : undefined
  const goBack = () => run('元に戻しています', async () => {
    await update(t => { if (!undo || !canUndo(undo, t)) throw new Error('ほかの変更が入ったので、元に戻せませんでした'); return undone(undo, t) })
    undos.set(tripId, undos.get(tripId)!.filter(x => x !== undo))
    if (sel !== 'compare' && !undo!.before.some(p => p.id === sel)) setSel(undo!.before[0].id)
  }).then(() => setBar(b => b ?? { text: '元に戻しました' }))

  return (
    <section className="page">
      {(busy || bar) && <div className="edit-bar no-print" role="status"><span>{busy || bar!.text}</span>
        {!busy && undo && bar!.text === undo.did && <button onClick={goBack}>元に戻す</button>}
        {!busy && <button className="ghost" aria-label="知らせを閉じる" onClick={() => setBar(null)}>×</button>}
      </div>}
      <button className="link" onClick={onBack}>← 旅行一覧</button>
      <h1>{trip.name}</h1>
      <p className="note">{plan ? `${fmtSpan(plan.days[0].date, plan.days.at(-1)!.date)}・` : ''}{PACE_LIMITS[c.pace ?? 'standard'].label}・{{ train: '電車中心', car: '車', walk_transit: '徒歩＋公共交通' }[c.mode ?? 'walk_transit']}{c.adults ? `・${c.adults}人` : ''}</p>

      <TimeEditor trip={trip} busy={!!busy} onAdults={n => update(t => ({ ...t, conditions: { ...t.conditions, adults: n } }))} onFull={cc => onRegenerate(cc, trip.name)} onApply={c2 => run('時刻を変えて計算し直しています', async () => {
        const s = await getSettings()
        const travel = c2.homeTravelMin ?? c2.homeTravelEst ?? 0
        const problem = timeProblem(c2, travel, Infinity)
        if (problem) throw new Error(problem)
        const startT = c2.start ? shiftTime(c2.start.slice(11, 16), c2.startBasis === 'home' ? travel : 0) : null
        const endT = c2.end ? shiftTime(c2.end.slice(11, 16), c2.endBasis === 'home' ? -travel : 0) : null
        const est = !c2.homeTravelMin && !!c2.homeTravelEst
        const plans: Plan[] = []
        for (const p of trip.plans) {
          const last = p.days.length - 1
          const days = p.days.map((d, i) => ({
            ...d,
            ...(i === 0 && startT ? { startTime: startT, startApprox: c2.startBasis === 'home' && est } : {}),
            ...(i === last && endT ? { endTime: endT, endApprox: c2.endBasis === 'home' && est } : {}),
          }))
          plans.push(await scheduleAndValidate(s, c2, { ...p, days }))
        }
        await update(t => ({ ...t, conditions: { ...c2, adults: t.conditions.adults /* 計算している間に、ほかのタブで変えた人数を戻さない */ }, plans: t.plans.map(x => plans.find(p => p.id === x.id) ?? x) }))
        return '出発・終了の時刻を変えました'
      })} />
      {trip.events.length > 0 && <details className="box">
        <summary>見頃・イベント（{trip.events.length}件）</summary>
        <ul>{trip.events.map((e, i) => <li key={i}>{e.title}{e.period && `（${e.period}）`}{e.place && `・${e.place}`} <a href={e.sourceUrl} target="_blank" rel="noreferrer">出典</a> <span className="note">{jst(e.checkedAt).slice(0, 10)}確認</span></li>)}</ul>
      </details>}

      <div className="tabs-inline">
        {trip.plans.map((p, i) => <button key={p.id} className={sel === p.id ? 'on' : ''} onClick={() => setSel(p.id)}>
          <i className="dot" style={{ background: PLAN_COLORS[i % 4] }} />{p.angle}{p.status === 'conflict' && <span className="badge warn">要対応</span>}{trip.adoptedPlanId === p.id && <span className="badge">採用</span>}
        </button>)}
        {trip.plans.length > 1 && <button className={sel === 'compare' ? 'on' : ''} onClick={() => setSel('compare')}>比べる</button>}
      </div>

      {busy && <p className="busy">{busy}</p>}
      {note && <p className="note">{note}</p>}

      {sel === 'compare' && <Compare trip={trip} busy={!!busy} onCombine={async picks => {
        await run('組み合わせを検証しています', async () => {
          const s = await getSettings()
          const p = await combinePlans(s, trip, picks)
          await update(t => ({ ...t, plans: [...t.plans, p] }), c); setSel(p.id)
        })
      }} />}

      {plan && <PlanView key={plan.id} trip={trip} plan={plan} busy={!!busy} undo={undo?.did} onUndo={goBack}
        onAdopt={() => update(t => {
          if (t.plans.some(x => x.id === plan.id)) { setNote(n => (n.endsWith('採用できませんでした') ? '' : n)); return { ...t, adoptedPlanId: plan.id } }
          setNote(`「${plan.angle}」は、ほかの画面（タブ）で削除されていたので採用できませんでした`)
          return t
        })}
        onEarlier={newEnd => run('早めに帰る予定に直しています', async () => {
          const s = await getSettings()
          const last = plan.days.length - 1
          const travel = c.homeTravelMin ?? c.homeTravelEst ?? 0
          const date = plan.days[last].date
          const c2 = { ...c, end: `${date}T${c.endBasis === 'home' ? shiftTime(newEnd, travel) : newEnd}` }
          const p2 = await scheduleAndValidate(s, c2, { ...plan, days: plan.days.map((d, i) => (i === last ? { ...d, endTime: newEnd } : d)) })
          await update(t => ({ ...t, conditions: { ...c2, adults: t.conditions.adults }, plans: t.plans.map(x => (x.id === p2.id ? p2 : x)) }))
          return '早めに帰る予定に変えました'
        })}
        onChange={async (p, did) => {
          await run('移動時間と営業時間を確認し直しています', async () => {
            const s = await getSettings()
            await replacePlan(await scheduleAndValidate(s, c, { ...p, days: p.days.map((_, i) => dropStaleTransit(plan.days, p.days, i)) }))
            return did
          })
        }}
        onAdd={async (di, x, from, now) => {
          const id = newId()
          await run('予定に足しています', async () => {
            const s = await getSettings()
            const place = typeof x === 'string' ? await fetchLive(x) : x
            if (!place) throw new Error('場所の情報を取れませんでした。つながる所でもう一度押してください')
            remember(place)
            const { plan: p, after } = addStop(c, plan, di, place, id, from, now)
            await replacePlan(await scheduleAndValidate(s, c, { ...p, days: p.days.map((_, i) => dropStaleTransit(plan.days, p.days, i)) }))
            return `${di + 1}日目の「${after}」のあとに「${place.name}」を足しました`
          })
          document.getElementById(`stop-${id}`)?.scrollIntoView({ block: 'center' })
        }}
        onOfficial={() => run('公式サイトを確認しています', async (m, pr) => {
          const s = await getSettings()
          const r = await fetchOfficialInfo(s, plan, m, pr)
          // 取得に時間がかかるので、予定は今保存されているものを使い、公式情報だけを差し込む
          const info = new Map(r.plan.days.flatMap(d => d.stops).map(x => [x.placeId, x.official]))
          await update(t => ({ ...t, plans: t.plans.map(x => (x.id !== plan.id ? x : { ...x, days: x.days.map(d => ({ ...d, stops: d.stops.map(st => ({ ...st, official: st.official ?? info.get(st.placeId) })) })) })) }))
          if (r.failed) throw new Error(`${r.failed}。取れた分は保存しました。もう一度「公式サイトの情報を取得」を押すと、残りだけを調べます`)
        })}
        onHotels={() => run('宿を探しています', async (m, pr) => {
          const s = await getSettings()
          const { plan: p, failed } = await fetchHotels(s, plan, c, m, pr)
          await replacePlan(await scheduleAndValidate(s, c, { ...p, days: p.days.map((_, i) => dropStaleTransit(plan.days, p.days, i)) }))
          if (failed) throw new Error(`楽天の空室を調べられませんでした（${failed}）。Googleの宿の候補は更新しました`)
          return '宿を探し直しました'
        })}
        onRegenDay={(i, how) => run(`${i + 1}日目を作り直しています`, async (m, pr) => {
          const s = await getSettings(); const areas = (await listAreas()).filter(a => c.areaIds.includes(a.id))
          if (!areas.length) throw new Error('範囲が見つかりません')
          await replacePlan(await regenerateDay(s, trip, plan, i, areas, m, pr, how))
          return `${i + 1}日目を${how?.rain ? '雨の日用に' : ''}作り直しました`
        })}
        onRegenerate={cc => onRegenerate(cc, trip.name)}
        onDelete={async () => { if (confirm(`「${plan.angle}」を削除しますか`)) { await update(t => ({ ...t, plans: t.plans.filter(x => x.id !== plan.id), adoptedPlanId: t.adoptedPlanId === plan.id ? null : t.adoptedPlanId })) } }}
      />}
    </section>
  )
}

// ---------------- 1案の表示と調整 ----------------

function PlanView({ trip, plan, busy, undo, onUndo, onAdopt, onEarlier, onChange, onAdd, onOfficial, onHotels, onRegenDay, onRegenerate, onDelete }: {
  trip: Trip; plan: Plan; busy: boolean
  /** 戻せる手直しがあれば、何をしたか */
  undo?: string; onUndo: () => void
  /** did は、何をしたか（「元に戻す」の知らせに出す） */
  onAdopt: () => void; onEarlier: (newEnd: string) => void; onChange: (p: Plan, did: string) => void; onOfficial: () => void; onHotels: () => void
  /** from・now は、旅の当日の、もう済んだ所の数と、いまの時刻 */
  onAdd: (di: number, x: Candidate | string, from: number, now?: number) => Promise<void>
  onRegenDay: (i: number, how?: Remake) => Promise<void>; onRegenerate: (c: Conditions) => void; onDelete: () => void
}) {
  // 旅の当日だけ：「いま・つぎ」と、その日の予定の時刻のずれ。採用した案（まだ採用していなければ、開いている案）に出す
  const [mark, setMarkState] = useState(loadMark)
  const setMark = (m: Mark | null) => { setMarkState(m); storeMark(m) }
  const [ticks, tick] = useState(0)
  useEffect(() => {
    const again = () => tick(n => n + 1), other = () => setMarkState(loadMark())
    const timer = setInterval(again, 20000)
    document.addEventListener('visibilitychange', again); addEventListener('storage', other)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); removeEventListener('storage', other) }
  }, [])
  const now = !trip.adoptedPlanId || trip.adoptedPlanId === plan.id ? todayOf(plan, mark) : null
  const [di, setDi] = useState(now?.di ?? 0) // 旅の間は、きょうの予定から開く
  // 開いたまま日が替わったら、きょうの予定に移る（移らないと、その日の場所の名前と営業時間が無いままになる）。裏にある間は動かさない
  const todayDi = now?.di, shownDay = useRef(todayDi)
  useEffect(() => { if (todayDi !== undefined && todayDi !== shownDay.current && document.visibilityState === 'visible') { shownDay.current = todayDi; setDi(todayDi) } }, [todayDi, ticks])
  // 予定を直したら、知らせてもらった「出た所」も合わせる
  const daysWas = useRef(plan.days), marks = useRef(new Map<string, { was: Mark | null; now: Mark | null }>())
  useEffect(() => {
    const was = daysWas.current; daysWas.current = plan.days
    if (was === plan.days) return
    // 「元に戻す」で前の予定に戻ったら、手直しで動いた印も戻す（そのあと印を押し直していなければ）
    const old = marks.current.get(JSON.stringify(plan.days))
    if (old && old.now === mark) { if (old.was !== mark) setMark(old.was); return }
    marks.current.set(JSON.stringify(was), { was: mark, now: mark })
    const before = was.find(d => d.date === mark?.date), after = plan.days.find(d => d.date === mark?.date)
    const kept = mark && mark.plan === plan.id && before && after ? followEdit(before, after, mark) : mark
    const next = now ? startFromNow({ plan: { ...plan, days: was }, mark }, plan, now.di, now.now, kept) : kept
    if (next !== mark) { marks.current.set(JSON.stringify(was), { was: mark, now: next }); setMark(next) }
  }, [plan, mark, now])
  const [sharing, setSharing] = useState(false)
  const list = useRef<HTMLOListElement>(null)
  // 日数が多いと日のタブは横に送るので、選んだ日のタブが見えるようにする（旅の終わりごろに開くと、きょうのタブが画面の外にある）
  const tabs = useRef<HTMLDivElement>(null)
  useEffect(() => { const t = tabs.current, on = t?.children[di] as HTMLElement | undefined; if (t && on) t.scrollLeft = on.offsetLeft - (t.clientWidth - on.offsetWidth) / 2 }, [di])
  const [view, setView] = useState<'list' | 'map'>('list')
  const [areas, setAreas] = useState<MapArea[]>([])
  useEffect(() => { listAreas().then(a => setAreas(a.filter(x => trip.conditions.areaIds.includes(x.id)))) }, [trip.conditions.areaIds])
  const day = plan.days[Math.min(di, plan.days.length - 1)]
  useLive(day.lodging?.placeId) // 宿の名前が取れたら描き直す
  const [, redraw] = useState(0)
  const [preparing, setPreparing] = useState(false)
  const shown = useRef(true)
  useEffect(() => { shown.current = true; return () => { shown.current = false } }, [])
  /** 印刷は全日程を1枚にするので、まだ開いていない日の場所の名前も取ってから印刷する（開き直した旅行では、今の日の分しか取っていない） */
  async function print() {
    const all = plan.days.flatMap(d => [...d.stops, ...(d.lodging ? [d.lodging] : [])])
    // 名前が揃っていれば待たずに印刷する。揃っていても印刷の表は描き直す（名前が取れたときに描き直されるのは、画面の各行だけのため）
    if (!all.every(x => peek(x.placeId))) { setPreparing(true); await Promise.all(all.map(x => fetchLive(x.placeId))) }
    if (!shown.current) return // 待っている間にほかの画面へ移ったら、印刷しない
    flushSync(() => { setPreparing(false); redraw(n => n + 1) })
    // 控えとして使えないものを、気付かないまま持って行かないように知らせる
    const noName = all.filter(x => !x.official && !peek(x.placeId) && !wordOf(x.placeId)).length
    if (noName && !confirm(`場所の名前を${noName}か所取れませんでした（圏外など）。名前の無いまま印刷しますか？`)) return
    window.print()
  }
  const c = trip.conditions
  const move = dayMove(day)
  const editStops = (did: string, fn: (stops: Stop[]) => Stop[]) => onChange({ ...plan, days: plan.days.map((d, i) => (i === di ? { ...d, stops: fn([...d.stops]) } : d)) }, `${di + 1}日目${did}`)
  const routes = useMemo(() => [{ color: PLAN_COLORS[trip.plans.indexOf(plan) % 4] ?? PLAN_COLORS[0], days: [day] }], [day, plan, trip.plans])

  const fc = now ? forecast(plan, now.di, now.now, mark) : null
  // 「いま・つぎ」の名前と営業時間は、この日の予定を出すときに取ったもの（取っている途中なら、その返事）を使う。ここからは新しく取りに行かない
  const todayIds = now ? plan.days[now.di].stops.map(s => s.placeId).join() : ''
  useEffect(() => { let off = false; if (todayIds) Promise.all(todayIds.split(',').map(known)).then(() => { if (!off) redraw(n => n + 1) }); return () => { off = true } }, [todayIds, di])
  // 旅の当日は、もう行った所（いまいる所も）を、作り直しや足すときに動かさない
  const doneIds = now?.di === di && fc ? doneStops(fc) : []
  const doneCount = doneIds.length ? day.stops.findIndex(s => s.id === doneIds.at(-1)) + 1 : 0
  const remake = (i: number, rain?: boolean) => onRegenDay(i, { rain, done: i === now?.di ? remakeToday(plan, i, now.now, mark) : undefined })
  const usedOn = (placeId: string) => { const i = plan.days.findIndex(d => d.stops.some(s => s.placeId === placeId)); return i < 0 ? '' : `${i + 1}日目に入っています` }
  const rowOf = (id: string) => (now?.di === di ? fc?.rows.find(r => r.id === id) : undefined)

  return (
    <div>
      {now && fc && <TodayCard c={c} plan={plan} di={now.di} now={now.now} f={fc} mark={mark} setMark={setMark} />}
      {plan.issues.length > 0 && <details className={`notices ${plan.issues.some(x => x.kind !== 'idle') ? 'warn' : ''}`}>
        <summary>{[plan.issues.some(x => x.kind !== 'idle') && `確認が必要な点 ${plan.issues.filter(x => x.kind !== 'idle').length}件`, plan.issues.some(x => x.kind === 'idle') && `時間の余裕 ${plan.issues.filter(x => x.kind === 'idle').length}件`].filter(Boolean).join('・')}（タップで開く）</summary>
      {plan.issues.some(x => x.kind !== 'idle') && <Conflict trip={{ ...trip }} plan={{ ...plan, issues: plan.issues.filter(x => x.kind !== 'idle') }} onRegenerate={onRegenerate} />}
      {plan.issues.filter(x => x.kind === 'idle').map((x, i) => {
        const lastI = plan.days.length - 1
        if (x.dayIndex !== lastI) return <p key={i} className="note">時間の余裕：{x.text}。「この日に足す」か「この日だけ作り直す」で埋められます。</p>
        // 最終日：玄関口に着いてから20分後以降の便で帰る案
        const d = plan.days[lastI]
        const arrive = toMin(d.endTime) - d.slackMinutes
        const dep = fromMin(Math.ceil((arrive + 20) / 10) * 10)
        const travel = trip.conditions.homeTravelMin ?? trip.conditions.homeTravelEst ?? null
        return <div key={i} className="box">
          <p>時間の余裕：{x.text}。</p>
          <div className="row wrap">
            <button disabled={busy} onClick={() => onEarlier(dep)}>早めに帰る（{trip.conditions.origin?.label ?? '玄関口'} {dep}頃発{travel ? `・家に${showTime(fromMin(toMin(dep) + travel))}頃着` : ''}）</button>
            <button disabled={busy} onClick={() => remake(lastI)}>この日だけ作り直して時間を埋める</button>
          </div>
          <p className="note">早めに帰る場合も、実際の便は乗換案内で確認してください。</p>
        </div>
      })}
      </details>}
      <div className="row actions">
        {trip.adoptedPlanId !== plan.id ? <button className="primary" onClick={onAdopt}>この案を採用</button> : <span className="badge big">採用中の案</span>}
        <button onClick={() => setSharing(!sharing)}>同行者に送る</button>
        <details className="menu">
          <summary>その他の操作</summary>
          <div className="menu-items" onClick={e => { const d = (e.currentTarget as HTMLElement).closest('details'); if (d) d.open = false }}>
            <button disabled={busy} onClick={onOfficial}>公式サイトの情報を取得</button>
            <button disabled={busy} onClick={onHotels}>宿を探し直す</button>
            {undo && <button disabled={busy} onClick={onUndo}>元に戻す<small>（{undo}）</small></button>}
            <button disabled={busy} onClick={() => remake(di)}>{di + 1}日目だけ作り直す</button>
            <button disabled={preparing} onClick={print}>印刷・PDFで保存</button>
            <button className="danger" onClick={onDelete}>この案を削除</button>
          </div>
        </details>
      </div>

      {sharing && <SharePlan trip={trip} plan={plan} di={Math.min(di, plan.days.length - 1)} today={!!now} busy={busy} onClose={() => setSharing(false)} />}
      {preparing && <p className="busy">印刷の準備をしています（場所の名前を取っています）</p>}
      <div className="day-tabs" ref={tabs}>
        {plan.days.map((d, i) => <button key={d.date} className={i === di ? 'on' : ''} onClick={() => setDi(i)}><small>{i + 1}日目</small>{fmtDate(d.date)}</button>)}
      </div>
      <div className="day-stats">
        <span><Icon name="train" />移動 {Math.floor(move / 60) ? `${Math.floor(move / 60)}時間` : ''}{move % 60}分</span>
        <span><Icon name="walk" />徒歩 {(day.walkMeters / 1000).toFixed(1)}km</span>
        <span>空き {day.slackMinutes}分</span>
        {day.lodgingArea && <span><Icon name="lodging" />{day.lodgingArea}</span>}
      </div>
      <div className="seg small view-switch">
        <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>予定</button>
        <button className={view === 'map' ? 'on' : ''} onClick={() => setView('map')}>地図</button>
      </div>
      <div className={`plan-grid show-${view}`}>
      <div className="plan-col">

      <ol className="timeline" ref={list}>
        {di === 0 && c.startBasis === 'home' && c.start && <li className="tl-start"><Icon name="home" /><b>{c.start.slice(11, 16)}</b> 家を出る（{c.home ?? '自宅'}）</li>}
        {di === 0 && c.home && c.origin && (c.startBasis === 'home' && c.start
          ? <li className="tl-leg">{c.origin.label} へ：<TransitLinks from={c.home} to={c.origin.label} date={day.date} time={c.start.slice(11, 16)} /> <span className="note">（{c.start.slice(11, 16)}以降に出る便を探す）</span></li>
          : <li className="tl-leg">自宅（{c.home}）から {c.origin.label} へ：<TransitLinks from={c.home} to={c.origin.label} date={day.date} time={day.startTime} byArrival /> <span className="note">（{day.startTime}に着く便を探す）</span></li>)}
        <li className="tl-start"><Icon name={di === 0 ? 'gate' : 'lodging'} /><b>{showTime(day.startTime, day.startApprox)}</b> {di === 0 ? '着' : '出発'}：{day.startPoint.label}{day.startApprox && (c.homeTravelEst ? <span className="note">（家から約{c.homeTravelEst}分の目安：{c.homeTravelSource}）</span> : <span className="err">（家からの所要時間を調べられなかったため、家を出る時刻のまま計算しています（{c.homeTravelSource}）。条件の「片道の所要時間」に入れて作り直してください）</span>)}</li>
        {day.stops.map((st, i) => (
          <StopItem key={st.id} stop={st} row={rowOf(st.id)} here={fc?.state === 'stay' && now?.di === di && fc.here === st.id} busy={busy} leg={day.legs[i]} index={i} count={day.stops.length} dayIssues={plan.issues.filter(x => x.stopId === st.id)}
            onPin={() => editStops(`「${nameOf(st)}」${st.pinned ? 'の固定を外しました' : 'を固定しました'}`, ss => ss.map(x => (x.id === st.id ? { ...x, pinned: !x.pinned } : x)))}
            onMove={d => editStops(`「${nameOf(st)}」を${d < 0 ? '前' : '後'}に動かしました`, ss => { const j = i + d; [ss[i], ss[j]] = [ss[j], ss[i]]; return ss })}
            onRemove={() => editStops(`「${nameOf(st)}」を外しました`, ss => ss.filter(x => x.id !== st.id))}
            onStay={m => editStops(`「${nameOf(st)}」の滞在を${Math.max(15, st.stayMin + m)}分にしました`, ss => ss.map(x => (x.id === st.id ? { ...x, stayMin: Math.max(15, x.stayMin + m) } : x)))}
            onReplace={cand => { remember(cand); editStops(`「${nameOf(st)}」を「${cand.name}」に入れ替えました`, ss => ss.map(x => (x.id === st.id ? { ...x, placeId: cand.id, kind: kindOf(cand), official: undefined, googleCoord: { ...cand.location, fetchedAt: new Date().toISOString() } } : x))) }}
            onTransit={tin => editStops(`「${nameOf(st)}」への便の時刻を${tin ? '入れました' : '消しました'}`, ss => ss.map(x => (x.id === st.id ? { ...x, transitIn: tin } : x)))}
            center={coordOf(st) ?? areas[0]?.center} used={usedOn}
          />
        ))}
        {day.lodging && <>
          {day.lodgingLeg && <li className="tl-leg"><LegLine leg={day.lodgingLeg} transit={day.lodging.transitIn} /> <TransitBox key={di /* 日を替えたとき、前の日の時刻を残さない */} busy={busy} leg={day.lodgingLeg} value={day.lodging.transitIn} onChange={tin => onChange({ ...plan, days: plan.days.map((d, i) => (i === di ? { ...d, lodging: { ...d.lodging!, transitIn: tin } } : d)) }, `${di + 1}日目の宿への便の時刻を${tin ? '入れました' : '消しました'}`)} /></li>}
          <li className="tl-stop lodging"><div className="stop-head"><span className="kind-icon"><Icon name="lodging" /></span><b>{showTime(day.lodging.arrive, day.lodging.approx)}</b><span className="stop-name">{nameOf(day.lodging)}</span>{day.lodging.pinned && <span className="badge">固定</span>}</div>
            <Shifted row={rowOf(day.lodging.id)} arrive={day.lodging.arrive} />
            <p className="note">{CHECKIN_BY}までに着く想定。下の「宿の候補」から変えられます</p></li>
        </>}
        {!day.lodging && di < plan.days.length - 1 && <li className="tl-end">宿：未定（「その他の操作」の「宿を探し直す」で選べます）</li>}
        {day.returnLeg && <li className="tl-leg"><LegLine leg={day.returnLeg} transit={day.returnTransit} /> <TransitBox key={di} busy={busy} leg={day.returnLeg} value={day.returnTransit} onChange={tin => onChange({ ...plan, days: plan.days.map((d, i) => (i === di ? { ...d, returnTransit: tin } : d)) }, `帰りの便の時刻を${tin ? '入れました' : '消しました'}`)} /></li>}
        {di === plan.days.length - 1 && <li className="tl-end"><Icon name="gate" /><b>{showTime(fromMin(toMin(day.endTime) - day.slackMinutes), day.returnApprox)}</b> {c.origin?.label ?? '終点'} 着（{showTime(day.endTime, day.endApprox)}発の予定）<Shifted row={rowOf(END)} arrive={fromMin(toMin(day.endTime) - day.slackMinutes)} /></li>}
        {di === plan.days.length - 1 && homeArrive(c, day) && <li className="tl-end"><Icon name="home" /><b>{homeArrive(c, day)}</b> 家に着く（{c.home ?? '自宅'}）{day.endApprox && <span className="note">（玄関口から約{c.homeTravelEst}分の目安）</span>}</li>}
        {di === plan.days.length - 1 && c.home && c.origin && <li className="tl-leg">{c.origin.label} から自宅へ：<TransitLinks from={c.origin.label} to={c.home} date={day.date} time={day.endTime} /></li>}
      </ol>

      <AddStop key={di} busy={busy} center={[day.stops.at(-1), day.lodging].map(x => x && coordOf(x)).find(p => p) ?? day.startPoint} used={usedOn}
        wishes={c.wishes.filter(w => (w.priority === 'must' || w.priority === 'want') && w.placeId && !usedOn(w.placeId))} onAdd={x => onAdd(di, x, doneCount, now?.di === di ? now.now : undefined)} />
      <div className="box rain">
        {day.rainPlan && <p><b>雨の日は：</b>{day.rainPlan}</p>}
        <button disabled={busy} onClick={() => remake(di, true).then(() => list.current?.scrollIntoView() /* 新しい予定を、頭から見せる */)}>{di + 1}日目を雨の日用に作り直す</button>
        <p className="note">屋内の所を中心に選び直します（費用は「{di + 1}日目だけ作り直す」と同じ）。固定した所{doneIds.length > 0 && 'と、もう行った所'}は残し、あとで元に戻せます。</p>
      </div>
      </div>
      <div className="map-col"><GoogleRouteMap routes={routes} height={520} /></div>
      </div>

      <PrintPlan trip={trip} plan={plan} />
      {di < plan.days.length - 1 && <Hotels key={di} plan={plan} di={di} adults={c.adults ?? 1} busy={busy} center={[day.stops.at(-1), day.lodging].map(x => x && coordOf(x)).find(p => p) ?? day.startPoint} onPick={h => onChange(chooseLodging(plan, di, h), `${di + 1}日目の宿を「${h.name}」にしました`)}
        onStay={night => onChange(stayOn(plan, di, night), `${night + 1}日目の宿も「${nameOf(day.lodging!)}」にしました`)} />}
    </div>
  )
}

function LegLine({ leg, transit }: { leg: Leg; transit?: Stop['transitIn'] }) {
  return <span className="leg"><Icon name={leg.mode} size={14} />{LEGMODE[leg.mode]} {legMin(leg, transit)}{leg.meters && leg.mode !== 'train' ? `・${(leg.meters / 1000).toFixed(1)}km` : ''}
    {leg.estimated && rideMin(leg, transit) === undefined && <span className="badge warn">推定</span>}
  </span>
}

/** 公共交通の区間：乗換案内へのリンクと、調べた時刻の入力をまとめて畳んでおく */
function TransitBox({ leg, value, busy, onChange }: { leg: Leg; busy: boolean; value?: Stop['transitIn']; onChange: (t: Stop['transitIn']) => void }) {
  if (leg.mode !== 'train') return null
  return <details className="transit">
    <summary>{value ? `実際の便 ${value.depart ?? ''}→${value.arrive}` : '便を調べる'}</summary>
    <div>{leg.transitLinks?.map(l => <a key={l.url} className="bk" href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}</div>
    <TransitInput key={`${value?.depart}→${value?.arrive}` /* 消した・元に戻したら、欄も今の値から始める */} value={value} show busy={busy} onChange={onChange} />
  </details>
}

/** 当日、予定からずれた時刻（分が変わった所だけ） */
function Shifted({ row, arrive, depart }: { row?: Row; arrive?: string; depart?: string }) {
  if (!row) return null
  if (row.skipped) return <span className="shifted">飛ばす</span>
  if (row.past || (fromMin(row.arrive) === arrive && (!depart || fromMin(row.depart) === depart))) return null
  return <span className="shifted">いまの見込み {showTime(fromMin(row.arrive), row.approx)}{depart && `–${showTime(fromMin(row.depart), row.approx)}`}</span>
}

function StopItem({ stop, row, here, leg, index, count, busy, dayIssues, onPin, onMove, onRemove, onStay, onReplace, onTransit, center, used }: {
  stop: Stop; row?: Row; here?: boolean; leg?: Leg; index: number; count: number; busy: boolean; dayIssues: { text: string }[]
  onPin: () => void; onMove: (d: number) => void; onRemove: () => void; onStay: (m: number) => void; onReplace: (c: Candidate) => void; onTransit: (t: Stop['transitIn']) => void; center?: LatLng; used: (placeId: string) => string
}) {
  const live = useLive(stop.placeId)
  const [open, setOpen] = useState(false)
  const [rep, setRep] = useState(false)
  const o = stop.official
  const photo = live?.photos?.[0]
  return <>
    {leg && showsLeg(leg) && <li className="tl-leg"><LegLine leg={leg} transit={stop.transitIn} /> <TransitBox busy={busy} leg={leg} value={stop.transitIn} onChange={onTransit} /></li>}
    <li id={`stop-${stop.id}`} className={`tl-stop ${dayIssues.length ? 'has-issue' : ''} ${here ? 'here' : ''} ${row?.skipped ? 'skipped' : ''}`}>
      <div className="stop-head" onClick={() => setOpen(!open)}>
        {photo ? <img className="thumb" src={photoUrl(googleKey(), photo.name, 160)} alt="" loading="lazy" /> : <span className="kind-icon"><Icon name={stop.kind} size={20} /></span>}
        <div className="stop-main">
          <span className="stop-time">{showTime(stop.arrive, stop.approx)}–{showTime(stop.depart, stop.approx)}<span className="kind">{KIND[stop.kind]}・{stop.stayMin}分</span></span>
          {!here && <Shifted row={row} arrive={stop.arrive} depart={stop.depart} />}
          <span className="stop-name">{nameOf(stop)}{stop.pinned && <span className="badge">固定</span>}{here && <span className="badge">いま</span>}</span>
          {photo?.author && <span className="photo-credit">写真：{photo.author}</span>}
        </div>
        <span className="chev">{open ? '▴' : '▾'}</span>
      </div>
      {dayIssues.map((x, i) => <p key={i} className="err">{x.text}</p>)}
      {open && <div className="stop-body">
        {o && <div className="official">
          {o.hours && <p>営業時間：{o.hours}</p>}{o.closed && <p>休み：{o.closed}</p>}{o.fee && <p>料金：{o.fee}</p>}{o.highlight && <p>見どころ：{o.highlight}</p>}
          <p className="note">{o.sourceUrl ? <a href={o.sourceUrl} target="_blank" rel="noreferrer">出典</a> : '出典なし'}・{jst(o.checkedAt).slice(0, 10)}確認{o.needsCheck && <span className="badge warn">要確認</span>}</p>
        </div>}
        {live?.photos && live.photos.length > 0 && <div className="photos">{live.photos.map(ph => <figure key={ph.name}><img src={photoUrl(googleKey(), ph.name, 600)} alt="" loading="lazy" /><figcaption>{ph.authorUri ? <a href={ph.authorUri} target="_blank" rel="noreferrer">{ph.author}</a> : ph.author}</figcaption></figure>)}</div>}
        {live && <div className="google">
          {live.rating && <p>評価 {live.rating}（{live.ratingCount}件）{live.typeLabel && `・${live.typeLabel}`}</p>}
          {live.weekdayText && <details><summary>Googleの営業時間</summary><ul>{live.weekdayText.map(w => <li key={w}>{w}</li>)}</ul></details>}
          <p className="note"><a href={live.mapsUri ?? `https://www.google.com/maps/place/?q=place_id:${stop.placeId}`} target="_blank" rel="noreferrer">Googleマップで開く</a>・情報：Google Maps</p>
        </div>}
        <div className="row wrap">
          <button disabled={busy} onClick={onPin}>{stop.pinned ? '固定を外す' : '固定'}</button>
          <button disabled={busy || index === 0} onClick={() => onMove(-1)}>↑</button>
          <button disabled={busy || index === count - 1} onClick={() => onMove(1)}>↓</button>
          <button disabled={busy} onClick={() => onStay(-15)}>滞在−15分</button>
          <button disabled={busy} onClick={() => onStay(15)}>滞在＋15分</button>
          <button onClick={() => setRep(!rep)}>入れ替え</button>
          <button className="ghost" disabled={busy} onClick={onRemove}>外す</button>
        </div>
        {rep && center && <PlaceSearch boxed used={used} hint="入れ替え先を探す" busy={busy} center={center} onPick={c => { setRep(false); onReplace(c) }} />}
      </div>}
    </li>
  </>
}

/** その日に1か所足す。入れる所はアプリが選び、時刻を計算し直す。入っていない希望は、探さずに選べる */
function AddStop({ center, wishes, used, busy, onAdd }: { center: LatLng; wishes: Wish[]; used: (placeId: string) => string; busy: boolean; onAdd: (x: Candidate | string) => void }) {
  const [open, setOpen] = useState(false)
  const add = (x: Candidate | string) => { setOpen(false); onAdd(x) }
  if (!open) return <button className="add-stop" disabled={busy} onClick={() => setOpen(true)}>＋ この日に足す</button>
  return <div className="box">
    <h3>この日に足す</h3>
    {wishes.length > 0 && <div className="row wrap"><span className="note">入っていない希望：</span>{wishes.map(w => <button key={w.id} className="chipbtn" disabled={busy} onClick={() => add(w.placeId!)}>{w.text}</button>)}</div>}
    <PlaceSearch hint="足したい所を探す" busy={busy} center={center} used={used} onPick={add} />
    <p className="note">営業時間に合い、遠回りにならない所に入れます。順番は、あとから↑↓で変えられます。</p>
    <button className="ghost" onClick={() => setOpen(false)}>閉じる</button>
  </div>
}

function PlaceSearch({ center, hint, used, boxed, busy, onPick }: { center: LatLng; hint: string; boxed?: boolean; /** もう入っている所なら、その断り */ used?: (placeId: string) => string; busy: boolean; onPick: (c: Candidate) => void }) {
  const [q, setQ] = useState('')
  const [res, setRes] = useState<Candidate[]>([])
  const [err, setErr] = useState('')
  const searching = useRef(false)
  const [wait, setWait] = useState(false)
  async function search() {
    if (searching.current) return // 探している間の二重押しで、有料の検索を2回しない
    setErr('')
    if (!q.trim()) return
    searching.current = true; setWait(true); setRes([]) // 前の検索の候補を、今の結果に見せない
    try {
      const s = await getSettings()
      const r = await placesCandidates(s, q, center, 10000, 8)
      r.forEach(remember); setRes(r)
      if (!r.length) setErr('見つかりませんでした')
    } catch (e) { setErr((e as Error).message) } finally { searching.current = false; setWait(false) }
  }
  return <div className={boxed ? 'box' : ''}>
    <div className="row"><input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => isEnter(e) && search()} placeholder={hint} aria-label={hint} /><button disabled={wait} onClick={search}>探す</button></div>
    {wait && <p className="note" role="status">探しています…</p>}
    {err && <p className="err">{err}</p>}
    <ul className="list">{res.map(r => <li key={r.id}><button className="link" disabled={busy || !!used?.(r.id)} onClick={() => onPick(r)}>{r.name}</button><span className="note">{used?.(r.id) || <>{r.typeLabel} {r.rating ? `評価${r.rating}` : ''}</>}</span></li>)}</ul>
    {res.length > 0 && <p className="note">情報：Google Maps</p>}
  </div>
}

function TransitLinks({ from, to, date, time, byArrival }: { from: string; to: string; date: string; time: string; byArrival?: boolean }) {
  return <>{transitLinks(from, to, { lat: NaN, lng: NaN }, { lat: NaN, lng: NaN }, date, time, byArrival).filter(l => !l.url.includes('NaN')).map(l => <a key={l.url} className="bk" href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}</>
}

/** 乗換案内で調べた発車・到着時刻を入れる欄。入れるとその先の時刻がそれで計算し直される */
function TransitInput({ value, show, busy, onChange }: { value?: Stop['transitIn']; show: boolean; busy: boolean; onChange: (t: Stop['transitIn']) => void }) {
  const [open, setOpen] = useState(false)
  const [dep, setDep] = useState(value?.depart ?? '')
  const [arr, setArr] = useState(value?.arrive ?? '')
  if (!show) return null
  if (!open) return <button className="link small" onClick={() => setOpen(true)}>{value ? `実際の便：${value.depart ?? ''}発→${value.arrive}着（変更）` : '調べた時刻を入れる'}</button>
  return <span className="tin">
    <input type="time" value={dep} onChange={e => setDep(e.target.value)} aria-label="発車" />発→
    <input type="time" value={arr} onChange={e => setArr(e.target.value)} aria-label="到着" />着
    <button disabled={!arr || busy} onClick={() => { setOpen(false); onChange({ depart: dep || undefined, arrive: arr }) }}>反映</button>
    {value && <button className="ghost" disabled={busy} onClick={() => { setOpen(false); onChange(undefined) }}>消す</button>}
  </span>
}

/** 印刷用（画面では非表示）。圏外に備えて、全日程を1枚にまとめて紙やPDFにする */
function PrintPlan({ trip, plan }: { trip: Trip; plan: Plan }) {
  const c = trip.conditions
  /** 区間の移動手段・分数と、調べた便の時刻（画面の予定と同じ値） */
  const legText = (l: Leg, t?: Stop['transitIn']) => `（${LEGMODE[l.mode]} ${legMin(l, t)}${t ? `${legMin(l, t) && '・'}${t.depart ?? ''}発→${t.arrive}着` : ''}）`
  return <div className="print-only">
    <h1>{trip.name}（{plan.angle}）</h1>
    {plan.days.map((d, i) => <div key={d.date} className="print-day">
      <h2>{i + 1}日目 {fmtDate(d.date)}</h2>
      <table><tbody>
        {i === 0 && c.startBasis === 'home' && c.start
          ? <tr><td>{c.start.slice(11, 16)}</td><td>家を出る（{c.home ?? '自宅'}）→ {d.startPoint.label}（乗換案内で確認）</td></tr>
          : i === 0 && c.home && <tr><td></td><td>自宅（{c.home}）→ {d.startPoint.label}（乗換案内で確認）</td></tr>}
        <tr><td>{showTime(d.startTime, d.startApprox)}</td><td>{i === 0 ? '着' : '出発'}：{d.startPoint.label}</td></tr>
        {d.stops.map((st, j) => <tr key={st.id}><td>{showTime(st.arrive, st.approx)}</td><td>{d.legs[j] ? legText(d.legs[j], st.transitIn) : ''} <b>{nameOf(st)}</b>（{st.stayMin}分）{st.official?.hours ? `\u3000営業：${st.official.hours}` : ''}</td></tr>)}
        {d.lodging && <tr><td>{showTime(d.lodging.arrive, d.lodging.approx)}</td><td>{d.lodgingLeg ? `${legText(d.lodgingLeg, d.lodging.transitIn)} ` : ''}宿：<b>{nameOf(d.lodging)}</b></td></tr>}
        {i === plan.days.length - 1 && d.returnLeg && <tr><td>{showTime(fromMin(toMin(d.endTime) - d.slackMinutes), d.returnApprox)}</td><td>{legText(d.returnLeg, d.returnTransit)} {c.origin?.label ?? ''} 着</td></tr>}
        {i === plan.days.length - 1 && <tr><td>{showTime(d.endTime, d.endApprox)}</td><td>{c.origin?.label ?? ''} 発{c.home ? ` → 自宅（${c.home}）` : ''}</td></tr>}
        {i === plan.days.length - 1 && homeArrive(c, d) && <tr><td>{homeArrive(c, d)}</td><td>家に着く（{c.home ?? '自宅'}）{d.endApprox && `（玄関口から約${c.homeTravelEst}分の目安）`}</td></tr>}
      </tbody></table>
      {d.rainPlan && <p>雨の日：{d.rainPlan}</p>}
    </div>)}
    <p className="note">「頃」の付いた時刻は推定です。電車・バスは乗換案内で確認してください。</p>
  </div>
}

/** 作成後に、人数と時刻の条件を変える。人数は宿の予約のリンクに使うだけなので、計算し直さずに保存する。時刻は、日付が変わらなければ、予定（立ち寄り先）はそのままで時刻だけ計算し直す（Claudeは呼ばない） */
function TimeEditor({ trip, busy, onAdults, onApply, onFull }: { trip: Trip; busy: boolean; onAdults: (n: number) => void; onApply: (c: Conditions) => void; onFull: (c: Conditions) => void }) {
  const c = trip.conditions
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState(c.start ?? '')
  const [end, setEnd] = useState(c.end ?? '')
  const [sb, setSb] = useState(c.startBasis ?? 'gateway')
  const [eb, setEb] = useState(c.endBasis ?? 'gateway')
  const [tm, setTm] = useState(c.homeTravelMin ? String(c.homeTravelMin) : '')
  const sameDates = start.slice(0, 10) === (c.start ?? '').slice(0, 10) && end.slice(0, 10) === (c.end ?? '').slice(0, 10)
  // 家の時刻を基準にするのに所要時間が分からないときは、0分で計算せず入力してもらう
  const tmMin = Math.round(Number(tm)) > 0 ? Math.round(Number(tm)) : null
  const edited: Conditions = { ...c, start: start || null, end: end || null, startBasis: sb, endBasis: eb, homeTravelMin: tmMin }
  const needTm = (sb === 'home' || eb === 'home') && !tmMin && !c.homeTravelEst
  /** 開くたびに今の条件を入れ直す（「早めに帰る」などで条件が変わっていることがある） */
  const show = () => { setStart(c.start ?? ''); setEnd(c.end ?? ''); setSb(c.startBasis ?? 'gateway'); setEb(c.endBasis ?? 'gateway'); setTm(c.homeTravelMin ? String(c.homeTravelMin) : ''); setOpen(true) }
  if (!open) return <div className="row"><button onClick={show}>条件を変える（時刻・人数）</button></div>
  const adults = c.adults ?? 1, vacant = trip.plans.some(p => p.days.some(d => d.hotels.some(h => h.source === 'rakuten')))
  return <div className="box">
    <h3>人数を変える</h3>
    <label className="people">人数 <select value={adults} disabled={busy} onChange={e => onAdults(Number(e.target.value))}>{[...new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, adults])].map(n => <option key={n} value={n}>{n}人</option>)}</select></label>
    <p className="note">選ぶとすぐ変わり、宿の予約サイトがその人数で開きます。予定と時刻は変わりません（費用はかかりません）。{vacant && '楽天トラベルの空室は、「その他の操作」の「宿を探し直す」で調べ直せます。'}</p>
    <h3>時刻の条件を変える</h3>
    <div className="grid2">
      <div>
        <div className="seg small"><button className={sb === 'gateway' ? 'on' : ''} onClick={() => setSb('gateway')}>玄関口に着く</button><button className={sb === 'home' ? 'on' : ''} onClick={() => setSb('home')}>家を出る</button></div>
        <label>{sb === 'home' ? '家を出る日時' : '玄関口に着く日時'}<input type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></label>
      </div>
      <div>
        <div className="seg small"><button className={eb === 'gateway' ? 'on' : ''} onClick={() => setEb('gateway')}>玄関口を出る</button><button className={eb === 'home' ? 'on' : ''} onClick={() => setEb('home')}>家に着く</button></div>
        <label>{eb === 'home' ? '家に着く日時' : '玄関口を出る日時'}<input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} /></label>
      </div>
    </div>
    {(sb === 'home' || eb === 'home') && <label>家⇄玄関口の片道の所要時間（分）<input type="number" min={1} value={tm} onChange={e => setTm(e.target.value)} placeholder={c.homeTravelEst ? `空欄なら目安の${c.homeTravelEst}分` : '分'} /></label>}
    {needTm && <p className="err">家⇄玄関口の片道の所要時間を入れてください（乗換案内などで調べた分数）。</p>}
    {sameDates
      ? <p className="note">日付が同じなので、今の予定のまま時刻だけ計算し直します（費用はかかりません）。予定の中身も変えたいときは「全体を作り直す」を使ってください。</p>
      : <p className="note">日付（日数）が変わるので、予定を作り直す必要があります。</p>}
    <div className="row wrap">
      {sameDates && <button className="primary" disabled={busy || needTm} onClick={() => { setOpen(false); onApply(edited) }}>時刻だけ計算し直す</button>}
      <button onClick={() => onFull(edited)}>条件の画面で全体を作り直す</button>
      <button className="ghost" onClick={() => setOpen(false)}>閉じる</button>
    </div>
  </div>
}

// ---------------- 宿 ----------------

function Hotels({ plan, di, adults, busy, center, onPick, onStay }: { plan: Plan; di: number; adults: number; busy: boolean; center: LatLng; onPick: (h: Candidate) => void; /** night 日目（0から）も、この日の宿にする */ onStay: (night: number) => void }) {
  const day = plan.days[di], next = plan.days[di + 1]
  const [find, setFind] = useState(false)
  const chosen = day.lodging?.placeId, stay = stayOf(plan, di), more = nextNight(plan, di)
  const found = day.hotels.filter(h => h.source === 'google' && h.placeId)
  // 名前で探して選んだ宿は、候補に無いことがある。予約のリンクが要るので、先頭に出す
  const google = [...(chosen && !found.some(h => h.placeId === chosen) ? [chosen] : []), ...found.map(h => h.placeId!)]
  const rakuten = day.hotels.filter(h => h.source === 'rakuten')
  const areaWord = day.lodgingArea ?? '宿泊エリア'
  return <div className="box">
    <h3>宿の候補（{fmtDate(day.date)}泊）</h3>
    {!day.hotelsFetchedAt && <p className="note">「その他の操作」の「宿を探し直す」で、この日の最後の立ち寄り先から{LODGING_KM}km以内の宿を探します</p>}
    {stay.to > stay.from && <p>{fmtDate(plan.days[stay.from].date)}から{stay.to - stay.from + 1}泊、同じ宿です。</p>}
    {more !== undefined && <button disabled={busy} onClick={() => onStay(more)}>次の夜（{fmtDate(plan.days[more].date)}泊）も、この宿にする</button>}
    {day.hotelsFetchedAt && google.length === 0 && rakuten.length === 0 && <p className="note">宿が見つかりませんでした（最後の立ち寄り先から{LODGING_KM}km以内）</p>}
    {google.length > 0 && <ul className="list hotels">{google.map(id => <GoogleHotel key={id} placeId={id} checkin={id === chosen ? plan.days[stay.from].date : day.date} checkout={id === chosen ? plan.days[stay.to + 1].date : next.date} adults={adults} busy={busy} chosen={id === chosen} onPick={onPick} />)}</ul>}
    {google.length > 0 && <p className="note">情報：Google Maps。空室と料金は各予約サイトで確認してください。</p>}
    {find ? <div className="find-hotel"><b>予約した宿を入れる</b><PlaceSearch hint="宿の名前" used={id => (id === chosen ? 'この宿で計画中' : '')} busy={busy} center={center} onPick={h => { setFind(false); onPick(h) }} /><button className="ghost" onClick={() => setFind(false)}>やめる</button></div>
      : <button className="add-stop" disabled={busy} onClick={() => setFind(true)}>予約した宿・ほかの宿を、名前で入れる</button>}
    {rakuten.length > 0 && <>
      <h3>楽天トラベルの空室</h3>
      <ul className="list">{rakuten.map(h => <li key={h.hotelNo}><a href={h.url} target="_blank" rel="noreferrer">{h.name}</a><span className="note">{h.minCharge ? `${h.minCharge.toLocaleString()}円〜` : ''}</span></li>)}</ul>
      <p className="note">{jst(rakuten[0].fetchedAt)} 時点の空き状況</p>
      <p className="credit"><a href="https://developers.rakuten.com/" target="_blank" rel="noreferrer">Supported by Rakuten Developers</a></p>
    </>}
    {day.lodgingArea && <p className="note">エリアで探す（{areaWord}）：{bookingLinks(day.lodgingArea, day.date, next.date, adults).map(l => <a key={l.url} className="bk" href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}</p>}
  </div>
}

function GoogleHotel({ placeId, checkin, checkout, adults, busy, chosen, onPick }: { placeId: string; checkin: string; checkout: string; adults: number; busy: boolean; chosen: boolean; onPick: (h: Candidate) => void }) {
  const live = useLive(placeId)
  if (!live) return <li className="note">（宿の情報はオンライン時に表示します）</li>
  return <li className="hotel">
    <div><b>{live.name}</b> {chosen ? <span className="badge">この宿で計画中</span> : <button className="link small" disabled={busy} onClick={() => onPick(live)}>ここに泊まる</button>} <span className="note">{live.typeLabel ?? ''}{live.rating ? `・評価${live.rating}（${live.ratingCount}件）` : ''}{live.priceLevel ? `・${PRICE[live.priceLevel] ?? ''}` : ''}</span></div>
    <div className="note">{bookingLinks(live.name, checkin, checkout, adults).map(l => <a key={l.url} className="bk" href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}<a className="bk" href={live.mapsUri ?? `https://www.google.com/maps/place/?q=place_id:${placeId}`} target="_blank" rel="noreferrer">Googleマップ</a></div>
  </li>
}

const PRICE: Record<string, string> = { PRICE_LEVEL_INEXPENSIVE: '価格帯：安め', PRICE_LEVEL_MODERATE: '価格帯：中', PRICE_LEVEL_EXPENSIVE: '価格帯：高め', PRICE_LEVEL_VERY_EXPENSIVE: '価格帯：かなり高め' }

// ---------------- 破綻の提示 ----------------

function Conflict({ trip, plan, onRegenerate }: { trip: Trip; plan: Plan; onRegenerate: (c: Conditions) => void }) {
  const c = trip.conditions
  const musts = c.wishes.filter(w => w.priority === 'must')
  const mustRelated = plan.issues.some(i => i.kind === 'missing_must') || plan.issues.some(i => i.stopId && musts.some(m => m.placeId && plan.days.some(d => d.stops.some(s => s.id === i.stopId && s.placeId === m.placeId))))
  const extendOneDay = (): Conditions => {
    const end = c.end ?? `${plan.days.at(-1)!.date}T${plan.days.at(-1)!.endTime}`
    const d = new Date(end.slice(0, 10) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)
    // 日付を入れずに作った旅行は、出発日も今の案の日付に決める（決めないと「今日の7日後」に動き、延ばした日数にならない）
    const start = c.start ?? `${plan.days[0].date}T${plan.days[0].startTime}`
    return { ...c, start, startBasis: c.start ? c.startBasis : 'gateway', end: `${d.toISOString().slice(0, 10)}${end.slice(10)}`, endBasis: c.end ? c.endBasis : 'gateway' }
  }
  return <div className="box warn-box">
    <h3>{plan.attempts > 1 ? `${plan.attempts - 1}回組み直しても解消しなかった点` : '検証で見つかった点'}</h3>
    <ul>{plan.issues.map((x, i) => <li key={i}>{x.text}</li>)}</ul>
    {mustRelated && <>
      <p>必須同士が両立しない可能性があります。どれかを選ぶと、条件を変えて作り直します。</p>
      <div className="row wrap">
        <button onClick={() => onRegenerate(extendOneDay())}>日を分ける（1日延ばす）</button>
        {musts.map(m => <button key={m.id} onClick={() => onRegenerate({ ...c, wishes: c.wishes.map(w => (w.id === m.id ? { ...w, priority: 'want' } : w)) })}>「{m.text}」をできればに下げる</button>)}
      </div>
    </>}
    {!mustRelated && <p className="note">固定・入れ替え・順番の変更・「この日だけ作り直す」で調整できます。</p>}
  </div>
}

// ---------------- 比較 ----------------

function Compare({ trip, busy, onCombine }: { trip: Trip; busy: boolean; onCombine: (picks: string[]) => void }) {
  const plans = trip.plans
  const nDays = Math.min(...plans.map(p => p.days.length))
  const [picks, setPicks] = useState<string[]>(() => Array.from({ length: nDays }, () => plans[0].id))
  const routes = useMemo(() => plans.map((p, i) => ({ color: PLAN_COLORS[i % 4], days: p.days })), [plans])
  const wishes = trip.conditions.wishes.filter(w => w.priority === 'must' || w.priority === 'want')
  const sum = (p: Plan, f: (d: Day) => number) => p.days.reduce((a, d) => a + f(d), 0)
  const evText = (p: Plan) => {
    const names = p.days.flatMap(d => d.stops.map(nameOf))
    return trip.events.filter(e => names.some(n => n && (e.place?.includes(n) || e.title.includes(n)))).map(e => e.title).join('、') || '—'
  }
  return <div>
    <div className="scroll-x">
      <table className="cmp">
        <thead><tr><th></th>{plans.map((p, i) => <th key={p.id}><i className="dot" style={{ background: PLAN_COLORS[i % 4] }} />{p.angle}</th>)}</tr></thead>
        <tbody>
          <tr><th>検証</th>{plans.map(p => <td key={p.id}>{p.status === 'ok' ? '通過' : `要対応${p.issues.filter(x => x.kind !== 'idle').length}件`}</td>)}</tr>
          {wishes.map(w => <tr key={w.id}><th>{w.priority === 'must' ? '必須' : 'できれば'}：{w.text}</th>{plans.map(p => <td key={p.id}>{p.wishHits[w.id] ? '○' : '×'}</td>)}</tr>)}
          <tr><th>移動の合計</th>{plans.map(p => <td key={p.id}>{sum(p, dayMove)}分</td>)}</tr>
          <tr><th>1日の徒歩</th>{plans.map(p => <td key={p.id}>{p.days.map(d => (d.walkMeters / 1000).toFixed(1)).join(' / ')} km</td>)}</tr>
          <tr><th>各日の空き</th>{plans.map(p => <td key={p.id}>{p.days.map(d => d.slackMinutes).join(' / ')} 分</td>)}</tr>
          <tr><th>立ち寄り数</th>{plans.map(p => <td key={p.id}>{p.days.map(d => d.stops.length).join(' / ')}</td>)}</tr>
          <tr><th>入場料など</th>{plans.map(p => <td key={p.id}>{p.days.flatMap(d => d.stops).filter(s => s.official?.fee).map(s => `${s.official!.name}：${s.official!.fee}`).join('、') || '公式情報の取得後に表示'}</td>)}</tr>
          <tr><th>宿</th>{plans.map(p => <td key={p.id}>{p.days.slice(0, -1).map(d => { if (!d.hotelsFetchedAt) return '未検索'; const yen = d.hotels.map(h => h.minCharge).filter((x): x is number => !!x); return `${d.hotels.length}件${yen.length ? `（楽天${Math.min(...yen).toLocaleString()}円〜）` : ''}` }).join(' / ') || '日帰り'}</td>)}</tr>
          <tr><th>見頃・イベント</th>{plans.map(p => <td key={p.id}>{evText(p)}</td>)}</tr>
        </tbody>
      </table>
    </div>
    <p className="note">交通費は乗換案内で確認してください。食事の予算帯は入力した希望に沿って選んでいます。</p>
    <GoogleRouteMap routes={routes} height={360} />
    {nDays > 1 && <div className="box">
      <h3>日ごとに案を選んで組み合わせる</h3>
      {picks.map((pid, i) => <label key={i}>{i + 1}日目
        <select value={pid} onChange={e => setPicks(ps => ps.map((x, j) => (j === i ? e.target.value : x)))}>{plans.map(p => <option key={p.id} value={p.id}>{p.angle}</option>)}</select>
      </label>)}
      <button className="primary" disabled={busy} onClick={() => onCombine(picks)}>組み合わせて検証する</button>
    </div>}
  </div>
}

