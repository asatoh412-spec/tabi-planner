import type { Draft } from '../components/ConditionsForm'
import { normalizeConditions, type Conditions, type MapArea, type Settings, type Trip } from '../types'

/** 作り分けのうち、今の希望で選べるもの。「○○を優先」は、必須が2つ以上あって○○がその1つのときだけ（条件の画面に出ないまま残ると、余分な案ができて費用がかかる） */
export function liveAngles(c: Pick<Conditions, 'angles' | 'wishes'>): string[] {
  const musts = c.wishes.filter(w => w.priority === 'must')
  return c.angles.filter(a => !a.endsWith('を優先') || (musts.length >= 2 && musts.some(m => a === `${m.text}を優先`)))
}

/** 使う人が決めたことだけを並べる（自動で選んだ玄関口・調べた目安・既定の値は除く） */
export function chosen(name: string, conditions: Conditions, withEvents = true) {
  const c = normalizeConditions(conditions)
  const basis = (b?: string) => (b === 'home' ? b : '')
  return JSON.stringify([
    name.trim(), c.start ?? '', c.end ?? '', basis(c.startBasis), basis(c.endBasis), c.homeTravelMin ?? 0, c.origin && !c.originAuto ? [c.origin.label, c.origin.placeId ?? ''] : '',
    c.home ?? '', c.mode ?? '', !!c.plane, c.pace ?? '', c.areaIds, c.wishes.map(w => [w.priority, w.text]), c.food ?? '', c.lodging ?? '', c.budget ?? '', c.adults ?? 0, liveAngles(c), withEvents,
  ])
}

/** 入力中の控えに、消えると困る中身があるか。開いただけ（いつもの条件が入っただけ）のものと、保存してある旅行の条件のままのものは、中身なしとみなす */
export function draftHasInput(d: Draft, st: Settings, areas: MapArea[], trips: Trip[], next?: { name: string; conditions: Conditions }): boolean {
  if (d.wish?.text.trim()) return true
  const me = chosen(d.name, d.conditions, d.withEvents)
  if (next && me === chosen(next.name, next.conditions)) return false // 同じ条件に置き換わるだけ
  if (me === d.from || trips.some(t => me === chosen(t.name, t.conditions))) return false
  const c = normalizeConditions(d.conditions)
  // 決めていない（空）か、設定の「いつもの条件」と同じ
  const usual = <T>(v: T | null | undefined, x: T | null | undefined) => !v || v === x
  const areaAuto = !c.areaIds.length || (areas.length === 1 && c.areaIds.length === 1 && c.areaIds[0] === areas[0].id) // 範囲が1つだけなら、新しい旅行にも自動で入る
  return !(areaAuto && usual(c.home, st.home) && usual(c.mode, st.defaultMode) && usual(c.pace, st.defaultPace) && usual(c.plane, st.defaultPlane) && usual(c.adults, st.defaultAdults)
    && !d.name.trim() && !c.start && !c.end && !c.homeTravelMin && !(c.origin && !c.originAuto) && !c.wishes.length && !c.food && !c.lodging && !c.budget && !c.angles.length && d.withEvents !== false)
}
