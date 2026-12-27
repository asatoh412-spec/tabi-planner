import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { deleteSpotRec, exportRecords, importRecords, listPrefRecs, listSpotRecs, listTripLogs, listTrips, newId, savePrefRec, saveSpotRec, saveTripRecord } from '../db'
import { MAP_VIEWBOX, PREF_PATHS } from '../data/japanMap'
import { LEVELS, LEVEL_COLORS, LEVEL_POINTS, RATE_STEPS, keptItems, listName, loadSpots, mergeSpots, prefOf, prefStats, rateColor, recordItems, tripMarks, type PrefStat, type RecordItem } from '../lib/records'
import { canLeave, useUnsaved } from '../lib/leave'
import { fetchLive, known, learnWords, peek, useLive, wordOf } from '../lib/live'
import { coordOf } from '../lib/schedule'
import { addDays, fmtDate, fmtSpan, today } from '../lib/time'
import { KIND } from '../lib/words'
import TripReview from './TripReview'
import type { Conditions, PrefLevel, PrefRecord, PrefSpots, SpotRecord, Trip, TripLog, TripLogItem } from '../types'

type Mode = 'rate' | 'level'
/** 日付を入れずに作った旅行もあるので、日付は条件ではなく予定から取る */
const daysOf = (t: Trip) => (t.plans.find(p => p.id === t.adoptedPlanId) ?? t.plans[0])?.days ?? []
const CATS = ['自然', '寺社', '城・史跡', '街並み・建物', '博物館・美術館', '温泉', '公園・庭園', '祭り・体験', 'その他']

/** 記録の中で開いている画面（県の名所、旅行のあとの記録を付ける・見返す）。端末の「戻る」で地図に戻れるよう、App の画面の移り変わりに入れる */
export type RecordsSub = { pref: number } | { trip: string } | { log: string }

