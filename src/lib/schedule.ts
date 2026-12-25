import { routeBetween } from '../api/clients'
import type { Conditions, Day, Issue, Leg, LatLng, Pace, Plan, Settings, Stop } from '../types'
import { checkOpen } from './hours'
import { fetchLive, peek, wordOf } from './live'
import { dow, fromMin, toMin } from './time'
import { transitLinks } from './transit'
import { distanceKm, ensureOrigin } from './geo'

export const PACE_LIMITS: Record<Pace, { stops: number; walkKm: number; label: string }> = {
  relaxed: { stops: 3, walkKm: 6, label: 'ゆったり' },
  standard: { stops: 5, walkKm: 10, label: '標準' },
  packed: { stops: 7, walkKm: 15, label: '詰め込み' },
}

/** 宿に着きたい時刻の上限（その日の終了予定とは別。夕食を宿でとる想定も含め19時） */
export const CHECKIN_BY = '19:00'

/** 2日目以降に宿を出る、いつもの時刻 */
export const dayStart = (c: Conditions) => (c.pace === 'relaxed' ? '10:00' : '09:00')
/** 帰る日に宿を早く出るのは、この時刻まで。発車の時刻が分かっている便には、もっと早くても合わせる（玄関口を出るのがもっと早い日は、その1時間前まで）。それでも間に合わないのは宿が遠すぎるので、指摘に任せる */
const EARLIEST = '07:00'

/** 最終日の帰りの区間（最後の立ち寄り先→玄関口）の便に間に合わないときの印（missed の stopId に使う） */
const RETURN_ID = '__return__'

/** 同じ2点間の経路はセッション中は使い回す（Routes の呼び出し回数を抑える） */
const routeCache = new Map<string, Awaited<ReturnType<typeof routeBetween>>>()
export const apiCount = { routes: 0 }
async function route(s: Settings, a: LatLng, b: LatLng, mode: 'WALK' | 'DRIVE') {
  const k = `${a.lat.toFixed(5)},${a.lng.toFixed(5)}>${b.lat.toFixed(5)},${b.lng.toFixed(5)}:${mode}`
  if (!routeCache.has(k)) { apiCount.routes++; routeCache.set(k, await routeBetween(s, a, b, mode)) }
  return routeCache.get(k)!
}

export function coordOf(stop: Stop): LatLng | null {
  const live = peek(stop.placeId)
  if (live) return live.location
  if (stop.googleCoord) return stop.googleCoord
  return stop.official?.coord ?? null
}
export const knownName = (stop: Stop): string | undefined => stop.official?.name ?? peek(stop.placeId)?.name ?? wordOf(stop.placeId)
export const nameOf = (stop: Stop): string => knownName(stop) ?? '（名称を取得中）'

async function makeLeg(s: Settings, c: Conditions, a: LatLng, b: LatLng, aName: string, bName: string, date: string, hhmm: string): Promise<Leg> {
  if (distanceKm(a, b) < 0.05) return { mode: 'walk', minutes: 0, meters: 0 }
  const mode = c.mode ?? 'walk_transit'
  if (mode === 'car') {
    const r = await route(s, a, b, 'DRIVE')
    return { mode: 'car', minutes: r?.minutes ?? 0, meters: r?.meters, polyline: r?.polyline }
  }
  const walk = await route(s, a, b, 'WALK')
  const walkLimit = mode === 'train' ? 1500 : 2500
  if (walk && walk.meters <= walkLimit) return { mode: 'walk', minutes: walk.minutes, meters: walk.meters, polyline: walk.polyline }
  // 公共交通の区間（電車・バス）：Routesの電車モードは日本で使えない（2026-11-12 実測）ため、車の所要時間×1.3＋待ち10分で仮置きし、乗換案内で確認してもらう
  const drive = await route(s, a, b, 'DRIVE')
  // 徒歩も車も経路が無い（船でしか行けない島など）なら、根拠のない分数を置かない。validatePlan が知らせ、調べた便の時刻は入れられる
  if (!drive && !walk) return { mode: 'train', minutes: 0, transitLinks: transitLinks(aName, bName, a, b, date, hhmm) }
  const minutes = drive ? Math.round(drive.minutes * 1.3) + 10 : Math.round(walk!.minutes / 3)
  // 所要時間の目安は道路の距離から推定しているが、経路は車道ではないので地図には線を引かない（直線で表示）
  return { mode: 'train', minutes, estimated: true, transitLinks: transitLinks(aName, bName, a, b, date, hhmm) }
}

