// 旅の当日の「いま・つぎ」。保存してある予定（区間の分数・調べた便・滞在の分）だけから、残りの時刻を計算する。通信はしない。
import type { Conditions, Day, Leg, Plan, Stop } from '../types'
import { checkOpen } from './hours'
import { peek } from './live'
import { CHECKIN_BY, noRoute, rideAt, rideLabel, showTime } from './schedule'
import { addDays, dow, fromMin, jst, toMin } from './time'

/** その日の起点（玄関口か宿）と、最終日の終点（玄関口）の印 */
export const START = '__start__', END = '__end__'

/** 使う人が知らせた「いまいる所・出た時刻・飛ばす所」。予定そのものは変えないので、旅行とは別に端末に置く（当日だけ使う） */
export interface Mark {
  plan: string
  date: string
  /** いまいる所か、最後に出た所。無ければ、予定の時刻どおりに進んでいるとみなす */
  id?: string
  /** 出た時刻（since があるときは、そこにいると知らせた時刻） */
  at?: string
  /** まだそこにいるとき：着いた時刻。滞在の分だけいて出るものとし、過ぎたら、いま出るものとして計算する */
  since?: string
  skip: string[]
}

export interface Row {
  id: string
  stop?: Stop
  leg?: Leg
  /** 使う便（調べた時刻）。間に合わないとき・前の場所を飛ばしたときは使わない */
  ride?: Stop['transitIn']
  /** 前の場所を飛ばしたとき：飛ばした場所を通る長さ（分）と、その手段。まっすぐ行けば、これより長くはならない */
  via?: { minutes: number; mode: Leg['mode'] }
  arrive: number
  depart: number
  approx: boolean
  /** もう済んだか、通り過ぎた所 */
  past: boolean
  skipped: boolean
}
/** ride は、調べた便に乗れないもの */
export interface Problem { id: string; text: string; ride?: boolean }
export interface Forecast {
  /** before：初日、玄関口に着く前／stay：いる／move：next へ移動中／done：その日の予定が済んだ */
  state: 'before' | 'stay' | 'move' | 'done'
  /** いまいる所（stay）か、出てきた所（move）。START・END もある */
  here: string
  /** そこを出る時刻（stay）か、出た時刻（move） */
  leave: number
  /** いると知らせてもらった所を、出るはずだった時刻 */
  due?: number
  /** これから行く所に、営業時間をまだ見ていない所があるか（圏外で開いたときなど） */
  unchecked: boolean
  rows: Row[]
  next?: Row
  problems: Problem[]
  /** その日の最後に着く時刻の、元の予定からのずれ（分。遅いと正） */
  late: number
}

