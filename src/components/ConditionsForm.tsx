import { useEffect, useRef, useState } from 'react'
import DestinationPicker from './DestinationPicker'
import { deletePreset, getSettings, listAreas, listPresets, newId, savePreset } from '../db'
import { gsiGeocode, placesLocate } from '../api/clients'
import { USUAL, fillUsual, gateKey, gateMoved, gateNext, gateOf, gateReady, gateState, liveAngles, type GateWas, type UsualKey } from '../lib/draft'
import { autoGateway, distanceKm } from '../lib/geo'
import { timeProblem } from '../lib/generate'
import { isEnter } from '../lib/key'
import { PACE_LIMITS } from '../lib/schedule'
import { fmtNights, fmtSpan, heldEnd, heldOf, isPast, nightsOf, type Held } from '../lib/time'
import { emptyConditions, normalizeConditions, type Conditions, type MapArea, type Mode, type Pace, type Preset, type Priority, type Wish } from '../types'

const PRI: { v: Priority; label: string }[] = [
  { v: 'must', label: '必須' }, { v: 'want', label: 'できれば' }, { v: 'auto', label: 'おまかせ' }, { v: 'exclude', label: '除外' },
]
const ANGLES = ['バランス', '移動少なめ', '食事重視', 'ゆとり重視']

interface OriginCand { title: string; sub: string; coord: { lat: number; lng: number }; source: 'gsi' | 'google'; placeId?: string; km?: number }

export interface StartRequest { name: string; conditions: Conditions; withEvents: boolean }

/** 入力中の控え。wish は、欄に打って、まだ追加していない希望。from は、旅行から開いたときの、その旅行の条件（lib/draft.ts の chosen） */
export type Draft = StartRequest & { from?: string; wish?: { text: string; priority: Priority }; /** 出発日を消している間の、元の出発日と泊数（読み込み直しても、選び直したときに泊数を保つため） */ held?: Held; /** まだ触っていない「いつもの条件」の欄（新しい旅行だけ）。設定を変えて戻ったときに入れ直す */ usual?: UsualKey[]; /** 玄関口を決めたときの、最初の行き先 */ gateFor?: string; /** 玄関口を探したが無かった行き先（戻るたびに探し直さない） */ gateMiss?: string; /** 消した玄関口 */ gateWas?: GateWas }

const sameText = (a: string, b: string) => a.normalize('NFKC') === b.normalize('NFKC')