/** 経路が見つからず、0分で計算している区間か */
export const noRoute = (l: Leg) => !l.estimated && l.meters === undefined
/** 予定の一覧に出す区間か。すぐ隣（0分）は出さないが、時間が分からない区間は隠さない */
export const showsLeg = (l: Leg) => l.minutes > 0 || l.mode === 'train' || noRoute(l)
/** 調べた便の、発車から到着までの分数（到着が発車より早ければ翌日の到着）。発車が入っていなければ分からない */
export const rideMin = (l: Leg, transit?: Stop['transitIn']) => (l.mode === 'train' && transit?.depart ? (toMin(transit.arrive) - toMin(transit.depart) + 24 * 60) % (24 * 60) : undefined)
/** 移動にかかる分数。調べた便があれば、目安ではなく便の時刻から出す */
const legTime = (l: Leg, transit?: Stop['transitIn']) => rideMin(l, transit) ?? l.minutes
/** その日の区間と、入っている便の時刻（宿・帰りの玄関口まで） */
const legsOf = (d: Day): [Leg, Stop['transitIn']][] => [...d.legs.map((l, i): [Leg, Stop['transitIn']] => [l, d.stops[i]?.transitIn]), ...(d.lodgingLeg ? [[d.lodgingLeg, d.lodging?.transitIn] as [Leg, Stop['transitIn']]] : []), ...(d.returnLeg ? [[d.returnLeg, d.returnTransit] as [Leg, Stop['transitIn']]] : [])]
/** その日の移動の合計（分） */
export const dayMove = (d: Day) => legsOf(d).reduce((a, [l, t]) => a + legTime(l, t), 0)
/** 家に着く時刻。玄関口を出る時刻から出す（「早めに帰る」は案ごとなので、条件の時刻とは違うことがある） */
export const homeArrive = (c: Conditions, last: Day) => { const m = c.homeTravelMin ?? c.homeTravelEst; return c.endBasis !== 'home' || !c.end ? undefined : m ? showTime(fromMin(toMin(last.endTime) + m)) : c.end.slice(11, 16) }
/** 区間の分数。経路が見つからない区間は「0分」と出さない。調べた便の時刻が入っていれば、「不明」とも出さない（空） */
export const legMin = (l: Leg, transit?: Stop['transitIn']) => (rideMin(l, transit) !== undefined ? `${rideMin(l, transit)}分` : !noRoute(l) ? `${l.estimated ? '約' : ''}${l.minutes}分` : l.mode === 'train' && transit ? '' : '時間は不明')

/** 区間を進める。使用者が乗換案内で調べた時刻があればそれを使い、推定区間のあとは「頃」扱いにする */
function advance(t: number, approx: boolean, leg: Leg, fixed?: { depart?: string; arrive: string }) {
  if (fixed) {
    const { dep, arr } = rideAt(t, fixed)
    const missed = approx || (dep ?? arr) >= t ? null : rideLabel(dep, arr)
    return { t: arr, approx: false, missed }
  }
  return { t: t + leg.minutes, approx: approx || !!leg.estimated || noRoute(leg), missed: null }
}
/** 調べた便の発車・到着を、その日の0時からの分にする。入力は「HH:mm」だけなので、前の予定（t）より12時間以上前の時刻は翌日のものとみなす（23時台のあとの0時台の便など） */
export function rideAt(t: number, fixed: { depart?: string; arrive: string }) {
  const near = (m: number) => { while (t - m > 12 * 60) m += 24 * 60; return m }
  const dep = fixed.depart ? near(toMin(fixed.depart)) : null
  let arr = dep === null ? near(toMin(fixed.arrive)) : toMin(fixed.arrive)
  while (dep !== null && arr < dep) arr += 24 * 60 // 発車23:50→到着00:20
  return { dep, arr }
}
/** 間に合わない便の言い方（発車が入っていなければ、到着の時刻で） */
export const rideLabel = (dep: number | null, arr: number) => `${showTime(fromMin(dep ?? arr))}${dep === null ? '着' : '発'}`