export function forecast(plan: Plan, di: number, now: number, mark: Mark | null): Forecast {
  const day = plan.days[di], isLast = di === plan.days.length - 1, start = toMin(day.startTime)
  const m = mark?.plan === plan.id && mark.date === day.date ? mark : null
  const list: { id: string; stop?: Stop; leg?: Leg; fixed?: Stop['transitIn']; stay: number; arrive: number; depart: number; approx: boolean }[] = day.stops.map((s, i) => ({ id: s.id, stop: s, leg: day.legs[i], fixed: s.transitIn, stay: s.stayMin, arrive: toMin(s.arrive ?? day.startTime), depart: toMin(s.depart ?? s.arrive ?? day.startTime), approx: !!s.approx }))
  if (!isLast && day.lodging) { const s = day.lodging, t = toMin(s.arrive ?? CHECKIN_BY); list.push({ id: s.id, stop: s, leg: day.lodgingLeg, fixed: s.transitIn, stay: 0, arrive: t, depart: t, approx: !!s.approx }) }
  if (isLast && day.returnLeg) { const t = toMin(day.endTime) - day.slackMinutes; list.push({ id: END, leg: day.returnLeg, fixed: day.returnTransit, stay: 0, arrive: t, depart: t, approx: !!day.returnApprox }) }

  const skip = new Set(m?.skip.filter(id => day.stops.some(s => s.id === id)))
  const found = m?.id && m.at ? (m.id === START ? -1 : list.findIndex(x => x.id === m.id)) : -1
  const told = !!m?.at && (m.id === START || found >= 0) // 知らせてもらった所が、まだ予定にあるか
  const k = told ? found : -1
  const due = told && m!.since ? toMin(m!.since) + (k >= 0 ? list[k].stay : 0) : undefined
  const staying = due !== undefined
  const left = !told ? start : staying ? Math.max(now, due) : toMin(m!.at!)
  const lost: Problem[] = []
  let rows: Row[]
  if (!told && !skip.size) rows = list.map(x => ({ ...row(x), arrive: x.arrive, depart: x.depart, approx: x.approx, past: false, skipped: false, ride: x.leg?.mode === 'train' ? x.fixed : undefined }))
  else {
    let t = left, approx = told ? false : !!day.startApprox
    let via: Row['via']
    rows = list.map((x, i) => {
      if (i <= k) return { ...row(x), arrive: x.arrive, depart: i === k ? left : x.depart, approx: i < k && x.approx, past: i < k, skipped: skip.has(x.id) && i !== k }
      const min = x.leg?.minutes ?? 0
      const through: Row['via'] = { minutes: (via?.minutes ?? 0) + min, mode: via?.mode === 'train' || !x.leg ? via?.mode ?? 'walk' : x.leg.mode === 'walk' ? via?.mode ?? 'walk' : x.leg.mode }
      // 飛ばす所：滞在だけをやめ、前後の区間は足したまま使う（まっすぐ行く道は新しく調べない）
      if (skip.has(x.id)) { via = through; return { ...row(x), arrive: x.arrive, depart: x.depart, approx: x.approx, past: false, skipped: true } }
      const r: Omit<Row, 'arrive' | 'depart' | 'approx'> = { ...row(x), via: via && through, past: false, skipped: false, ride: x.leg?.mode === 'train' && !via ? x.fixed : undefined }
      if (r.ride) {
        const { dep, arr } = rideAt(t, r.ride)
        if ((dep ?? arr) >= t) { t = arr; approx = false } else {
          lost.push({ id: x.id, ride: true, text: `${rideLabel(dep, arr)}の便に間に合わない${approx ? 'かもしれない' : ''}` })
          r.ride = undefined; t += min; approx = true
        }
      } else { t += r.via?.minutes ?? min; approx ||= !!via || !!x.leg?.estimated || (!!x.leg && noRoute(x.leg)) }
      via = undefined
      const arrive = t
      t += x.stay
      return { ...r, arrive, depart: t, approx }
    })
  }

  // いまどこか。「いる」と知らせてもらったら、出たと聞くまでそこにいるとみなす。ほかは時刻で進める
  const ahead = rows.filter((r, i) => i > k && !r.skipped)
  const last = list.length ? list.at(-1)!.id : ''
  const ends = (id: string) => id === last && (id === END || id === day.lodging?.id) // その日の最後に着く所（宿か玄関口）
  let state: Forecast['state'] = 'move', here = told ? m!.id! : START, leave = left
  if (staying) state = 'stay'
  else if (!told && now < start) { state = di === 0 ? 'before' : 'stay' }
  else for (const r of ahead) {
    if (r.arrive > now) break
    here = r.id; leave = r.depart; state = now < r.depart || ends(r.id) ? 'stay' : 'move'
  }
  const at = rows.findIndex(r => r.id === here)
  rows.forEach((r, i) => { if (i < at || (i === at && state === 'move')) r.past = true })
  const next = rows.find((r, i) => i > at && !r.skipped)
  if (state === 'move' && !next) state = 'done'
  if (here === END && now >= toMin(day.endTime)) state = 'done'

  const problems: Problem[] = []
  for (const r of rows) {
    if (r.past || r.skipped) continue
    if (r.id !== here) problems.push(...lost.filter(x => x.id === r.id)) // もう着いているなら、便の話は済んでいる
    const t = showTime(fromMin(r.arrive), r.approx)
    if (r.id === END) {
      const slack = toMin(day.endTime) - r.arrive, dep = showTime(day.endTime, day.endApprox)
      if (here !== END && slack < 15) problems.push({ id: END, text: slack < 0 ? `${dep}発に間に合わない（${t}着）` : `${dep}発まで${r.approx ? '約' : ''}${slack}分しかない（${t}着）` })
    } else if (r.id === day.lodging?.id) {
      const by = Math.min(toMin(CHECKIN_BY), toMin(day.endTime))
      if (here !== r.id && r.arrive > by) problems.push({ id: r.id, text: `着くのが${t}になる（${fromMin(by)}までの想定）` })
    } else {
      const o = checkOpen(peek(r.stop!.placeId)?.periods, dow(day.date), r.id === here ? Math.max(r.arrive, now) : r.arrive, r.depart)
      if (!o.ok) problems.push({ id: r.id, text: `${o.reason}（${t}〜${showTime(fromMin(r.depart), r.approx)}）` })
    }
  }
  const end = rows.filter(r => !r.skipped).at(-1)
  const unchecked = rows.some(r => r.stop && r.stop.kind !== 'lodging' && !r.past && !r.skipped && !peek(r.stop.placeId))
  return { state, here, leave, due, unchecked, rows, next, problems, late: end && end.id === last ? end.arrive - list.at(-1)!.arrive : 0 }
}
const row = ({ id, stop, leg }: { id: string; stop?: Stop; leg?: Leg }) => ({ id, stop, leg })