export default function Records({ sub, open: openSub, back, onNext }: { sub?: RecordsSub; open: (s: RecordsSub) => void; back: () => void; /** この条件で、次の旅の画面を開く */ onNext: (c: Conditions) => void }) {
  const [data, setData] = useState<PrefSpots[] | null>(null)
  const [spots, setSpots] = useState<SpotRecord[]>([])
  const [prefs, setPrefs] = useState<PrefRecord[]>([])
  const [logs, setLogs] = useState<TripLog[]>([])
  const [trips, setTrips] = useState<Trip[]>([])
  const [mode, setMode] = useState<Mode>(() => { try { return (localStorage.getItem('tabi-rec-mode') as Mode) || 'rate' } catch { return 'rate' } })
  const pref = sub && 'pref' in sub ? sub.pref : null, logTrip = sub && 'trip' in sub ? sub.trip : null
  // 開いた画面は頭から見せ、地図の画面に戻ったら元の位置に戻す（県を続けて見るとき、毎回探し直さないように）
  const mapY = useRef(0)
  const open = (s: RecordsSub) => { if (!sub) mapY.current = scrollY; openSub(s) }
  useLayoutEffect(() => { if (!sub) scrollTo(0, mapY.current) }, [sub])
  const setPref = (pref: number) => open({ pref })
  const reload = async () => { setSpots(await listSpotRecs()); setPrefs(await listPrefRecs()); setLogs(await listTripLogs()); const ts = await listTrips(); ts.forEach(t => learnWords(t.conditions.wishes)); setTrips(ts) }
  const [ready, setReady] = useState(false) // 記録を読み終えたか
  const [failed, setFailed] = useState(false)
  const after = useRef<HTMLHeadingElement>(null)
  useEffect(() => { loadSpots().then(setData, () => setFailed(true)); reload().finally(() => setReady(true)) }, [])
  useEffect(() => { try { localStorage.setItem('tabi-rec-mode', mode) } catch { /* 保存できなくても続行 */ } }, [mode])
  const stats = useMemo(() => (data ? prefStats(data, spots, prefs, logs) : new Map<number, PrefStat>()), [data, spots, prefs, logs])
  if (failed) throw new Error('名所リストを読み込めませんでした') // App の LoadGuard が案内を出す
  if (!data) return <section className="page"><p className="note">名所リストを読み込んでいます…</p></section>

  // 県のメモの欄は、開いたときの記録を初期値にする。読み終える前に出すと空の欄になり、次の保存で前のメモが消える
  if (pref && !ready) return <section className="page"><p className="note">記録を読み込んでいます…</p></section>
  if (pref) return <PrefDetail p={data.find(x => x.code === pref)!} stat={stats.get(pref)!} recs={spots} rec={prefs.find(x => x.code === pref)} logs={logs} onBack={back} onLog={log => open({ log })} onChange={reload} onLocal={r => setSpots(xs => [...xs.filter(x => x.id !== r.id), r])} />
  const trip = logTrip ? trips.find(t => t.id === logTrip) : undefined
  if (trip) return <TripRecorder trip={trip} data={data} log={logs.find(l => l.tripId === trip.id)} logs={logs} recs={spots} onBack={back} onSaved={reload} />

  const log = sub && 'log' in sub ? logs.find(l => l.tripId === sub.log) : undefined
  if (log) { const t = trips.find(x => x.id === log.tripId); return <TripReview key={log.tripId} log={log} trip={t} data={data} onBack={back} onEdit={t && daysOf(t).length ? () => open({ trip: t.id }) : undefined} onNext={onNext} /> }

  const all = [...stats.values()]
  const total = all.reduce((a, s) => a + s.total, 0), visited = all.reduce((a, s) => a + s.visited, 0)
  const points = all.reduce((a, s) => a + LEVEL_POINTS[s.level], 0)
  const fill = (code: number) => { const s = stats.get(code); return !s ? LEVEL_COLORS[0] : mode === 'rate' ? rateColor(s.rate) : LEVEL_COLORS[s.level] }
  const done = trips.filter(t => daysOf(t)[0]?.date <= today()).map(t => ({ id: t.id, name: t.name, start: daysOf(t)[0].date, end: daysOf(t).at(-1)!.date, log: logs.find(l => l.tripId === t.id), trip: true }))
  // 旅行を一覧から消したあとや、別の端末で記録だけを読み込んだときも、付けた記録は見られるようにする
  const only = logs.filter(l => !done.some(t => t.id === l.tripId)).map(l => ({ id: l.tripId, name: l.tripName, start: l.start, end: l.end, log: l, trip: trips.some(t => t.id === l.tripId) }))
  const past = [...done, ...only].sort((a, b) => b.start.localeCompare(a.start))

  return (
    <section className="page records">
      <h1>旅の記録</h1>
      <div className="rec-summary">
        <div><b>{visited}</b><span>/{total}</span><small>名所（{total ? Math.round((visited / total) * 100) : 0}%）</small></div>
        <div><b>{points}</b><span>/188</span><small>経県値</small></div>
        <div><b>{all.filter(s => s.level >= 2).length}</b><span>/47</span><small>降り立った県</small></div>
      </div>
      {past.length > 0 && <button className="link" onClick={() => after.current?.scrollIntoView()}>旅行のあとの記録（{past.length}件{past.some(t => !t.log) && `・未記録${past.filter(t => !t.log).length}件`}）↓</button>}
      <div className="seg">
        <button className={mode === 'rate' ? 'on' : ''} onClick={() => setMode('rate')}>名所の制覇率</button>
        <button className={mode === 'level' ? 'on' : ''} onClick={() => setMode('level')}>県との関わり（経県値）</button>
      </div>
      <svg className="jp-map" viewBox={MAP_VIEWBOX} role="img" aria-label="都道府県の色分け地図">
        <rect x="1" y="1" width="372" height="258" className="inset" onClick={() => setPref(47)}><title>沖縄県</title></rect>
        <text x="8" y="22" className="inset-label">沖縄県</text>
        {PREF_PATHS.map(p => {
          const s = stats.get(p.code)
          return <path key={p.code} d={p.d} fill={fill(p.code)} onClick={() => setPref(p.code)}>
            <title>{p.name}：{mode === 'rate' ? `${s?.visited ?? 0}/${s?.total ?? 0}` : LEVELS[s?.level ?? 0].label}</title>
          </path>
        })}
      </svg>
      <div className="legend">
        {mode === 'rate'
          ? RATE_STEPS.map(s => <span key={s.label}><i style={{ background: s.color }} />{s.label}</span>)
          : LEVELS.map(l => <span key={l.v}><i style={{ background: LEVEL_COLORS[l.v] }} />{l.label}</span>)}
      </div>
      <p className="note">地図か下の県名を押すと、名所のチェックリストとメモを開きます。</p>
      <div className="pref-grid">
        {data.map(p => {
          const s = stats.get(p.code)!
          return <button key={p.code} onClick={() => setPref(p.code)} style={{ borderLeftColor: fill(p.code) }}>
            <span>{p.name.replace(/[都府県]$/, '')}</span><small>{mode === 'rate' ? `${s.visited}/${s.total}` : LEVELS[s.level].short}</small>
          </button>
        })}
      </div>

      <h2 ref={after}>旅行のあとの記録</h2>
      {past.length === 0 && <p className="note">出発日を過ぎた旅行がここに出ます。</p>}
      <ul className="list">
        {past.map(t => <li key={t.id}>
          <span><b>{t.name}</b><br /><small className="note">{fmtSpan(t.start, t.end)}{t.log ? `・${t.log.items.filter(i => i.visited).length}か所` : '・未記録'}{!t.trip && '・記録だけ'}</small></span>
          {t.log ? <button style={{ marginLeft: 'auto' }} onClick={() => open({ log: t.id })}>見返す</button>
            : <button className="primary" style={{ marginLeft: 'auto' }} onClick={() => open({ trip: t.id })}>記録する</button>}
        </li>)}
      </ul>

      <Backup onImported={reload} />
      <p className="credit">地図：地球地図日本（国土地理院）を加工。名所リスト：各県の観光公式サイト・旅行情報サイトなど（各名所の「出典」から確認できます）。</p>
    </section>
  )
}