/** 1日分の移動時間・到着出発時刻を計算する（stops の順番と滞在分はそのまま） */
export async function scheduleDay(s: Settings, c: Conditions, day: Day, isLast: boolean): Promise<Day & { missed: { stopId: string; at: string }[] }> {
  await Promise.all([...day.stops, ...(day.lodging ? [day.lodging] : [])].map(st => fetchLive(st.placeId)))
  let t = toMin(day.startTime)
  let approx = !!day.startApprox
  let prev: LatLng = day.startPoint, prevName = day.startPoint.label
  const legs: Leg[] = []
  const stops: Stop[] = []
  const missed: { stopId: string; at: string }[] = []
  let walkMeters = 0
  const go = async (st: Stop) => {
    const here = coordOf(st)
    const leg = here ? await makeLeg(s, c, prev, here, prevName, nameOf(st), day.date, fromMin(t)) : { mode: 'walk' as const, minutes: 0 }
    if (leg.mode === 'walk') walkMeters += leg.meters ?? 0
    const a = advance(t, approx, leg, leg.mode === 'train' ? st.transitIn : undefined)
    if (a.missed) missed.push({ stopId: st.id, at: a.missed })
    t = a.t; approx = a.approx
    const arrive = fromMin(t)
    t += st.stayMin
    if (here) { prev = here; prevName = nameOf(st) }
    return { leg, stop: { ...st, arrive, depart: fromMin(t), approx } }
  }
  for (const st of day.stops) { const r = await go(st); legs.push(r.leg); stops.push(r.stop) }
  let returnLeg: Leg | undefined, lodging: Stop | undefined, lodgingLeg: Leg | undefined, returnApprox: boolean | undefined
  if (!isLast && day.lodging) {
    const r = await go({ ...day.lodging, stayMin: 0 })
    lodging = r.stop; lodgingLeg = r.leg
  }
  if (isLast && c.origin) {
    returnLeg = await makeLeg(s, c, prev, c.origin.coord, prevName, c.origin.label, day.date, fromMin(t))
    if (returnLeg.mode === 'walk') walkMeters += returnLeg.meters ?? 0
    // 帰りの区間も、使用者が調べた時刻があればそれを使う（ほかの区間の transitIn と同じ扱い）
    const a = advance(t, approx, returnLeg, returnLeg.mode === 'train' ? day.returnTransit : undefined)
    if (a.missed) missed.push({ stopId: RETURN_ID, at: a.missed })
    t = a.t
    returnApprox = a.approx
  }
  const end = lodging ? Math.min(toMin(day.endTime), toMin(CHECKIN_BY)) : toMin(day.endTime)
  const next = { ...day, stops, legs, returnLeg, returnApprox, lodging, lodgingLeg, walkMeters, slackMinutes: end - t }
  return { ...next, moveMinutes: dayMove(next), missed }
}

