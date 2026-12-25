// 予定の手直し：1か所足す位置を決める・直前の状態に戻す。どちらも通信しない。
import type { Candidate } from '../api/clients'
import type { Conditions, LatLng, Plan, Stop, StopKind, Trip } from '../types'
import { distanceKm } from './geo'
import { checkOpen } from './hours'
import { coordOf, nameOf } from './schedule'
import { dow, toMin } from './time'

// ---------- 1か所足す ----------

/** 足した所の、はじめの滞在の分数（あとから±15分で変えられる） */
const STAY: Record<StopKind, number> = { sight: 60, meal: 60, cafe: 45, shop: 30, other: 60, lodging: 0 }

/** 場所の種類。詳しい種類（type）が無いとき（場所IDで取ったとき）は、画面に出す種類の名前で見る */
export function kindOf(x: Pick<Candidate, 'type' | 'typeLabel'>): StopKind {
  const t = `${x.type ?? ''} ${x.typeLabel ?? ''}`
  if (/cafe|coffee|tea_house|bakery|dessert|ice_cream|confectionery|カフェ|喫茶|コーヒー|ベーカリー|デザート|甘味|スイーツ/i.test(t)) return 'cafe'
  if (/restaurant|izakaya|food_court|(^| )(bar|pub|diner)( |$)|レストラン|料理|食堂|居酒屋|寿司|鮨|そば|うどん|ラーメン|焼肉|バー(?!ベキュー)/i.test(t)) return 'meal'
  if (/(^|_| )(store|shop|market|mall|supermarket)( |$)|市場|ショッピング|土産|百貨店|専門店|店$/i.test(t)) return 'shop'
  return 'sight'
}

/**
 * その日の予定に1か所足す。入れる所は、営業時間に合い（食事なら食事どきで）、遠回りが一番短い所。旅の当日は、from にもう済んだ所の数（それより前には入れない）、now にいまの時刻。
 * 時刻は、呼び出した側が計算し直す
 */
export function addStop(c: Conditions, plan: Plan, di: number, x: Candidate, id: string, from = 0, now = 0): { plan: Plan; after: string } {
  const day = plan.days[di], kind = kindOf(x), stayMin = STAY[kind]
  const end = di === plan.days.length - 1 ? c.origin?.coord : day.lodging && coordOf(day.lodging)
  const points: (LatLng | null | undefined)[] = [day.startPoint, ...day.stops.map(coordOf), end]
  const slots = Array.from({ length: day.stops.length - from + 1 }, (_, k) => {
    const i = from + k // stops[i] の前に入れる
    const a = points.slice(0, i + 1).reverse().find(p => p) ?? day.startPoint, b = points.slice(i + 1).find(p => p)
    const extra = distanceKm(a, x.location) + (b ? distanceKm(x.location, b) - distanceKm(a, b) : 0)
    const at = Math.max(toMin((i ? day.stops[i - 1].depart : undefined) ?? day.startTime), now) + 15 // 移動の分は、入れてみるまで分からないので、おおよそ
    const closed = !checkOpen(x.periods, dow(day.date), at, at + stayMin).ok
    const offMeal = kind === 'meal' && !((at >= 10 * 60 + 45 && at <= 13 * 60 + 45) || (at >= 17 * 60 && at <= 20 * 60))
    return { i, extra, bad: (closed ? 2 : 0) + (offMeal ? 1 : 0) }
  })
  const { i } = slots.sort((a, b) => a.bad - b.bad || a.extra - b.extra || a.i - b.i)[0]
  const stop: Stop = { id, placeId: x.id, stayMin, kind, pinned: false, googleCoord: { ...x.location, fetchedAt: new Date().toISOString() } }
  const stops = [...day.stops.slice(0, i), stop, ...day.stops.slice(i)]
  return { plan: { ...plan, days: plan.days.map((d, j) => (j === di ? { ...d, stops } : d)) }, after: i ? nameOf(day.stops[i - 1]) : day.startPoint.label }
}

// ---------- 元に戻す ----------

/** 予定の計算に使う条件のうち、予定の画面で変えられるもの */
const TIMES = ['start', 'end', 'startBasis', 'endBasis', 'homeTravelMin', 'homeTravelEst', 'homeTravelSource'] as const
type Times = Pick<Conditions, (typeof TIMES)[number]>
const timesOf = (c: Conditions) => Object.fromEntries(TIMES.map(k => [k, c[k]])) as unknown as Times

/** 1回の手直し。変わった案だけを、変える前のまま持つ（Google の情報は保存しない決まりなので、端末には保存せず、画面の間だけ持つ） */
export interface Undo { did: string; before: Plan[]; times: Times; after: Record<string, string>; timesAfter: string }

/** 手直しの前と後の旅行から、戻すための控えを作る。予定が変わっていなければ null */
export function undoOf(did: string, was: Trip, now: Trip): Undo | null {
  const after: Undo['after'] = {}
  const before = was.plans.filter(p => {
    const q = now.plans.find(x => x.id === p.id), t = q && JSON.stringify(q)
    if (!t || t === JSON.stringify(p)) return false
    after[p.id] = t
    return true
  })
  return before.length ? { did, before, times: timesOf(was.conditions), after, timesAfter: JSON.stringify(timesOf(now.conditions)) } : null
}
/** 手直しのあとに、ほかの変更（公式情報の取得・ほかのタブなど）が入っていないか。入っていれば、その変更まで消してしまうので戻さない */
export const canUndo = (u: Undo, t: Trip) => JSON.stringify(timesOf(t.conditions)) === u.timesAfter && u.before.every(p => { const q = t.plans.find(x => x.id === p.id); return !!q && JSON.stringify(q) === u.after[p.id] })
/** 手直しの前に戻す。採用の印・見頃など、手直しと関わらないものはそのまま */
export const undone = (u: Undo, t: Trip): Trip => ({ ...t, conditions: { ...t.conditions, ...u.times }, plans: t.plans.map(p => u.before.find(x => x.id === p.id) ?? p) })