function PrefDetail({ p, stat, recs, rec, logs, onBack, onLog, onChange, onLocal }: { p: PrefSpots; stat: PrefStat; recs: SpotRecord[]; rec?: PrefRecord; logs: TripLog[]; onBack: () => void; onLog: (tripId: string) => void; onChange: () => void; onLocal: (r: SpotRecord) => void }) {
  const [cat, setCat] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [memo, setMemo] = useState(rec?.memo ?? '')
  const [add, setAdd] = useState('')
  useEffect(() => { scrollTo(0, 0) }, [])
  const was = useRef(new Map<string, { date?: string; on: string }>()) // きょう、この画面で外した印の日付（押し間違いで外したときに戻す）
  const byId = new Map(recs.map(r => [r.id, r]))
  const items: { id: string; name: string; city?: string; cat?: string; src?: string; r?: SpotRecord }[] = [
    ...p.spots.map(s => ({ ...s, r: byId.get(s.id) })),
    ...recs.filter(r => r.custom && r.pref === p.code).map(r => ({ id: r.id, name: r.custom!.name, city: r.custom!.city, cat: r.custom!.cat ?? 'その他', r })),
  ]
  const shown = items.filter(x => (showHidden || !x.r?.hidden) && (!cat || x.cat === cat))
  const put = async (id: string, patch: Partial<SpotRecord>) => {
    const cur = byId.get(id) ?? { id, pref: p.code, visited: false }
    const next = { ...cur, ...patch }
    onLocal(next) // 画面はすぐ変える
    try { await saveSpotRec(next) } catch { onChange() } // 残せなかったら、画面も保存されている状態に戻す（知らせは App が出す）
  }
  const setLevel = async (v: PrefLevel) => { await savePrefRec({ code: p.code, memo, level: v }); onChange() }
  const myLogs = logs.filter(l => l.items.some(i => i.pref === p.code) || l.extraPrefs?.some(x => x.code === p.code))
  return (
    <section className="page records">
      <button className="link" onClick={onBack}>← 地図に戻る</button>
      <h1>{p.name}</h1>
      <p className="note">名所 {stat.visited}/{stat.total}（{Math.round(stat.rate * 100)}%）・{LEVELS[stat.level].label}</p>
      <div className="rate-bar"><i style={{ width: `${stat.rate * 100}%` }} /></div>

      <h2>この県との関わり</h2>
      <div className="seg wrap">
        {LEVELS.map(l => <button key={l.v} className={stat.level === l.v ? 'on' : ''} disabled={l.v < stat.autoLevel} onClick={() => setLevel(l.v)}>{l.label}</button>)}
      </div>
      {stat.autoLevel > 0 && <p className="note">名所や旅行の記録から「{LEVELS[stat.autoLevel].label}」になっています。それより下には下げられません。</p>}
      <label>この県のメモ<textarea rows={2} value={memo} onChange={e => setMemo(e.target.value)} onBlur={() => savePrefRec({ code: p.code, level: rec?.level, memo }).then(onChange)} placeholder="思い出、次に行きたい所など" /></label>

      <h2>名所のチェックリスト</h2>
      <div className="row wrap">
        <button className={`chipbtn ${!cat ? 'on' : ''}`} onClick={() => setCat(null)}>すべて</button>
        {CATS.filter(c => items.some(x => x.cat === c)).map(c => <button key={c} className={`chipbtn ${cat === c ? 'on' : ''}`} onClick={() => setCat(cat === c ? null : c)}>{c}</button>)}
      </div>
      <ul className="spot-list">
        {shown.map(x => <li key={x.id} className={x.r?.hidden ? 'hidden' : ''}>
          <label className="check"><input type="checkbox" checked={!!x.r?.visited} onChange={e => {
            // 外したら日付も外す。残すと、あとで本当に行って付けたときに、前の日付になる
            if (!e.target.checked) { was.current.set(x.id, { date: x.r?.date, on: today() }); put(x.id, { visited: false, date: undefined }); return }
            const w = was.current.get(x.id)
            put(x.id, { visited: true, date: x.r?.date ?? (w?.on === today() ? w.date : undefined) ?? today() })
          }} />
            <span><b>{x.name}</b> <small className="note">{x.city}・{x.cat}{x.r?.date && x.r.visited ? `・${x.r.date}` : ''}</small>{x.r?.memo && <small className="memo">{x.r.memo}</small>}</span></label>
          <button className="ghost small" onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? '閉じる' : 'メモ'}</button>
          {open === x.id && <div className="spot-edit">
            <div className="grid2">
              <label>行った日<input type="date" value={x.r?.date ?? ''} onChange={e => put(x.id, { date: e.target.value || undefined })} /></label>
            </div>
            <label>メモ<textarea rows={2} defaultValue={x.r?.memo ?? ''} onBlur={e => put(x.id, { memo: e.target.value || undefined })} /></label>
            <div className="row wrap">
              {x.src && <a href={x.src} target="_blank" rel="noreferrer">出典</a>}
              <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${x.name} ${x.city ?? ''}`)}`} target="_blank" rel="noreferrer">Googleマップで見る</a>
              {x.r?.custom
                ? <button className="link" onClick={async () => { if (confirm(`「${x.name}」を消しますか`)) { await deleteSpotRec(x.id); onChange() } }}>消す</button>
                : <button className="link" onClick={() => put(x.id, { hidden: !x.r?.hidden })}>{x.r?.hidden ? 'リストに戻す' : 'リストから外す（制覇率に数えない）'}</button>}
            </div>
          </div>}
        </li>)}
      </ul>
      {items.some(x => x.r?.hidden) && <button className="link" onClick={() => setShowHidden(!showHidden)}>{showHidden ? '外した名所を隠す' : '外した名所も表示する'}</button>}
      <div className="row">
        <input value={add} onChange={e => setAdd(e.target.value)} placeholder="名所を自分で足す（例：〇〇の滝）" />
        <button disabled={!add.trim()} onClick={async () => { await saveSpotRec({ id: `c:${newId()}`, pref: p.code, visited: false, custom: { name: add.trim(), cat: cat ?? 'その他' } }); setAdd(''); onChange() }}>足す</button>
      </div>

      {myLogs.length > 0 && <><h2>この県に関わる旅行</h2>
        <ul className="list">{myLogs.map(l => <li key={l.tripId}><span><button className="link" onClick={() => onLog(l.tripId)}>{l.tripName}</button> <small className="note">{fmtSpan(l.start, l.end)}</small>{l.memo && <><br /><small>{l.memo}</small></>}</span></li>)}</ul></>}
      {p.sources.length > 0 && <p className="credit">この県のリストの主な出典：{p.sources.slice(0, 4).map((u, i) => <a key={i} href={u} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>{new URL(u).hostname}</a>)}</p>}
    </section>
  )
}