/** いまいる所を、遅くともいつまでに出れば、あとの予定に間に合うか（5分きざみ）。4時間いても平気か、もう間に合わないものがあれば undefined */
export function latestLeave(plan: Plan, di: number, now: number, mark: Mark | null): number | undefined {
  const f = forecast(plan, di, now, mark)
  if (f.state !== 'stay' || f.problems.length || !f.next) return
  const from = Math.max(now, f.leave)
  let ok: number | undefined
  for (let t = from; t <= from + 240; t = Math.floor(t / 5) * 5 + 5) {
    if (forecast(plan, di, t, left(plan, di, f.here, t, mark)).problems.length) return ok
    ok = t
  }
}

/** これから行く所を1か所飛ばして、間に合わないものが減る案。必須・固定の所は勧めない。全部間に合うようになる案があれば、それだけを、滞在の短いものから3つまで */
export function skipIdeas(c: Conditions, plan: Plan, di: number, now: number, mark: Mark | null): { stop: Stop; after: Forecast; rest: number }[] {
  const f = forecast(plan, di, now, mark)
  if (!f.problems.length) return []
  const must = new Set(c.wishes.filter(w => w.priority === 'must' && w.placeId).map(w => w.placeId))
  const ideas = f.rows.filter(r => r.stop && r.stop.kind !== 'lodging' && !r.past && !r.skipped && r.id !== f.here && !r.stop.pinned && !must.has(r.stop.placeId))
    .map(r => {
      const after = forecast(plan, di, now, skipped(plan, di, r.id, mark))
      // 乗れない便は、その便に乗れるようになったときだけ片付いたとみなす（便の行き先や、乗る前の所を飛ばして、便ごと無くなっただけのものは数え続ける）
      const gone = f.problems.filter(p => p.ride && !after.problems.some(q => q.ride && q.id === p.id) && !after.rows.find(x => x.id === p.id)?.ride)
      return { stop: r.stop!, after, rest: after.problems.length + gone.length }
    })
    .filter(x => x.rest < f.problems.length)
    .sort((a, b) => a.rest - b.rest || a.stop.stayMin - b.stop.stayMin)
  return ideas.filter(x => x.rest === ideas[0].rest).slice(0, 3)
}

// ---------- 使う人が知らせたこと ----------

const base = (plan: Plan, di: number, m: Mark | null): Mark => (m && m.plan === plan.id && m.date === plan.days[di].date ? m : { plan: plan.id, date: plan.days[di].date, skip: [] })
/** いま、ここを出た */
export const left = (plan: Plan, di: number, id: string, now: number, m: Mark | null): Mark => ({ ...base(plan, di, m), id, at: fromMin(now), since: undefined })
/** いま、ここにいる。予定ではもう着いているころなら予定どおりに着いたものとし、早く着いたなら今着いたものとする */
export function staying(plan: Plan, di: number, id: string, now: number, m: Mark | null): Mark {
  const r = forecast(plan, di, now, m).rows.find(x => x.id === id)
  const since = r ? Math.min(r.arrive, now) : id === START && di > 0 ? toMin(plan.days[di].startTime) : now
  return { ...base(plan, di, m), id, at: fromMin(now), since: fromMin(since) }
}
export const skipped = (plan: Plan, di: number, id: string, m: Mark | null): Mark => { const b = base(plan, di, m); return { ...b, skip: [...new Set([...b.skip, id])] } }

/**
 * その日の予定を直したとき、印を合わせる。いる所・出た所だけを外したなら、その前の所を同じ時刻に出たものとする（遅れを忘れない）。
 * そこまでに済んだ所が入れ替わったとき・1日を作り直したときは、どこまで済んだか分からないので消す
 */
export function followEdit(before: Day, after: Day, m: Mark): Mark | null {
  if (!m.id || m.id === START || m.id === END || m.id === before.lodging?.id || m.date !== after.date) return m
  const was = before.stops.map(s => s.id), is = after.stops.map(s => s.id), k = was.indexOf(m.id)
  if (k < 0) return m
  if (is.includes(m.id)) {
    // 済んだ所の後ろに行っていない所が残り、前に入り込んでいなければ、そのまま
    const done = was.slice(0, k), now = is.slice(0, is.indexOf(m.id))
    return now.every(id => done.includes(id)) && done.every(id => now.includes(id) || !is.includes(id)) ? m : null
  }
  return was.every(id => id === m.id || is.includes(id)) && is.slice(0, k).every((id, i) => id === was[i]) ? { ...m, id: was[k - 1] ?? START, since: undefined } : null
}