export function validatePlan(c: Conditions, plan: Plan, missed: { dayIndex: number; stopId: string; at: string }[] = []): { issues: Issue[]; wishHits: Record<string, boolean> } {
  const issues: Issue[] = []
  const pace = PACE_LIMITS[c.pace ?? 'standard']
  plan.days.forEach((d, i) => {
    for (const st of d.stops) {
      const live = peek(st.placeId)
      const r = checkOpen(live?.periods, dow(d.date), toMin(st.arrive!), toMin(st.depart!))
      if (!r.ok) issues.push({ dayIndex: i, stopId: st.id, kind: 'closed', text: `${i + 1}日目「${nameOf(st)}」：${r.reason}（${showTime(st.arrive)}〜${showTime(st.depart)}${st.approx ? '、時刻は推定' : ''}）` })
    }
    if (d.slackMinutes < 0) {
      const what = d.lodging ? `宿に着くのが${CHECKIN_BY}（または終了予定）より` : `終了予定${d.endTime}を`
      issues.push({ dayIndex: i, kind: 'over_time', text: `${i + 1}日目：${what}${-d.slackMinutes}分遅い` })
    }
    // 1日の中の移動が3時間を超える区間は、範囲が離れすぎ（別の日・別の玄関口にすべき）
    const longLegs = legsOf(d).map(([l, t]) => legTime(l, t)).filter(m => m > 180)
    if (longLegs.length) issues.push({ dayIndex: i, kind: 'over_time', text: `${i + 1}日目：1回の移動が${Math.max(...longLegs)}分かかる区間がある（場所が離れすぎ。同じ日は近い場所でまとめる）` })
    // 経路が見つからない区間は0分で計算される（船でしか行けない島など）。黙って進めない
    const lost = [...d.legs.map((l, j) => [l, nameOf(d.stops[j]), d.stops[j].transitIn] as const), [d.lodgingLeg, d.lodging && nameOf(d.lodging), d.lodging?.transitIn] as const, [d.returnLeg, c.origin?.label, d.returnTransit] as const].filter(([l, , t]) => l && noRoute(l) && !(l.mode === 'train' && t) /* 調べた便の時刻が入っていれば、それで計算している */)
    for (const [, name] of lost) issues.push({ dayIndex: i, kind: 'other', text: `${i + 1}日目「${name}」への経路が見つからない（移動時間は0分で計算している。行き方を確かめる）` })
    const visits = d.stops.filter(s => s.kind !== 'meal').length
    if (visits > pace.stops) issues.push({ dayIndex: i, kind: 'pace_count', text: `${i + 1}日目：立ち寄り${visits}か所（${pace.label}の上限${pace.stops}）` })
    if (d.walkMeters / 1000 > pace.walkKm) issues.push({ dayIndex: i, kind: 'pace_walk', text: `${i + 1}日目：歩行${(d.walkMeters / 1000).toFixed(1)}km（${pace.label}の上限${pace.walkKm}km）` })
    // 時間が大きく余っている（最終日は玄関口で長く待つ）なら、組み直しで予定を足してもらう。破綻ではないので「要対応」にはしない
    const isLast = i === plan.days.length - 1
    const idleLimit = isLast ? 60 : 150
    if (d.slackMinutes > idleLimit) issues.push({ dayIndex: i, kind: 'idle', text: isLast ? `${i + 1}日目：${d.startPoint && plan.days[i].returnLeg ? '玄関口' : '終点'}に着いてから出発まで約${d.slackMinutes}分あく（玄関口の近くで予定を足せる）` : `${i + 1}日目：宿に着くまで約${d.slackMinutes}分の余裕がある（予定を足せる）` })
    if (isLast && d.slackMinutes >= 0 && d.slackMinutes < 15 && plan.days[i].returnLeg) issues.push({ dayIndex: i, kind: 'over_time', text: `${i + 1}日目：玄関口に着くのが出発の${d.slackMinutes}分前で、乗り遅れの余裕がない` })
    if (i < plan.days.length - 1 && !d.lodging) issues.push({ dayIndex: i, kind: 'other', text: `${i + 1}日目：宿が決まっていない（「その他の操作」の「宿を探し直す」で選べます）` })
  })
  for (const m of missed) {
    if (m.stopId === RETURN_ID) {
      issues.push({ dayIndex: m.dayIndex, kind: 'over_time', text: `${m.dayIndex + 1}日目「${c.origin?.label ?? '玄関口'}」へ向かう便（${m.at}）に、前の予定が終わってからでは間に合わない` })
      continue
    }
    const st = plan.days[m.dayIndex].stops.find(x => x.id === m.stopId) ?? plan.days[m.dayIndex].lodging
    issues.push({ dayIndex: m.dayIndex, stopId: m.stopId, kind: 'over_time', text: `${m.dayIndex + 1}日目「${st ? nameOf(st) : ''}」へ向かう便（${m.at}）に、前の予定が終わってからでは間に合わない` })
  }
  // 同じ場所が2回入っていないか（計算し直しても消えないよう、ここで毎回調べる）
  const seen = new Map<string, number>()
  plan.days.forEach((d, i) => d.stops.forEach(x => {
    const j = seen.get(x.placeId)
    if (j === undefined) seen.set(x.placeId, i)
    else issues.push({ dayIndex: null, kind: 'other', text: j === i ? `${i + 1}日目に「${nameOf(x)}」が重複` : `${j + 1}日目と${i + 1}日目に「${nameOf(x)}」が重複` })
  }))
  const ids = new Set(plan.days.flatMap(d => d.stops.map(s => s.placeId)))
  const wishHits: Record<string, boolean> = {}
  for (const w of c.wishes) {
    if (w.priority !== 'must' && w.priority !== 'want') continue
    const hit = !!w.placeId && ids.has(w.placeId)
    wishHits[w.id] = hit
    if (w.priority === 'must' && !hit) issues.push({ dayIndex: null, kind: 'missing_must', text: `必須「${w.text}」が入っていない` })
  }
  return { issues, wishHits }
}

/**
 * 調べた便の時刻（transitIn・returnTransit）は「前の場所→この場所」の区間のもの。
 * 並べ替え・入れ替え・宿の変更などで前後の場所が変わった区間の時刻は捨てる（残すと、別の区間の便で計算してしまう）。
 */