/** 旅行のあとに、採用した案の立ち寄り先と宿から、実際に行った所にチェックを付ける */
function TripRecorder({ trip, data, log, logs, recs, onBack, onSaved }: { trip: Trip; data: PrefSpots[]; log?: TripLog; logs: TripLog[]; recs: SpotRecord[]; onBack: () => void; onSaved: () => Promise<void> }) {
  const plan = trip.plans.find(p => p.id === trip.adoptedPlanId) ?? trip.plans[0]
  const [items, setItems] = useState(() => recordItems(plan, log))
  useEffect(() => { scrollTo(0, 0) }, [])
  const [memo, setMemo] = useState(log?.memo ?? '')
  const [extra, setExtra] = useState(log?.extraPrefs ?? [])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [saved, setSaved] = useState(false)
  // 保存していない変更があるか。保存している間は、保存中の内容から変えた分だけを数える
  const sign = (xs: RecordItem[]) => JSON.stringify([xs.map(x => [x.visited, x.memo || '']), memo, [...extra].sort((a, b) => a.code - b.code).map(e => [e.code, e.level])])
  const now = sign(items)
  const [stored, setStored] = useState(now)
  const [saving, setSaving] = useState('')
  useUnsaved(now !== stored && now !== saving, now !== stored)
  const cur = useRef(now)
  cur.current = now
  const shown = useRef(true)
  useEffect(() => { shown.current = true; return () => { shown.current = false } }, [])
  // 今の案の名前が分かったら（下の一覧が取りに行った分を待つだけ）、場所の番号が違う同じ名所をまとめる。まとめただけでは「保存していない変更」にしない
  const merge = useRef<(names: Map<string, string | undefined>) => void>(() => {})
  merge.current = names => { const next = mergeSpots(items, data, x => names.get(x.placeId)); if (next !== items) { setItems(next); if (now === stored) setStored(sign(next)) } }
  useEffect(() => {
    if (!items.some(x => x.former && x.spot)) return
    let off = false
    Promise.all(items.filter(x => !x.former).map(async x => [x.placeId, (await known(x.placeId).catch(() => null))?.name ?? x.stop?.official?.name] as const)).then(ns => { if (!off) merge.current(new Map(ns)) })
    return () => { off = true }
  }, [])
  const upd = (i: number, patch: Partial<TripLogItem>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  async function save() {
    setBusy(true); setSaving(now); setSaved(false); setMsg('行った場所の県を調べています…')
    try { await saveAll() } catch (e) { setMsg((e as Error).message) } finally { setBusy(false); setSaving('') }
  }
  async function saveAll() {
    const { out, hits, marks, left, oldDates } = await tripMarks(trip.id, keptItems(items), x => addDays(plan.days[0].date, x.day), x => (x.stop ? coordOf(x.stop) : null), recs, logs, data, prefOf, { fetch: fetchLive, known })
    const matched = [...new Set(hits.filter(h => marks.some(m => m.id === h.id && m.visited)).map(h => h.name))]
    await saveTripRecord({ tripId: trip.id, tripName: trip.name, start: plan.days[0].date, end: plan.days.at(-1)!.date, items: out, memo: memo || undefined, extraPrefs: extra.length ? extra : undefined, savedAt: new Date().toISOString() }, marks)
    setStored(now)
    await onSaved() // 一覧と地図の集計を読み直す（このあと「← 戻る」で出ても、記録済みになっているように）
    const noPref = out.filter(x => x.visited && !x.pref).length
    const namesOf = (rs: SpotRecord[]) => rs.map(r => data.find(d => d.code === r.pref)?.spots.find(s => s.id === r.id)?.name ?? '名所').join('、')
    if (!shown.current) return // 待っている間にほかの画面へ移ったら、その画面を閉じない
    const more = cur.current !== now // 保存している間に変えた分は、まだ保存していない
    if (!more && !matched.length && !noPref && !left.length && !oldDates.length) { onBack(); return }
    setSaved(true)
    setMsg([more ? '記録を保存しました。保存している間に変えた所は、まだ保存していません。もう一度「記録を保存」を押してください' : '', matched.length ? `名所リストにも印を付けました：${matched.join('、')}` : '', noPref ? `${noPref}か所は県を調べられず、地図の色に入っていません。つながる所でもう一度「記録を保存」を押すと調べ直します` : '', left.length ? `行ったかどうかを確かめられない名所の印は、そのまま残しました：${namesOf(left)}。外すときは、地図で県を選んで名所のチェックを外してください` : '', oldDates.length ? `行った日を確かめられず、前の日付を残しました：${oldDates.map(r => `${namesOf([r])} ${r.date}`).join('、')}。違うときは、地図で県を選んで名所の「メモ」から直してください` : ''].filter(Boolean).join('。'))
  }

  return (
    <section className="page records">
      <button className="link" onClick={() => canLeave() && onBack()}>← 戻る</button>
      <h1>{trip.name}の記録</h1>
      <p className="note">実際に行った所にチェックを付けてください。宿に泊まった県は「泊まった」、行った所の県は「歩いた」になり、名所リストに同じ名前があれば印が付きます。</p>
      <button className="link" onClick={() => setItems(items.map(x => (x.former ? x : { ...x, visited: true })))}>全部行った</button>
      {plan.days.map((d, di) => <div key={di} className="box">
        <h3>{di + 1}日目 {d.date}</h3>
        <ul className="spot-list">
          {items.map((x, i) => (x.at ?? x.day) !== di || x.former ? null : <TripItem key={i} x={x} data={data} date={x.at === undefined ? '' : addDays(plan.days[0].date, x.day)} onChange={patch => upd(i, patch)} />)}
        </ul>
      </div>)}
      {items.some(x => x.former) && <div className="box">
        <h3>前の案の場所</h3>
        <p className="note">今の案には無い、前に付けた記録です。チェックを外して保存すると、記録とメモから外れます。</p>
        <ul className="spot-list">
          {items.map((x, i) => x.former && <FormerItem key={i} x={x} data={data} date={addDays(plan.days[0].date, x.day)} onChange={patch => upd(i, patch)} />)}
        </ul>
      </div>}
      <h2>通っただけ・乗り換えで降りた県</h2>
      <div className="row wrap">
        {extra.map((e, i) => <span key={i} className="chip">{data.find(d => d.code === e.code)?.name}・{LEVELS[e.level].label}<button className="ghost" onClick={() => setExtra(extra.filter((_, j) => j !== i))}>×</button></span>)}
      </div>
      <ExtraPref data={data} onAdd={e => setExtra([...extra.filter(x => x.code !== e.code), e])} />
      <label>旅行全体のメモ<textarea rows={3} value={memo} onChange={e => setMemo(e.target.value)} placeholder="良かったこと、次に生かすこと" /></label>
      <div className="row">
        <button className="primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '記録を保存'}</button>
        {saved && <button onClick={() => canLeave() && onBack()}>戻る</button>}
      </div>
      {msg && <p className="note">{msg}</p>}
    </section>
  )
}

/** 今の案に無い所。名前は手元にあるもの（見返す画面で取ったもの・名所リスト・希望の言葉）だけで出す（新しく取りに行くと、費用が増える） */
function FormerItem({ x, data, date, onChange }: { x: RecordItem; data: PrefSpots[]; date: string; onChange: (p: Partial<TripLogItem>) => void }) {
  const [, redraw] = useState(0)
  useEffect(() => { let off = false; known(x.placeId).then(c => { if (c && !off) redraw(n => n + 1) }); return () => { off = true } }, [x.placeId])
  return <li>
    <label className="check"><input type="checkbox" checked={x.visited} onChange={e => onChange({ visited: e.target.checked })} />
      <span><b>{peek(x.placeId)?.name ?? wordOf(x.placeId) ?? listName(x.spot, data) ?? `${KIND[x.kind]}（名前は「見返す」で出ます）`}</b> <small className="note">{x.day + 1}日目 {fmtDate(date)}{x.kind === 'lodging' ? '・宿' : ''}</small></span></label>
    {(x.visited || x.former === 'memo') && <input className="memo-in" value={x.memo ?? ''} onChange={e => onChange({ memo: e.target.value })} placeholder="メモ（任意）" />}
  </li>
}

function TripItem({ x, data, date, onChange }: { x: RecordItem; data: PrefSpots[]; /** 記録の日が、今の案の日と違うときの日付 */ date: string; onChange: (p: Partial<TripLogItem>) => void }) {
  const live = useLive(x.placeId)
  return <li>
    <label className="check"><input type="checkbox" checked={x.visited} onChange={e => onChange({ visited: e.target.checked })} />
      <span><b>{live?.name ?? x.stop?.official?.name ?? wordOf(x.placeId) ?? (x.kind === 'sight' ? listName(x.spot, data) : undefined) ?? '（名前を取得中）'}</b> <small className="note">{[x.kind === 'lodging' && '宿', date && `前の記録は ${x.day + 1}日目 ${fmtDate(date)}`].filter(Boolean).join('・')}</small></span></label>
    {x.visited && <input className="memo-in" value={x.memo ?? ''} onChange={e => onChange({ memo: e.target.value })} placeholder="メモ（任意）" />}
  </li>
}

function ExtraPref({ data, onAdd }: { data: PrefSpots[]; onAdd: (e: { code: number; level: PrefLevel }) => void }) {
  const [code, setCode] = useState(0)
  const [level, setLevel] = useState<PrefLevel>(1)
  return <div className="row wrap">
    <select value={code} onChange={e => setCode(Number(e.target.value))}><option value={0}>県を選ぶ</option>{data.map(d => <option key={d.code} value={d.code}>{d.name}</option>)}</select>
    <select value={level} onChange={e => setLevel(Number(e.target.value) as PrefLevel)}>{LEVELS.filter(l => l.v > 0).map(l => <option key={l.v} value={l.v}>{l.label}</option>)}</select>
    <button disabled={!code} onClick={() => { onAdd({ code, level }); setCode(0) }}>足す</button>
  </div>
}

/** 記録の控え（ファイルに書き出す・読み込む）。APIキーは含めない */
function Backup({ onImported }: { onImported: () => void }) {
  const [msg, setMsg] = useState('')
  return <div className="box">
    <h3>記録の控え・別の端末へ移す</h3>
    <p className="note">記録はこの端末の中にだけあります。ときどき書き出して控えを取ってください。APIキーは含まれません。</p>
    <div className="row wrap">
      <button onClick={async () => {
        const blob = new Blob([JSON.stringify(await exportRecords())], { type: 'application/json' })
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `tabi-records-${today()}.json`; a.click(); URL.revokeObjectURL(a.href)
      }}>書き出す</button>
      <label className="filebtn">読み込む<input type="file" accept="application/json,.json" onChange={async e => {
        const f = e.target.files?.[0]; if (!f) return
        try { const x = JSON.parse(await f.text()); if (x?.kind !== 'tabi-records') throw new Error(); await importRecords(x); setMsg('読み込みました（同じ名所・旅行の記録は読み込んだ方で上書き）'); onImported() } catch (err) { setMsg((err as Error).name === 'QuotaExceededError' ? '空き容量が足りず、読み込めませんでした（記録は読み込む前のままです）' : '読み込めませんでした（このアプリで書き出したファイルか確認してください）') }
        e.target.value = ''
      }} /></label>
    </div>
    {msg && <p className="note">{msg}</p>}
  </div>
}