export default function ConditionsForm({ initial, step, onStep, onStart, onDraft }: { initial?: Draft; step: number; onStep: (k: number) => void; onStart: (r: StartRequest) => void; onDraft?: (d: Draft) => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [c, setC] = useState<Conditions>(initial ? normalizeConditions(initial.conditions) : emptyConditions())
  const [areas, setAreas] = useState<MapArea[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [originQ, setOriginQ] = useState(c.origin?.label ?? '')
  const [originMsg, setOriginMsg] = useState('')
  const [wishText, setWishText] = useState(initial?.wish?.text ?? '')
  const [wishPri, setWishPri] = useState<Priority>(initial?.wish?.priority ?? 'must')
  const [wishAdded, setWishAdded] = useState<Wish>()
  /** 入ってきた日付（前の旅・「よく使う条件」・控え）。過ぎていれば、出発日を選び直したときに泊数を保って帰る日も動かす。帰る日や日時を自分で変えたら、やめる */
  const [held, setHeld] = useState<Held | null>(() => heldOf(c.start, c.end) ?? initial?.held ?? null)
  const [withEvents, setWithEvents] = useState(initial?.withEvents ?? true)
  const [usual, setUsual] = useState<UsualKey[]>(() => (initial ? initial.usual ?? [] : [...USUAL]))
  const [gateFor, setGateFor] = useState(() => initial?.gateFor ?? gateOf(c))
  const [gateMiss, setGateMiss] = useState(initial?.gateMiss ?? '')
  const [gateWas, setGateWas] = useState(initial?.gateWas)
  useEffect(() => { onDraft?.({ name, conditions: c, withEvents, ...(initial?.from ? { from: initial.from } : {}), ...(wishText.trim() ? { wish: { text: wishText, priority: wishPri } } : {}), ...(held && !c.start ? { held } : {}), ...(usual.length ? { usual } : {}), ...(gateFor ? { gateFor } : {}), ...(gateMiss ? { gateMiss } : {}), ...(gateWas ? { gateWas } : {}) }) }, [name, c, withEvents, wishText, wishPri, held, usual, gateFor, gateMiss, gateWas])

  // 新しい旅行では「いつもの条件」（設定タブ）を初期値として入れる。先に条件の画面を開いてから設定を決めて戻ったときも、まだ触っていない欄には入れる
  const untouched = useRef(usual)
  untouched.current = usual
  useEffect(() => { if (usual.length) getSettings().then(st => setC(x => fillUsual(x, st, untouched.current, !!initial))) }, [])
  useEffect(() => { listAreas().then(setAreas) }, [c.areaIds.join(',')])
  useEffect(() => { listAreas().then(a => { setAreas(a); if (!c.areaIds.length && a.length === 1) setC(x => ({ ...x, areaIds: [a[0].id] })) }); listPresets().then(setPresets) }, [])

  const touch = (...keys: UsualKey[]) => setUsual(ks => (ks.some(k => keys.includes(k)) ? ks.filter(k => !keys.includes(k)) : ks))
  const upd = (p: Partial<Conditions>) => { if ('home' in p || 'plane' in p) mine.current = true; touch(...USUAL.filter(k => k in p)); setC(x => ({ ...x, ...p })) }
  const str = (v: string) => (v.trim() ? v : null)

  const [originCands, setOriginCands] = useState<OriginCand[]>([])
  const [gwBusy, setGwBusy] = useState(false)
  const [gwEdit, setGwEdit] = useState(false)
  const [homeEdit, setHomeEdit] = useState(false)
  const [timeDetail, setTimeDetail] = useState(false)
  const [times, setTimes] = useState({ leave: '07:00', ret: '21:00', home: false })
  useEffect(() => { getSettings().then(st => setTimes({ leave: st.leaveTime || '07:00', ret: st.returnTime || '21:00', home: !!st.home && (st.homeTravelBasis ?? true) })) }, [])

  /**
   * 日付だけ選べば、時刻はいつもの時刻（家を基準）か、家が未設定なら玄関口10時着・17時発にする。決めてある時刻は、日付を変えても残す。
   * 空の日付（消したときや、打っている途中で「2月31日」のようになったとき）は未定にする。前の日付に戻すと、続きが打てなくなる
   */
  const kept = useRef<{ start: string | null; end: string | null }>({ start: null, end: null })
  function setDates(d1: string, d2: string) {
    const k = kept.current = { start: c.start ?? kept.current.start, end: c.end ?? kept.current.end }
    const sb = c.startBasis ?? (times.home ? 'home' : 'gateway')
    const eb = k.end ? c.endBasis ?? 'gateway' : sb // 帰りの時刻を残すときは、その基準（玄関口を出る／家に着く）も残す
    setC(x => ({
      ...x,
      start: d1 ? `${d1}T${k.start ? k.start.slice(11, 16) : sb === 'home' ? times.leave : '10:00'}` : null,
      end: d2 ? `${d2}T${k.end ? k.end.slice(11, 16) : eb === 'home' ? times.ret : '17:00'}` : null,
      startBasis: sb, endBasis: eb,
    })) // 日付を選んだだけでは、時刻の基準を触ったことにしない
  }

  /** 出発日が帰る日を追い越したら、帰る日も合わせる。打っている途中の日付で動かした分は、次の変更で元の帰る日から考え直す */
  const moved = useRef<{ to: string; from: string } | null>(null)
  const [redate, setRedate] = useState(false) // 日付を選び直したあとも、その段にいる間は欄を出しておく（打っている途中で消さない）
  const past = isPast(c.start) && c.start! >= '1000' /* 年を打っている途中は、まだ知らせない */, stay = nightsOf(c.start, c.end)
  const keeps = held && isPast(held.from) ? fmtNights(held.nights) : ''
  useEffect(() => { setRedate(false); scrollTo(0, 0) /* 前の段の位置のままだと、出発日の欄や知らせが上に隠れる */ }, [step])
  function setStartDate(v: string) {
    const cur = c.end?.slice(0, 10) ?? ''
    if (keeps) { moved.current = null; setDates(v, heldEnd(held, v) ?? cur); return }
    const want = moved.current?.to === cur ? moved.current.from : cur
    if (v && want < v) { moved.current = { to: v, from: want }; setDates(v, v) }
    else { if (v) moved.current = null; setDates(v, v ? want : cur) }
  }

  const usualTime = c.start?.slice(11, 16) === (c.startBasis === 'home' ? times.leave : '10:00') && c.end?.slice(11, 16) === (c.endBasis === 'home' ? times.ret : '17:00')
  const problem = timeProblem(c, c.homeTravelMin ?? c.homeTravelEst ?? 0)

  // 行き先が決まったら、玄関口（近くの駅）を自動で選ぶ。手で選んだ玄関口は変えず、行き先が変わったら確かめる。
  // 前の行き先のために自動で選んだものは、選び直せなければ消す（残すと、違う駅から始まる案を作り、費用がかかる）
  const gate = gateState(c, gateFor)
  const [gwMiss, setGwMiss] = useState<'' | 'miss' | 'off'>('') // 探したが選べなかった／圏外で探せなかった
  const [gwTry, setGwTry] = useState(0)
  const asked = useRef(false) // ボタンで選び直す
  const mine = useRef(false) // この画面で自宅か飛行機を変えた
  const cutOff = useRef<{ asked: boolean } | null>(null) // 圏外で、1回も探せなかった。つながったら、その1回分だけ探す
  const search = () => { asked.current = true; setGwTry(n => n + 1) }
  useEffect(() => {
    const f = () => { const x = cutOff.current; if (x) { cutOff.current = null; asked.current = x.asked; setGwTry(n => n + 1) } }
    addEventListener('online', f)
    return () => removeEventListener('online', f)
  }, [])
  useEffect(() => {
    const first = areas.find(a => a.id === c.areaIds[0])
    if (!first) return
    const key = gateKey(c), byMe = asked.current
    asked.current = false; cutOff.current = null
    const next = gateNext(c, gateFor, { asked: byMe, mine: mine.current, miss: gateMiss, was: gateWas })
    setGwMiss(next === 'missed' ? 'miss' : '')
    if (next === 'back') {
      const { car, ...old } = gateWas!
      setGateFor(first.id)
      setC(x => ({ ...x, ...old, ...(car !== (x.mode === 'car') ? { homeTravelEst: null, homeTravelSource: null } : {}), originAuto: true }))
    }
    if (next !== 'search') return
    let stale = false
    setGwBusy(true)
    const timer = setTimeout(async () => {
      const off = !navigator.onLine
      const st = await getSettings().catch(() => null)
      const o = st && await autoGateway(st, first, { home: c.home ?? st.home, plane: !!c.plane }).catch(() => null)
      if (stale) return
      setGwBusy(false)
      if (o) {
        setGateFor(first.id); setGateMiss('')
        setC(x => (x.origin && !x.originAuto && x.origin !== c.origin ? x /* 選んでいる間に手で決めたものは変えない */ : { ...x, ...(x.origin?.placeId !== o.placeId ? { homeTravelEst: null, homeTravelSource: null } : {}), origin: o, originAuto: true, originAutoFor: key }))
        return
      }
      // 探している途中で切れたときは、もう数えられているかもしれないので、自動では探し直さない
      if (off && !navigator.onLine) cutOff.current = { asked: byMe }
      else if (navigator.onLine && st?.googleKey) setGateMiss(first.id)
      setGwMiss(cutOff.current ? 'off' : 'miss')
      if (!c.origin || !c.originAuto || gateFor === first.id) return // 行き先は同じ（自宅などを変えただけ）か、自分で選んだものなら、今の玄関口のまま
      const was = c.origin.label
      setOriginQ(q => (q === was ? '' : q))
      if (c.originAutoFor) setGateWas({ origin: c.origin, originAutoFor: c.originAutoFor, homeTravelEst: c.homeTravelEst, homeTravelSource: c.homeTravelSource, car: c.mode === 'car' })
      setC(x => (!x.origin || !x.originAuto ? x : { ...x, origin: null, originAutoFor: undefined, homeTravelEst: null, homeTravelSource: null }))
    }, 1200)
    return () => { stale = true; clearTimeout(timer); setGwBusy(false) }
  }, [c.areaIds.join(','), areas.length, c.home, c.plane, gwTry])
  const gateNew = gateMoved(c), missed = gwMiss && !gwBusy && <p className="err" role="status">{gwMiss === 'off' ? '圏外なので、選び直せませんでした。つながると選び直します。' : '選び直せませんでした（近くに駅が見つからないか、電波が届いていません）。'}</p>
  const gateAsk = c.origin && (gate === 'ask' ? <div className="box warn-box">
    <p role="status">行き先が変わりました。玄関口は、前に自分で選んだ「{c.origin.label}」のままです。</p>
    {missed}
    <div className="row wrap"><button disabled={gwBusy} onClick={() => { setGwMiss(''); cutOff.current = null; setGateFor(c.areaIds[0]) }}>このまま使う</button><button disabled={gwBusy} onClick={search}>{gwBusy ? '選んでいます…' : '行き先から選び直す'}</button></div>
  </div> : gate === 'ok' && gateNew && !gwBusy && <div className="box">
    <p role="status">{gateNew === 'home' ? '自宅が変わりました。' : '「行き帰りに飛行機も使う」が変わりました。'}玄関口は「{c.origin.label}」のままです。このままでも作れます。</p>
    {missed}
    <button onClick={search}>玄関口を選び直す</button>
  </div>)
  /** 先に条件の画面を開いてから、設定で自宅を決めて戻った。時刻の基準は、押したときだけ家にする */
  const homeAsk = times.home && c.home && c.startBasis !== 'home' && usual.includes('startBasis') && <p className="note">自宅が入りました。時刻は、玄関口に着く時刻が基準のままです。 <button className="link small" onClick={() => upd({ startBasis: 'home', endBasis: 'home', ...(c.start ? { start: `${c.start.slice(0, 10)}T${times.leave}` } : {}), ...(c.end ? { end: `${c.end.slice(0, 10)}T${times.ret}` } : {}), homeTravelEst: null, homeTravelSource: null })}>家を出る時刻を基準にする</button></p>

  // 選び直している間に作ると、前の玄関口（または玄関口なし）で作ってしまう
  const gwWait = gwBusy && (!c.origin || !!c.originAuto)

  const finding = useRef(false)
  const [originBusy, setOriginBusy] = useState(false)
  async function findOrigin() {
    if (finding.current) return // 探している間の二重押しで、有料の検索を2回しない
    setOriginMsg(''); setOriginCands([])
    if (!originQ.trim()) return
    const area = areas.find(a => c.areaIds.includes(a.id))
    if (!area) { setOriginMsg('先に範囲を選んでください（近い候補を優先するため）'); return }
    const out: OriginCand[] = [], failed: string[] = []
    finding.current = true; setOriginBusy(true)
    try {
      const st = await getSettings()
      if (st.googleKey) {
        const g = await placesLocate(st, originQ, area.center, 50000)
        g.forEach(x => out.push({ title: x.name, sub: x.address ?? '', coord: x.location, source: 'google', placeId: x.id }))
      }
    } catch (e) { failed.push(`Googleでの検索に失敗：${(e as Error).message}`) }
    try {
      const r = await gsiGeocode(originQ)
      r.slice(0, 10).forEach(x => out.push({ title: x.title, sub: '国土地理院 住所検索', coord: x.coord, source: 'gsi' }))
    } catch (e) { if (!out.length) failed.push((e as Error).message) /* Google の候補があれば、住所検索の失敗は知らせない */ }
    finding.current = false; setOriginBusy(false)
    out.forEach(x => { x.km = distanceKm(area.center, x.coord) })
    out.sort((a, b) => a.km! - b.km!)
    setOriginMsg(failed.join('。') || (out.length ? '' : '見つかりませんでした'))
    setOriginCands(out.slice(0, 6))
  }

  function pickOrigin(x: OriginCand) {
    const area = areas.find(a => c.areaIds.includes(a.id))
    upd({ origin: { label: x.title, coord: x.coord, source: x.source, placeId: x.placeId, fetchedAt: x.source === 'google' ? new Date().toISOString() : undefined }, originAuto: false, homeTravelEst: null, homeTravelSource: null }); setGwEdit(false); setGateFor(c.areaIds[0])
    setOriginCands([])
    const far = area && x.km! > area.radiusKm * 3 + 20
    setOriginMsg(`設定：${x.title}（範囲の中心から${x.km!.toFixed(1)}km）${far ? '　※範囲からかなり離れています。合っているか確認してください' : ''}`)
  }

  /** 欄の希望を足す。同じ希望が既にあれば増やさず、選んだ区分に合わせる。変わったら、その希望を返す */
  function addWish(): Wish | undefined {
    const text = wishText.trim()
    setWishText('')
    const old = c.wishes.find(w => sameText(w.text, text))
    if (!text || old?.priority === wishPri) return
    const w: Wish = { id: newId(), text, ...old, priority: wishPri }
    upd({ wishes: old ? c.wishes.map(x => (x === old ? w : x)) : [...c.wishes, w] })
    return w
  }
  // 段を移ったとき（端末の「戻る」でも）、「追加」を押していない希望が欄に残っていれば、一緒に足して知らせる
  const at = useRef(step)
  useEffect(() => {
    if (at.current === step) return
    at.current = step
    const w = addWish()
    setWishAdded(w)
    if (w) scrollTo(0, 0) // 知らせは上に出る
  }, [step])
  // 確認の画面に来たら、選べなくなった「○○を優先」を外す。希望を直している途中では外さない（消して入れ直す間に、ほかの選択まで消えるため）
  useEffect(() => { if (step === 3) setC(x => { const angles = liveAngles(x); return angles.length === x.angles.length ? x : { ...x, angles } }) }, [step])

  const musts = c.wishes.filter(w => w.priority === 'must')
  const angleOptions = [...ANGLES, ...(musts.length >= 2 ? musts.map(m => `${m.text}を優先`) : [])]
  const toggleAngle = (a: string) => upd({ angles: c.angles.includes(a) ? c.angles.filter(x => x !== a) : c.angles.length >= 3 ? c.angles : [...c.angles, a] })

  const chosenAreas = areas.filter(a => c.areaIds.includes(a.id))
  const STEPS = ['行き先', '日程と移動', '希望', '確認して作る']
  const canNext = step !== 0 || c.areaIds.length > 0
  const fmtStart = c.start ? fmtSpan(c.start, c.start).split('〜')[0] : ''
  /** 作り始めると費用がかかるので、過ぎた日付なら先に確かめる。行った旅を「記録」に残すために作ることもあるので、止めはしない（押したときの日付で見る。画面を開いたまま日が変わることがある） */
  function start() {
    if (isPast(c.start) && !confirm(`出発日（${fmtStart}）は過ぎています。この日付のまま作りますか？\n行った旅を「記録」に残すときなどは、このまま作れます（費用はいつもと同じだけかかります）。`)) { setRedate(true); scrollTo(0, 0); return }
    onStart({ name: name || chosenAreas.map(a => a.name).join('・') || '旅行', conditions: c, withEvents })
  }

  return (
    <section className="page">
      <ol className="stepper">{STEPS.map((t, k) => <li key={t} className={k === step ? 'on' : k < step ? 'done' : ''}><button onClick={() => (k <= step || c.areaIds.length) && onStep(k)}>{k + 1}. {t}</button></li>)}</ol>
      {wishAdded && <p className="note" role="status">希望に入れました：{PRI.find(p => p.v === wishAdded.priority)!.label}「{wishAdded.text}」</p>}

      {step === 0 && <>
        <h1>どこへ行きますか</h1>
      {presets.length > 0 && <div className="row">
        <span className="note">よく使う条件：</span>
        {presets.map(p => <span key={p.id} className="chip"><button className="link" onClick={() => { setHeld(heldOf(p.conditions.start, p.conditions.end)); setUsual([]); mine.current = false; setGateMiss(''); setGateWas(undefined); setGateFor(gateOf(normalizeConditions(p.conditions))); setC({ ...emptyConditions(), ...structuredClone(p.conditions), wishes: [...p.conditions.wishes.filter(w => !wishAdded || !sameText(w.text, wishAdded.text)).map(w => ({ ...w, id: newId() })), ...(wishAdded ? [wishAdded] : []) /* いま知らせた希望は残す */] }); setOriginQ(p.conditions.origin?.label ?? '') }}>{p.name}</button><button className="ghost" aria-label={`「${p.name}」を削除`} onClick={async () => { if (!confirm(`「${p.name}」を、よく使う条件から削除しますか`)) return; await deletePreset(p.id); setPresets(await listPresets()) }}>×</button></span>)}
      </div>}

        <DestinationPicker areaIds={c.areaIds} onChange={(ids, swap) => {
          // 同じ行き先の写しに替わっただけなら、玄関口は選び直さない（取得が増える）
          if (swap) { const to = (g?: string) => (g === swap.from ? swap.to : g); setGateFor(to); setGateMiss(g => to(g) ?? ''); setGateWas(w => (w?.originAutoFor?.startsWith(`${swap.from}|`) ? { ...w, originAutoFor: swap.to + w.originAutoFor.slice(swap.from.length) } : w)) }
          setC(x => ({ ...x, areaIds: ids, ...(swap && x.originAutoFor?.startsWith(`${swap.from}|`) ? { originAutoFor: swap.to + x.originAutoFor.slice(swap.from.length) } : {}) }))
        }} />
      {gateAsk}
      {c.origin && !gwEdit
        ? <p>玄関口：<b>{c.origin.label}</b>{gwWait ? <span className="note">（選び直しています…）</span> : c.originAuto && <span className="note">（行き先から自動で選びました）</span>} <button className="link small" onClick={() => { setOriginMsg(''); setGwEdit(true) }}>変える</button></p>
        : <><label>現地の玄関口（初日に着き、最終日に出る駅・空港など）</label>
      <div className="row">
        <input value={originQ} onChange={e => setOriginQ(e.target.value)} onKeyDown={e => isEnter(e) && findOrigin()} placeholder="例：田沢湖駅、弘前市表町1-1" />
        <button disabled={originBusy} onClick={findOrigin}>設定</button>
      </div>
      {originCands.length > 0 && <ul className="list">{originCands.map((x, i) => <li key={i}><button className="link" onClick={() => pickOrigin(x)}>{x.title}</button><span className="note">{x.sub}・中心から{x.km!.toFixed(1)}km</span></li>)}</ul>}
      {originCands.some(x => x.source === 'google') && <p className="note">候補の一部の情報：Google Maps</p>}
      </>}
      {!c.origin && gwBusy && <p className="note" role="status">玄関口を、行き先から選んでいます…</p>}
      {!c.origin && gwMiss && !gwBusy && c.areaIds.length > 0 && <p className="err" role="status">{gwMiss === 'off' ? '圏外なので、玄関口を選べませんでした。つながると選び直します。' : 'この行き先の玄関口を選べませんでした（近くに駅が見つからないか、電波が届いていません）。上の欄に駅・空港・港などを入れて「設定」を押してください。玄関口が無くても、片道の分数を入れれば作れます。'} <button className="link small" onClick={search}>もう一度選ぶ</button></p>}
      {originBusy ? <p className="note" role="status">探しています…</p> : originMsg && <p className="note">{originMsg}</p>}

      </>}

      {step === 1 && <>
        <h1>いつ、どう回りますか</h1>
      {problem && <p className="err">{problem}</p>}
      <div className="grid2">
        <label>出発日<input type="date" max="9999-12-31" /* 年を4桁にして、続けて月を打てるようにする */ value={c.start?.slice(0, 10) ?? ''} onChange={e => setStartDate(e.target.value)} /></label>
        {/* 帰る日は、出発日より前でもその場では直さない（キーボードで「10」と打つ途中の「1」で戻され、打てなくなる）。前のままなら上に理由が出て、作れない */}
        <label>帰る日<input type="date" max="9999-12-31" value={c.end?.slice(0, 10) ?? ''} onChange={e => { moved.current = null; setHeld(null); setDates(c.start?.slice(0, 10) || e.target.value, e.target.value) }} /></label>
      </div>
      {past && <p className="err" role="status">出発日（{fmtStart}）は過ぎています。{keeps && `上の「出発日」を選び直すと、${keeps}のまま、帰る日も動きます。`}</p>}
      {c.start && !timeDetail && <p className="note">{c.startBasis === 'home' ? `家を出る ${c.start.slice(11, 16)}` : `玄関口に着く ${c.start.slice(11, 16)}`}・{c.end ? (c.endBasis === 'home' ? `家に着く ${c.end.slice(11, 16)}` : `玄関口を出る ${c.end.slice(11, 16)}`) : ''}{usualTime ? '（いつもの時刻）' : ''} <button className="link small" onClick={() => setTimeDetail(true)}>時刻を細かく指定</button></p>}
      {homeAsk}
      {(timeDetail || !c.start) && <><div className="grid2">
        <div>
          <div className="seg small">
            <button className={c.startBasis !== 'home' ? 'on' : ''} onClick={() => upd({ startBasis: 'gateway' })}>玄関口に着く</button>
            <button className={c.startBasis === 'home' ? 'on' : ''} onClick={() => upd({ startBasis: 'home', homeTravelEst: null })}>家を出る</button>
          </div>
          <label>{c.startBasis === 'home' ? '家を出る日時' : '玄関口に着く日時'}<input type="datetime-local" value={c.start ?? ''} onChange={e => { setTimeDetail(true) /* 打っている途中で欄を畳まない */; setHeld(null); touch('startBasis', 'endBasis'); upd({ start: str(e.target.value) }) }} /></label>
        </div>
        <div>
          <div className="seg small">
            <button className={c.endBasis !== 'home' ? 'on' : ''} onClick={() => upd({ endBasis: 'gateway' })}>玄関口を出る</button>
            <button className={c.endBasis === 'home' ? 'on' : ''} onClick={() => upd({ endBasis: 'home', homeTravelEst: null })}>家に着く</button>
          </div>
          <label>{c.endBasis === 'home' ? '家に着く日時' : '玄関口を出る日時'}<input type="datetime-local" value={c.end ?? ''} onChange={e => { setTimeDetail(true); moved.current = null; setHeld(null); touch('startBasis', 'endBasis'); upd({ end: str(e.target.value) }) }} /></label>
        </div>
      </div>
      {(c.startBasis === 'home' || c.endBasis === 'home') && <label>家⇄玄関口の片道の所要時間（分）<input type="number" min={0} value={c.homeTravelMin ?? ''} onChange={e => upd({ homeTravelMin: Math.round(Number(e.target.value)) > 0 ? Math.round(Number(e.target.value)) : null, homeTravelEst: null })} placeholder="空欄なら目安を自動で調べます" /></label>}
      <p className="note">往復の電車・飛行機の時刻はアプリでは推測しません。家の時刻を基準にした場合、家⇄玄関口の所要時間は自動で目安を調べます。</p></>}

        <h2>移動とペース</h2>
      <div className="seg">
        {([['train', '電車中心'], ['car', '車'], ['walk_transit', '徒歩＋公共交通']] as [Mode, string][]).map(([v, l]) =>
          <button key={v} className={c.mode === v ? 'on' : ''} onClick={() => { const m = c.mode === v ? null : v; upd({ mode: m, ...((m === 'car') !== (c.mode === 'car') ? { homeTravelEst: null, homeTravelSource: null } : {}) }) }}>{l}</button>)}
      </div>
      {c.mode !== 'car' && <label className="check"><input type="checkbox" checked={!!c.plane} onChange={e => upd({ plane: e.target.checked, homeTravelEst: null })} />行き帰りに飛行機も使う（家から遠い行き先なら空港を玄関口にします）</label>}
      <div className="seg">
        {(Object.keys(PACE_LIMITS) as Pace[]).map(p =>
          <button key={p} className={c.pace === p ? 'on' : ''} onClick={() => upd({ pace: c.pace === p ? null : p })}>{PACE_LIMITS[p].label}<small>{PACE_LIMITS[p].stops}か所・{PACE_LIMITS[p].walkKm}km</small></button>)}
      </div>

        {c.home && !homeEdit ? <p className="note">自宅：{c.home} <button className="link small" onClick={() => setHomeEdit(true)}>変える</button></p> : <>
      <label>自宅（往復の乗換案内に使います）<input value={c.home ?? ''} onChange={e => { setHomeEdit(true) /* 1文字目で欄を畳まない */; const h = str(e.target.value); upd({ home: h, homeTravelEst: null, homeTravelSource: null, ...(h && !timeDetail && c.startBasis !== 'home' ? { startBasis: 'home', endBasis: 'home', ...(c.start ? { start: `${c.start.slice(0, 10)}T${times.leave}` } : {}), ...(c.end ? { end: `${c.end.slice(0, 10)}T${times.ret}` } : {}) } : {}) }) }} placeholder="例：中野駅" /></label>
        </>}
      </>}

      {step === 2 && <>
        <h1>希望はありますか</h1>
        <p className="note">空欄でも作れます（おまかせ）。</p>
        <h2>行きたい・行きたくない場所</h2>
      <div className="seg small">
        {PRI.map(p => <button key={p.v} className={wishPri === p.v ? 'on' : ''} onClick={() => setWishPri(p.v)}>{p.label}</button>)}
      </div>
      <div className="row">
        <input value={wishText} onChange={e => setWishText(e.target.value)} onKeyDown={e => isEnter(e) && addWish()}
          placeholder={wishPri === 'auto' ? '例：焼き物の窯元、地酒の飲める店' : wishPri === 'exclude' ? '例：テーマパーク' : '例：弘前城'} />
        <button onClick={addWish}>追加</button>
      </div>
      <ul className="list">
        {c.wishes.map(w => (
          <li key={w.id}>
            <span className={`pri pri-${w.priority}`}>{PRI.find(p => p.v === w.priority)!.label}</span>
            <span>{w.text}</span>
            <button className="ghost" onClick={() => upd({ wishes: c.wishes.filter(x => x.id !== w.id) })}>削除</button>
          </li>
        ))}
      </ul>

        <details className="more" open={!!(c.food || c.lodging || c.budget)}>
          <summary>食事・宿・予算・人数</summary>
      <label>食事の希望<input value={c.food ?? ''} onChange={e => upd({ food: str(e.target.value) })} placeholder="例：郷土料理、地酒、1食3,000円まで" /></label>
      <label>宿の条件<input value={c.lodging ?? ''} onChange={e => upd({ lodging: str(e.target.value) })} placeholder="例：温泉、駅から徒歩10分以内、1泊15,000円まで" /></label>
      <div className="grid2">
        <label>全体の予算感<input value={c.budget ?? ''} onChange={e => upd({ budget: str(e.target.value) })} placeholder="例：5万円" /></label>
        <label>人数<input type="number" min={1} max={10} value={c.adults ?? ''} onChange={e => upd({ adults: Number(e.target.value) >= 1 ? Math.round(Number(e.target.value)) : null })} placeholder="1" /></label>
      </div>

        </details>
      </>}

      {step === 3 && <>
        <h1>この内容で作ります</h1>
        {problem && <p className="err">{problem}</p>}
        {gateAsk}
        {!gwWait && c.areaIds.length > 0 && (gate === 'none' || gate === 'old') && (gateReady(c, gate)
          ? <p className="note" role="status">玄関口が決まっていないので、行き先の範囲の中心から組みます。 <button className="link small" onClick={() => onStep(0)}>玄関口を決める</button></p>
          : <div className="box warn-box">
            <p role="status">玄関口（初日に着き、最終日に出る駅・空港など）が決まっていません。 <button className="link small" onClick={() => onStep(0)}>「1. 行き先」で決める</button></p>
            {gate === 'none' && <><p>近くに駅の無い行き先や車の旅行では、家から行き先までの片道の時間を入れれば作れます。</p>
              <button onClick={() => { setTimeDetail(true); onStep(1) }}>片道の分数を入れる</button></>}
          </div>)}
        {homeAsk}
        {gwWait && <p className="note">玄関口を選び終わると作れます。「1. 行き先」で玄関口を自分で決めれば、待たずに作れます。</p>}
        {(past || redate) && <div className={past ? 'box warn-box' : 'box'}>
          <p role="status">{past ? `出発日（${fmtStart}）は過ぎています。` : `${fmtSpan(c.start, c.end)}${stay !== null ? `・${fmtNights(stay)}` : ''} で作ります。`}</p>
          <label>出発日を選び直す{keeps && `（${keeps}のまま、帰る日も動きます）`}<input type="date" max="9999-12-31" value={c.start?.slice(0, 10) ?? ''} onFocus={() => setRedate(true)} onChange={e => setStartDate(e.target.value)} /></label>
          {past && <p className="note">行った旅を「記録」に残すためなら、このまま作れます。</p>}
        </div>}
        <dl className="summary">
          <dt>行き先</dt><dd>{chosenAreas.map(a => a.name).join('・') || '未選択'}{gwWait ? '（玄関口を選んでいます…）' : c.origin ? `（玄関口：${c.origin.label}）` : ''} <button className="link small" onClick={() => onStep(0)}>変える</button></dd>
          <dt>日程</dt><dd>{[c.start || c.end ? fmtSpan(c.start, c.end) : '未定', c.start && (c.startBasis === 'home' ? `家を${c.start.slice(11, 16)}に出る` : `玄関口に${c.start.slice(11, 16)}着`), c.end && (c.endBasis === 'home' ? `家に${c.end.slice(11, 16)}着` : `玄関口を${c.end.slice(11, 16)}発`)].filter(Boolean).join('・')} <button className="link small" onClick={() => onStep(1)}>変える</button></dd>
          {!!c.homeTravelMin && (c.startBasis === 'home' || c.endBasis === 'home') && <><dt>家から</dt><dd>玄関口まで片道 {c.homeTravelMin}分（手で入れた値。行き先を変えても、この分数で組みます） <button className="link small" onClick={() => { setTimeDetail(true); onStep(1) }}>変える</button></dd></>}
          <dt>移動</dt><dd>{({ train: '電車中心', car: '車', walk_transit: '徒歩＋公共交通' } as Record<string, string>)[c.mode ?? ''] ?? 'おまかせ'}・{c.pace ? PACE_LIMITS[c.pace].label : 'ペースおまかせ'}</dd>
          <dt>希望</dt><dd>{c.wishes.length ? c.wishes.map(w => `${PRI.find(p => p.v === w.priority)!.label}：${w.text}`).join('、') : 'おまかせ'} <button className="link small" onClick={() => onStep(2)}>変える</button></dd>
        </dl>
      <label>旅行の名前<input value={name} onChange={e => setName(e.target.value)} placeholder="例：弘前 秋（空欄なら行き先の名前）" /></label>

        <h2>作り分け（最大3案）</h2>
      <div className="row wrap">
        {angleOptions.map(a => <button key={a} className={`chipbtn ${c.angles.includes(a) ? 'on' : ''}`} onClick={() => toggleAngle(a)}>{a}</button>)}
      </div>
      <p className="note">未選択なら「バランス」の1案。案が増えるほど費用と時間がかかります（1案あたりClaude約70円＋Places・Routesの呼び出し）。</p>
      <label className="check"><input type="checkbox" checked={withEvents} onChange={e => setWithEvents(e.target.checked)} />見頃・イベントもウェブ検索で調べる（約10〜20円）</label>

      </>}

      <div className="row sticky-actions">
        {step > 0 && <button onClick={() => onStep(step - 1)}>戻る</button>}
        {step === 3 && <button onClick={async () => { const n = prompt('この条件の名前'); if (n) { await savePreset({ id: newId(), name: n, conditions: c, savedAt: new Date().toISOString() }); setPresets(await listPresets()) } }}>よく使う条件に保存</button>}
        {step < 3
          ? <button className="primary" disabled={!canNext} onClick={() => onStep(step + 1)}>{step === 0 && !c.areaIds.length ? '行き先を選んでください' : '次へ'}</button>
          : <button className="primary" disabled={!c.areaIds.length || !!problem || gwWait || !gateReady(c, gate)} onClick={start}>{gwWait ? '玄関口を選択中…' : 'プランを作る'}</button>}
      </div>
    </section>
  )
}