export function dropStaleTransit(before: Day[], after: Day[], i: number): Day {
  const start = (days: Day[]) => (i > 0 ? (days[i - 1]?.lodging ?? days[i - 1]?.stops.at(-1))?.placeId ?? '' : '')
  const pairs = (days: Day[]) => { const ids = [start(days), ...days[i].stops.map(s => s.placeId)]; return { of: (j: number) => `${ids[j]}>${ids[j + 1]}`, all: new Set(ids.slice(1).map((id, j) => `${ids[j]}>${id}`)), last: ids.at(-1)! } }
  const b = pairs(before), a = pairs(after), d = after[i]
  const strip = (s: Stop): Stop => ({ ...s, transitIn: undefined })
  return {
    ...d,
    stops: d.stops.map((s, j) => (s.transitIn && !b.all.has(a.of(j)) ? strip(s) : s)),
    lodging: d.lodging?.transitIn && (b.last !== a.last || before[i].lodging?.placeId !== d.lodging.placeId) ? strip(d.lodging) : d.lodging,
    returnTransit: b.last === a.last ? d.returnTransit : undefined,
  }
}

/**
 * 最終日に宿を出る時刻。いつもの時刻では帰りに間に合わず、間に立ち寄り先も無いときだけ、玄関口に30分前に着くように早める（調べた便があれば、その発車に間に合うように）。
 * 立ち寄り先がある日は、減らすか早く出るかを使う人が決めることなので変えない。変えなくてよければ null
 */
function earlyStart(day: Day & { missed: unknown[] }, c: Conditions): string | null {
  const leg = day.returnLeg
  if (!leg || day.stops.length || (day.slackMinutes >= 15 && !day.missed.length)) return null
  const end = toMin(day.endTime), tin = leg.mode === 'train' ? day.returnTransit : undefined
  const want = tin ? toMin(tin.arrive) - leg.minutes : end - 30 - leg.minutes
  const t = tin?.depart ? toMin(tin.depart) : Math.max(Math.floor(want / 5) * 5, Math.min(toMin(EARLIEST), end - 60), 0)
  return t < toMin(dayStart(c)) ? fromMin(t) : null
}

/** 知らせるだけで、組み直し（Claude の呼び出し）には回さない指摘。重複と経路なしは後から足した検査なので、作成の費用を増やさない */
export const isNoteOnly = (x: Issue) => x.kind === 'other' && (x.text.endsWith('」が重複') || x.text.includes('への経路が見つからない'))

export async function scheduleAndValidate(s: Settings, c: Conditions, plan: Plan): Promise<Plan> {
  await ensureOrigin(s, c)
  const days: Day[] = []
  const missed: { dayIndex: number; stopId: string; at: string }[] = []
  for (let i = 0; i < plan.days.length; i++) {
    const d = { ...plan.days[i] }
    if (i === 0 && c.origin) d.startPoint = { ...c.origin.coord, label: c.origin.label, fetchedAt: c.origin.fetchedAt }
    // 2日目以降の起点は前日の宿（宿が未定なら前日の最後の立ち寄り先）
    if (i > 0) {
      const last = days[i - 1].lodging ?? days[i - 1].stops.at(-1)
      const p = last && coordOf(last)
      if (p) d.startPoint = { lat: p.lat, lng: p.lng, label: nameOf(last!), fetchedAt: last!.official?.coord ? undefined : new Date().toISOString() }
    }
    const isLast = i === plan.days.length - 1
    if (isLast && i > 0 && toMin(d.startTime) < toMin(dayStart(c))) d.startTime = dayStart(c) // 前に早めた分は、毎回いつもの時刻から決め直す
    let r = await scheduleDay(s, c, d, isLast)
    const early = isLast && i > 0 ? earlyStart(r, c) : null
    if (early) r = await scheduleDay(s, c, { ...d, startTime: early }, isLast) // 同じ区間なので、経路は取り直さない
    const { missed: m, ...day } = r
    m.forEach(x => missed.push({ dayIndex: i, ...x }))
    days.push(day)
  }
  const next = { ...plan, days }
  const { issues, wishHits } = validatePlan(c, next, missed)
  return { ...next, issues, wishHits, status: issues.some(x => x.kind !== 'idle') ? 'conflict' : 'ok' }
}

/** 推定の時刻は15分単位に丸めて「頃」を付ける。24時以降は「翌」を付ける（丸めた結果が24時をまたぐ場合も） */
export function showTime(hhmm: string | undefined, approx?: boolean) {
  if (!hhmm) return ''
  const raw = toMin(hhmm)
  if (!approx && raw < 24 * 60) return hhmm
  const m = approx ? Math.round(raw / 15) * 15 : raw
  const t = m >= 24 * 60 ? `翌${fromMin(m - 24 * 60)}` : fromMin(m)
  return approx ? `${t}頃` : t
}
