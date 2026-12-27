import type { Draft } from '../components/ConditionsForm'
import { normalizeConditions, type Conditions, type MapArea, type Preset, type Settings, type Trip } from '../types'

/** 作り分けのうち、今の希望で選べるもの。「○○を優先」は、必須が2つ以上あって○○がその1つのときだけ（条件の画面に出ないまま残ると、余分な案ができて費用がかかる） */
export function liveAngles(c: Pick<Conditions, 'angles' | 'wishes'>): string[] {
  const musts = c.wishes.filter(w => w.priority === 'must')
  return c.angles.filter(a => !a.endsWith('を優先') || (musts.length >= 2 && musts.some(m => a === `${m.text}を優先`)))
}

/** 設定の「いつもの条件」から入る欄 */
export const USUAL = ['home', 'startBasis', 'endBasis', 'mode', 'plane', 'pace', 'adults'] as const
export type UsualKey = (typeof USUAL)[number]
/** まだ触っていない欄（keys）だけに、設定の「いつもの条件」を入れる。時刻の基準が替わるときは、時刻もその基準のいつもの時刻にする（時刻を自分で決めたら、基準も触ったものとして数える）。
 * late は、開いたあとで設定を変えて戻ったとき。玄関口の基準を家の基準には変えない（作るときに、家からの所要時間を調べる分だけ取得が増えるため。画面のボタンで選ぶ） */
export function fillUsual(c: Conditions, st: Settings, keys: readonly UsualKey[], late = false): Conditions {
  const basis = st.home && (st.homeTravelBasis ?? true) ? 'home' as const : 'gateway' as const
  const usual = { home: st.home || null, startBasis: basis, endBasis: basis, mode: st.defaultMode ?? null, plane: st.defaultPlane ?? false, pace: st.defaultPace ?? null, adults: st.defaultAdults ?? null }
  const p: Partial<Conditions> = Object.fromEntries(keys.filter(k => c[k] !== usual[k] && !(late && basis === 'home' && k.endsWith('Basis'))).map(k => [k, usual[k]]))
  if (!Object.keys(p).length) return c
  if (p.startBasis && c.start) p.start = `${c.start.slice(0, 10)}T${basis === 'home' ? st.leaveTime || '07:00' : '10:00'}`
  if (p.endBasis && c.end) p.end = `${c.end.slice(0, 10)}T${basis === 'home' ? st.returnTime || '21:00' : '17:00'}`
  if ('home' in p || 'plane' in p || ('mode' in p && (p.mode === 'car') !== (c.mode === 'car'))) Object.assign(p, { homeTravelEst: null, homeTravelSource: null })
  return { ...c, ...p }
}

/** 玄関口が、今の行き先のものか。gateFor は、玄関口を決めたときの最初の行き先。old は、自動で選んだ前の行き先のもの（使わない）。ask は、自分で選んだもので、行き先が変わったので確かめる */
export function gateState(c: Pick<Conditions, 'origin' | 'originAuto' | 'areaIds'>, gateFor: string | undefined): 'none' | 'ok' | 'old' | 'ask' {
  if (!c.origin) return 'none'
  if (!gateFor || !c.areaIds.length || gateFor === c.areaIds[0]) return 'ok'
  return c.originAuto ? 'old' : 'ask'
}
/** 玄関口を自動で選んだときの条件（最初の行き先・自宅・飛行機） */
export const gateKey = (c: Pick<Conditions, 'areaIds' | 'home' | 'plane'>) => `${c.areaIds[0] ?? ''}|${c.home ?? ''}|${c.plane ? 1 : 0}`
/** 消した玄関口（元の行き先に戻したときに、探し直さずに使う）。home・plane・car は、所要時間の目安を調べたときの条件 */
export type GateWas = Pick<Conditions, 'origin' | 'originAutoFor' | 'homeTravelEst' | 'homeTravelSource'> & { home: string | null; plane: boolean; car: boolean }
export const gateDrop = (c: Conditions): GateWas => ({ origin: c.origin, originAutoFor: c.originAutoFor, homeTravelEst: c.homeTravelEst, homeTravelSource: c.homeTravelSource, home: c.home ?? null, plane: !!c.plane, car: c.mode === 'car' })
/** 消した玄関口を戻す。自宅・飛行機・車が替わっていたら、前の所要時間の目安は使わない（作るときに調べ直す）。本人が入れた分数は変えない */
export function gateBack(c: Conditions, was: GateWas): Conditions {
  const same = was.originAutoFor === gateKey(c) && was.home === (c.home ?? null) && was.plane === !!c.plane && was.car === (c.mode === 'car')
  return { ...c, origin: was.origin, originAuto: true, originAutoFor: was.originAutoFor, homeTravelEst: same ? was.homeTravelEst : null, homeTravelSource: same ? was.homeTravelSource : null }
}
/**
 * 玄関口をどうするか。search だけが有料の検索をする。
 * asked＝ボタンで選び直す。mine＝この画面で自宅か飛行機を変えた。miss＝探したが無かった行き先。was＝消した玄関口。
 * 設定を変えて戻っただけ（mine でない）なら、決まっている玄関口も、選べなかった行き先も、探し直さない（本人がボタンを押したときだけ）
 */
export function gateNext(c: Conditions, gateFor: string | undefined, o: { asked?: boolean; mine?: boolean; miss?: string; was?: GateWas }): 'keep' | 'back' | 'missed' | 'search' {
  if (o.asked) return 'search'
  const key = gateKey(c), id = c.areaIds[0]
  if (c.origin) return !c.originAuto || c.originAutoFor === key || (!!c.originAutoFor && gateFor === id && !o.mine) ? 'keep' : 'search'
  if (o.was?.originAutoFor?.split('|')[0] === id && (o.was.originAutoFor === key || !o.mine)) return 'back'
  return o.miss === id && !o.mine ? 'missed' : 'search'
}
/** 自動で選んだときから、自宅か飛行機が変わったか（行き先は同じ） */
export function gateMoved(c: Conditions): '' | 'home' | 'plane' {
  const key = gateKey(c), old = c.originAutoFor
  if (!c.origin || !c.originAuto || !old || old === key || old.split('|')[0] !== c.areaIds[0]) return ''
  return old.slice(0, -2) === key.slice(0, -2) ? 'plane' : 'home'
}
/** 「プランを作る」を押せるか。前の行き先の玄関口が残っている間は止める。玄関口が空なら、家を基準にするときだけ、片道の分数が要る（近くに駅の無い行き先・車の旅行） */
export const gateReady = (c: Conditions, gate: ReturnType<typeof gateState>) => gate === 'ok' || (gate === 'none' && (!!c.homeTravelMin || (c.startBasis !== 'home' && c.endBasis !== 'home')))

/** 開いた条件の玄関口を決めたときの、最初の行き先。自動で選んだものは、選んだときの印から分かる */
export const gateOf = (c: Conditions): string | undefined => (!c.origin ? undefined : c.originAuto && c.originAutoFor ? c.originAutoFor.split('|')[0] : c.areaIds[0])

/** その行き先を、保存してある旅行か「よく使う条件」が使っているか（使っていれば、直すときは写しを作り、前のものを変えない） */
export const areaUsed = (id: string, trips: Trip[], presets: Preset[]) => [...trips, ...presets].some(t => normalizeConditions(t.conditions).areaIds.includes(id))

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