/** もう行った所（いまいる所も。飛ばした所と宿は含まない） */
export const doneStops = (f: Forecast): string[] => f.rows.filter(r => r.stop && r.stop.kind !== 'lodging' && !r.skipped && (r.past || r.id === f.here)).map(r => r.id)

/** 旅の当日に1日を作り直すときの注文。もう行った所は残し、飛ばすと決めた所は入れない */
export function remakeToday(plan: Plan, di: number, now: number, m: Mark | null) {
  const f = forecast(plan, di, now, m), ids = doneStops(f), skip = f.rows.filter(r => r.skipped).map(r => r.id)
  return ids.length || skip.length ? { ids, skip, now: fromMin(now) } : undefined
}

/**
 * 旅の当日に、足した・作り直した所が、もう過ぎた時刻に入ったとき、行ったものとして扱わないための印。最後に行った所を、いま出たものとする。
 * 過ぎた時刻に入っていなければ、いまの印のまま。was は手直しの前の予定とその印
 */
export function startFromNow(was: { plan: Plan; mark: Mark | null }, plan: Plan, di: number, now: number, m: Mark | null): Mark | null {
  const old = new Set(was.plan.days[di].stops.map(s => s.id)), day = plan.days[di]
  if (day.stops.every(s => old.has(s.id))) return m
  const done = doneStops(forecast(was.plan, di, now, was.mark))
  const early = forecast(plan, di, now, m).rows.some(r => r.stop && r.stop.kind !== 'lodging' && !r.skipped && !done.includes(r.id) && (r.past || r.arrive <= now))
  return early ? left(plan, di, day.stops.filter(s => done.includes(s.id)).at(-1)?.id ?? START, now, m) : m
}

const KEY = 'tabi-today'
const isTime = (x: unknown) => x === undefined || (typeof x === 'string' && /^\d\d:\d\d$/.test(x))
export function loadMark(): Mark | null {
  try { const m = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return m && typeof m.plan === 'string' && typeof m.date === 'string' && Array.isArray(m.skip) && (m.id === undefined || typeof m.id === 'string') && isTime(m.at) && isTime(m.since) ? m : null } catch { return null }
}
export function storeMark(m: Mark | null) { try { if (m) localStorage.setItem(KEY, JSON.stringify(m)); else localStorage.removeItem(KEY) } catch { /* 控えられなくても、画面では使える */ } }

/** きょうが旅行の何日目か（0から）と、その日の0時からの分。日付をまたいでも前の日の予定が済んでいなければ、朝5時まではその日のまま（24時を超えた分で返す）。旅行の日でなければ null */
export function todayOf(plan: Plan, mark: Mark | null, iso = new Date().toISOString()): { di: number; now: number } | null {
  const [date, hhmm] = jst(iso).split(' '), now = toMin(hhmm), of = (d: string) => plan.days.findIndex(x => x.date === d)
  const y = now < 5 * 60 ? of(addDays(date, -1)) : -1
  if (y >= 0) {
    const f = forecast(plan, y, now + 1440, mark)
    if (f.state !== 'done' && !(f.state === 'stay' && !f.next)) return { di: y, now: now + 1440 }
  }
  const di = of(date)
  return di < 0 ? null : { di, now }
}

/** 旅の最中か（最終日に玄関口を出たあとは含まない） */
export function onTrip(plan: Plan, mark: Mark | null): boolean {
  const t = todayOf(plan, mark)
  return !!t && !(t.di === plan.days.length - 1 && forecast(plan, t.di, t.now, mark).state === 'done')
}

/** 道順（Googleマップのリンク。出発地を書かないと、開いた端末の今いる所からになる）。リンクだけなので費用はかからない */
export function directionsUrl(to: { name: string; lat?: number; lng?: number; placeId?: string }, mode?: Leg['mode']) {
  const at = Number.isFinite(to.lat) && Number.isFinite(to.lng) ? `${to.lat},${to.lng}` : to.name
  const q = new URLSearchParams({ api: '1', destination: at, ...(to.placeId ? { destination_place_id: to.placeId } : {}), travelmode: mode === 'car' ? 'driving' : mode === 'walk' ? 'walking' : 'transit' })
  return `https://www.google.com/maps/dir/?${q}`
}
