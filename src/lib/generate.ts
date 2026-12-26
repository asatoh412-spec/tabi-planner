import { claudeJSON, gsiGeocode, placesCandidates, rakutenVacant, type Candidate, type ClaudeUsage } from '../api/clients'
import { newId } from '../db'
import type { Conditions, Day, EventInfo, HotelCandidate, Issue, LatLng, MapArea, OfficialInfo, Plan, Settings, Stop, StopKind, Trip } from '../types'
import { peek, remember } from './live'
import { CHECKIN_BY, PACE_LIMITS, apiCount, coordOf, dropStaleTransit, isNoteOnly, nameOf, scheduleAndValidate, dayStart } from './schedule'
import { MAX_DAYS, addDays, daysBetween, dow, shiftTime, toMin, today } from './time'
import { distanceKm, ensureHomeTravel, ensureOrigin, validCoord } from './geo'

export type Progress = (msg: string) => void

/** 費用の集計（概算。為替は1ドル150円と仮定） */
export class CostMeter {
  claudeIn = 0; claudeOut = 0; searches = 0; places = 0
  add(u: ClaudeUsage) { this.claudeIn += u.input; this.claudeOut += u.output; this.searches += u.searches }
  /** Sonnet 5.5：入力$2・出力$10／100万トークン、ウェブ検索$10／1,000回、Places Enterprise超過時$0.035／件 */
  yen(includePlaces = false) {
    const usd = this.claudeIn * 2e-6 + this.claudeOut * 10e-6 + this.searches * 0.01 + (includePlaces ? this.places * 0.035 : 0)
    return Math.round(usd * 150)
  }
  summary() {
    return `Claude 入力${this.claudeIn.toLocaleString()}・出力${this.claudeOut.toLocaleString()}トークン、ウェブ検索${this.searches}回、Places ${this.places}件、Routes ${apiCount.routes}件 → 約${this.yen()}円（Placesは月1,000件の無料枠内なら0円、超えると約${this.yen(true)}円）`
  }
}

// ---------- 候補集め ----------

export interface CandidatePool { all: Candidate[]; wishPlace: Record<string, Candidate | undefined> }

export async function gatherCandidates(s: Settings, c: Conditions, areas: MapArea[], meter: CostMeter, progress: Progress): Promise<CandidatePool> {
  // 玄関口が行き先から遠すぎる（範囲の外の同名の駅を選んだなど）なら、費用をかける前に止める
  if (c.origin && validCoord(c.origin.coord) && areas.length) {
    const km = Math.min(...areas.map(a => distanceKm(c.origin!.coord, a.center)))
    if (km > 100) throw new Error(`玄関口「${c.origin.label}」が行き先から約${Math.round(km)}km離れています。条件の「行き先」で玄関口を選び直してください`)
  }
  const pool = new Map<string, Candidate>()
  const wishPlace: Record<string, Candidate | undefined> = {}
  const add = (cs: Candidate[]) => cs.forEach(x => { pool.set(x.id, x); remember(x) })
  // Placesの範囲指定は「優先」なだけで、範囲の外の同名の場所も返る。範囲から大きく外れたものは捨てる
  const inside = (a: MapArea, x: Candidate) => distanceKm(x.location, a.center) <= Math.max(a.radiusKm * 1.5, a.radiusKm + 5)
  const q = async (a: MapArea, text: string, max: number) => { meter.places++; return (await placesCandidates(s, text, a.center, a.radiusKm * 1000, max)).filter(x => inside(a, x)) }
  const main = areas[0]

  // 必須・できれば：どの範囲にあるか分からないので、範囲ごとに探して一番近いものを採る
  for (const w of c.wishes.filter(w => w.priority === 'must' || w.priority === 'want')) {
    progress(`「${w.text}」を探しています`)
    // 以前の選び方（`|| hit ||`）では、最初の範囲で半径の外の候補が見つかると、後の範囲の半径の中の候補に替わらなかった（2026-12-06 修正）
    let hit: Candidate | undefined, fallback: Candidate | undefined
    for (const a of areas) {
      const cs = await q(a, w.text, 3)
      const own = w.placeId ? cs.find(x => x.id === w.placeId) : undefined
      if (own) { hit = own; break } // 前に選んだ場所が見つかればそれを使う
      const h = cs[0]
      if (!h) continue
      if (distanceKm(h.location, a.center) <= a.radiusKm) { hit = h; break }
      fallback ??= h
    }
    hit ??= fallback
    wishPlace[w.id] = hit
    if (hit) { w.placeId = hit.id; add([hit]) }
  }
  for (const a of areas) {
    for (const w of c.wishes.filter(w => w.priority === 'auto')) {
      progress(`${a.name}：テーマ「${w.text}」の候補を探しています`)
      add(await q(a, `${w.text} ${a.name}`, 6))
    }
    progress(`${a.name}：食事と名所の候補を探しています`)
    add(await q(a, c.food ? `${c.food} ${a.name}` : `${a.name} 郷土料理`, 6))
    add(await q(a, `${a.name} カフェ`, 3))
    add(await q(a, `${a.name} 観光名所`, areas.length > 1 ? 10 : 15))
  }
  // 玄関口（到着駅など）の近くでの時間調整用：お土産・カフェ・駅近の名所
  if (c.origin && validCoord(c.origin.coord)) {
    progress(`${c.origin.label}の周辺の候補を探しています`)
    meter.places++
    const near = await placesCandidates(s, `${c.origin.label} 周辺 お土産 カフェ`, c.origin.coord, 2000, 6)
    // ここも範囲指定は「優先」なだけなので、離れた場所を捨てる（inside と同じ余裕：2km＋5km）
    add(near.filter(x => distanceKm(x.location, c.origin!.coord) <= 7))
  }
  void main

  const ex = c.wishes.filter(w => w.priority === 'exclude').map(w => w.text.trim()).filter(Boolean)
  const wished = new Set(Object.values(wishPlace).map(x => x?.id)) // 必須・できればに書いた場所は、名前が除外の言葉を含んでいても残す
  const keep = [...pool.values()].filter(x => wished.has(x.id) || !ex.some(e => x.name.includes(e) || (x.typeLabel ?? '').includes(e)))
  return { all: keep, wishPlace }
}

// ---------- 宿（Google Places の宿泊施設。予定の各日の最後に置く） ----------

const lodgingCache = new Map<string, Candidate[]>()

/** 宿を探す範囲（その日の最後の立ち寄り先からの距離。2026-11-12 の決定） */
export const LODGING_KM = 8

/**
 * その日の最後の立ち寄り先から LODGING_KM 以内の宿泊施設。
 * Places の範囲指定（locationBias）は「優先」なだけで範囲の外も返るため、距離で絞る（候補集めの inside と同じ考え方）。
 * 絞らないと、評価の高い遠くの宿が選ばれ、宿までの移動が長くなる。
 */
export async function lodgingCandidates(s: Settings, c: Conditions, near: LatLng, area: string | undefined, meter: CostMeter): Promise<Candidate[]> {
  const key = `${near.lat.toFixed(3)},${near.lng.toFixed(3)}|${area ?? ''}|${c.lodging ?? ''}`
  if (!lodgingCache.has(key)) {
    meter.places++
    const cs = (await placesCandidates(s, `${c.lodging ?? ''} ${area ?? ''} ホテル 旅館`.trim(), near, LODGING_KM * 1000, 8, 'lodging'))
      .filter(h => distanceKm(h.location, near) <= LODGING_KM)
    cs.forEach(remember)
    lodgingCache.set(key, cs)
  }
  return lodgingCache.get(key)!
}

const lodgingStop = (h: Candidate, prev?: Stop): Stop => ({
  id: prev?.placeId === h.id ? prev.id : newId(), placeId: h.id, stayMin: 0, kind: 'lodging', pinned: prev?.placeId === h.id ? prev.pinned : false,
  googleCoord: { ...h.location, fetchedAt: new Date().toISOString() },
  ...(prev?.placeId === h.id && prev.transitIn ? { transitIn: prev.transitIn } : {}), // 同じ宿なら、調べた便の時刻も残す（前の場所が変わった分は dropStaleTransit が消す）
})

/** 最終日以外の各日に宿を置く。固定した宿はそのまま。評価が高く、件数の多いものを選ぶ */
export async function assignLodging(s: Settings, c: Conditions, plan: Plan, meter: CostMeter, progress: Progress): Promise<Plan> {
  const days = [...plan.days]
  const now = new Date().toISOString()
  /** 立ち寄り先の無い日（夜に着く初日など）は、その日の起点（玄関口か前の日の宿）の近くで探す */
  const startOf = async (i: number): Promise<LatLng | null> => {
    if (i > 0) { const p = days[i - 1].lodging ?? days[i - 1].stops.at(-1); return p ? coordOf(p) : startOf(i - 1) }
    await ensureOrigin(s, c)
    const p = c.origin?.coord ?? days[0].startPoint
    return validCoord(p) ? p : null
  }
  for (let i = 0; i < days.length - 1; i++) {
    const d = days[i]
    const last = d.stops.at(-1)
    const near = last ? coordOf(last) : await startOf(i)
    if (!near) continue
    progress(`${i + 1}日目の宿を選んでいます`)
    const cs = await lodgingCandidates(s, c, near, last && d.lodgingArea, meter)
    // 楽天の空室は「宿を探し直す」のときだけ調べるので、ここでは前に調べた分を残す（ほかの日の作り直しで消さない）
    const hotels: HotelCandidate[] = [...cs.map(h => ({ source: 'google' as const, placeId: h.id, fetchedAt: now })), ...d.hotels.filter(h => h.source === 'rakuten')]
    if (d.lodging?.pinned) { days[i] = { ...d, hotels, hotelsFetchedAt: now }; continue }
    const best = [...cs].sort((a, b) => score(b) - score(a))[0]
    days[i] = { ...d, hotels, hotelsFetchedAt: now, lodging: best ? lodgingStop(best, d.lodging) : undefined }
  }
  return { ...plan, days }
}
const score = (h: Candidate) => (h.rating ?? 3) + Math.log10((h.ratingCount ?? 0) + 1) * 0.3

export function chooseLodging(plan: Plan, dayIndex: number, h: Candidate): Plan {
  return { ...plan, days: plan.days.map((d, i) => (i === dayIndex ? { ...d, lodging: { ...lodgingStop(h, d.lodging), pinned: true } } : d)) }
}

/** 同じ宿に続けて泊まる夜の、最初と最後の日（その日を含む） */
export function stayOf(plan: Plan, di: number): { from: number; to: number } {
  const id = plan.days[di].lodging?.placeId, same = (i: number) => !!id && plan.days[i]?.lodging?.placeId === id
  let from = di, to = di
  while (same(from - 1)) from--
  while (same(to + 1)) to++
  return { from, to }
}

/** この日の宿に、続けてもう1泊できる夜（同じ宿が続く夜の次）。最後の夜まで続いているか、次の夜の宿を使う人が別に決めてあれば無い */
export function nextNight(plan: Plan, di: number): number | undefined {
  const i = stayOf(plan, di).to + 1
  return plan.days[di].lodging && i < plan.days.length - 1 && !plan.days[i].lodging?.pinned ? i : undefined
}
/** その夜の宿も、di 日目の宿と同じにする。続けて泊まる夜は、間の夜も固定する（しないと、探し直し・作り直しで途中の夜だけ替わる） */
export function stayOn(plan: Plan, di: number, night: number): Plan {
  const l = plan.days[di].lodging!, { from, to } = stayOf(plan, di)
  return { ...plan, days: plan.days.map((d, i) => (i === night ? { ...d, lodging: { ...l, id: d.lodging?.id ?? newId(), stayMin: 0, pinned: true, transitIn: undefined } } : i >= from && i <= to ? { ...d, lodging: { ...d.lodging!, pinned: true } } : d)) }
}

// ---------- Claude による組み立て ----------

interface DraftDay { date: string; stops: { id: string; stayMin: number; kind: StopKind }[]; lodgingArea?: string; rainPlan?: string }
interface Draft { days: DraftDay[] }

const DRAFT_TOOL = {
  name: 'submit_itinerary',
  description: '組み立てた行程を提出する',
  input_schema: {
    type: 'object', required: ['days'],
    properties: {
      days: {
        type: 'array',
        items: {
          type: 'object', required: ['date', 'stops'],
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD' },
            stops: { type: 'array', items: { type: 'object', required: ['id', 'stayMin', 'kind'], properties: { id: { type: 'string', description: '候補のid' }, stayMin: { type: 'integer' }, kind: { type: 'string', enum: ['sight', 'meal', 'cafe', 'shop', 'other'] } } } },
            lodgingArea: { type: 'string' },
            rainPlan: { type: 'string' },
          },
        },
      },
    },
  },
}

const SYSTEM = `あなたは国内旅行の行程を組み立てる担当です。
- 立ち寄り先は、与えられた候補の id からだけ選ぶ。候補にない場所を作らない
- 必須は全部入れる。できればは時間が許す範囲で入れる。除外に当たるものは入れない
- 1日の立ち寄り数（食事を除く）はペースの上限以内。昼食は11:30〜13:30、夕食は18:00〜20:00ごろに1回ずつ（その日の時間帯に含まれる場合のみ）
- 営業時間（曜日別）に合う順番にし、座標を見て移動が往復にならない順に並べる
- 電車の時刻・運賃は書かない
- 範囲が複数ある場合は、日ごとに回る範囲をまとめ、範囲の間の移動は1日1回程度にする
- 最終日以外は、その日の最後にアプリが lodgingArea の近くの宿を置く。宿へは19:00までに着けるよう、最後の立ち寄り先を lodgingArea の近くにする
- 初日は玄関口（到着駅など）から始まり、最終日は玄関口に戻って終わる
- 各日の時間（開始〜終了）をなるべく使い切る。最終日は、玄関口を出る時刻の15〜45分前に玄関口に着くよう、最後は玄関口の近くのお土産・カフェ・名所で時間を調整する
- 「余裕がある」「時間があく」という指摘には、候補から予定を足すか滞在時間を延ばして応える
- rainPlan は雨天時の代案を1〜2文（候補の名前を使ってよい）。lodgingArea は宿泊に向いたエリア名（最終日は不要）
- 結果は submit_itinerary で提出する`

function describeCandidates(pool: Candidate[], dates: string[]) {
  const wd = [...new Set(dates.map(dow))]
  return pool.map(x => {
    const hours = x.weekdayText ? wd.map(d => x.weekdayText![(d + 6) % 7]).join(' / ') : '営業時間不明'
    return `- id=${x.id} | ${x.name} | ${x.typeLabel ?? x.type ?? ''} | 評価${x.rating ?? '-'}(${x.ratingCount ?? 0}) | ${x.location.lat.toFixed(4)},${x.location.lng.toFixed(4)} | ${hours}`
  }).join('\n')
}

/** 着くのが宿に入りたい時刻より後の日（最終日は除く）。回る時間が無いので、立ち寄り先を入れさせない */
const arrivesLate = (c: Conditions, d: Day) => !!c.end && d.date < c.end.slice(0, 10) && toMin(d.startTime) >= Math.min(toMin(d.endTime), toMin(CHECKIN_BY))

/** 帰る日の朝早く玄関口を出るので、回る時間が無い日（日帰りは除く） */
const leavesEarly = (c: Conditions, d: Day) => !!c.start && !!c.end && d.date === c.end.slice(0, 10) && d.date > c.start.slice(0, 10) && toMin(d.endTime) - toMin(dayStart(c)) < 60

/** その日の時間の伝え方。遅く着く日や朝早く帰る日に「21:30〜19:30」のような時間帯を渡さない */
const dayText = (c: Conditions, d: Day, pinned = false) => (leavesEarly(c, d) ? `${d.date} ${d.endTime}に玄関口を出る（${pinned ? '宿から玄関口へ行くだけの日。stops は固定した場所だけにする' : '宿から玄関口へ行くだけの日。stops は空にする'}）`
  : !arrivesLate(c, d) ? `${d.date} ${d.startTime}〜${d.endTime}`
  : `${d.date} ${d.startTime}着（${pinned ? '宿へ行くだけの日。stops は固定した場所だけにする' : '宿へ行くだけの日。stops は空にする'}）`)

/** first は旅行の初日。1日だけ作り直すときの days[0] はその日なので、玄関口をその日の起点（前の晩の宿）から書かない */
function describeConditions(c: Conditions, days: Day[], pool: CandidatePool, angle: string, areas: MapArea[], first = days[0]) {
  const gate = c.origin ? { ...c.origin.coord, label: c.origin.label } : first.startPoint
  const pace = PACE_LIMITS[c.pace ?? 'standard']
  const w = (p: string) => c.wishes.filter(x => x.priority === p)
  const lines = [
    `観点：${angle}`,
    `日程：${days.map(d => dayText(c, d, d.stops.some(x => x.pinned))).join('、')}`,
    `範囲：${areas.map(a => `${a.name}（中心 ${a.center.lat.toFixed(3)},${a.center.lng.toFixed(3)}、半径${a.radiusKm}km）`).join('、')}`,
    `玄関口（初日の到着・最終日の出発）：${gate.label}${validCoord(gate) ? `（${gate.lat.toFixed(4)},${gate.lng.toFixed(4)}）` : '' /* 30日を過ぎると座標は消えている。ここで取り直すと取得が増えるので、名前だけ */}`,
    `移動手段：${{ train: '電車中心', car: '車', walk_transit: '徒歩と公共交通' }[c.mode ?? 'walk_transit']}`,
    `ペース：${pace.label}（立ち寄り上限${pace.stops}か所、歩行上限${pace.walkKm}km）`,
    `必須：${w('must').map(x => `${x.text}${pool.wishPlace[x.id] ? `(id=${pool.wishPlace[x.id]!.id})` : '(候補なし)'}`).join('、') || 'なし'}`,
    `できれば：${w('want').map(x => `${x.text}${pool.wishPlace[x.id] ? `(id=${pool.wishPlace[x.id]!.id})` : ''}`).join('、') || 'なし'}`,
    `おまかせのテーマ：${w('auto').map(x => x.text).join('、') || 'なし'}`,
    `除外：${w('exclude').map(x => x.text).join('、') || 'なし'}`,
    `食事の希望：${c.food ?? 'おまかせ'}`, `宿の希望：${c.lodging ?? 'おまかせ'}`, `予算感：${c.budget ?? 'おまかせ'}`,
  ]
  return lines.join('\n')
}

/** 日程の矛盾（帰りが先・長すぎる・現地で使える時間が無い）。費用をかける前に止めるため、画面と作成の両方で使う。問題が無ければ null */
export function timeProblem(c: Conditions, travelMin = 0, maxDays = MAX_DAYS): string | null {
  // 片方だけ空のまま作ると、頼んでいない日数の案になる。両方とも空なら「おまかせ」（作ったあとの時刻の変更では、日数が決まっているので止めない）
  if (Number.isFinite(maxDays) && !c.start !== !c.end) return c.start ? '帰る日が入っていません' : '出発日が入っていません'
  if (!c.start || !c.end) return null
  if (c.end < c.start) return '帰りの日時が、出発の日時より前になっています'
  const d1 = c.start.slice(0, 10), d2 = c.end.slice(0, 10)
  const n = Math.round((Date.parse(d2) - Date.parse(d1)) / 864e5) + 1
  if (n > maxDays) return `一度に作れるのは${maxDays}日間までです（今の日程は${n}日間）。旅行を分けてください`
  const s = toMin(c.start.slice(11, 16)) + (c.startBasis === 'home' ? travelMin : 0)
  const e = toMin(c.end.slice(11, 16)) - (c.endBasis === 'home' ? travelMin : 0)
  if (s >= 24 * 60) return '家を出る時刻と片道の所要時間では、1日目のうちに玄関口に着けません'
  if (e <= 0) return '家に着く時刻と片道の所要時間では、玄関口を出るのが帰る日より前になります'
  if (n === 1 && s >= e) return '現地で使える時間がありません（玄関口に着く時刻が、玄関口を出る時刻より後になります）'
  return null
}

export function buildDaySkeletons(c: Conditions, areas: MapArea[], travel: { minutes: number; estimated: boolean } | null = null): Day[] {
  const area = areas[0]
  const startDate = c.start?.slice(0, 10) ?? addDays(today(), 7)
  const endDate = c.end?.slice(0, 10) ?? startDate
  const dates = daysBetween(startDate, endDate < startDate ? startDate : endDate)
  const relaxed = c.pace === 'relaxed'
  const origin = c.origin ? { ...c.origin.coord, label: c.origin.label, fetchedAt: c.origin.fetchedAt } : { ...area.center, label: `${area.name}（範囲の中心）` }
  return dates.map((date, i) => ({
    date,
    startTime: i === 0 && c.start ? shiftTime(c.start.slice(11, 16), c.startBasis === 'home' ? travel?.minutes ?? 0 : 0) : dayStart(c),
    endTime: i === dates.length - 1 && c.end ? shiftTime(c.end.slice(11, 16), c.endBasis === 'home' ? -(travel?.minutes ?? 0) : 0) : relaxed ? '18:00' : '19:30',
    startApprox: i === 0 && !!c.start && c.startBasis === 'home' && (!travel || travel.estimated),
    endApprox: i === dates.length - 1 && !!c.end && c.endBasis === 'home' && (!travel || travel.estimated),
    startPoint: origin, stops: [], legs: [], walkMeters: 0, moveMinutes: 0, slackMinutes: 0, hotels: [],
  }))
}

function draftToPlan(draft: Draft, skeleton: Day[], angle: string, pool: Candidate[], keepPinned?: Plan): Plan {
  const valid = new Set(pool.map(x => x.id))
  const days = skeleton.map((sk, i) => {
    const dd = draft.days.find(d => d.date === sk.date) ?? draft.days[i]
    const stops: Stop[] = (dd?.stops ?? []).filter(x => valid.has(x.id) || keepPinned?.days.some(d => d.stops.some(s => s.placeId === x.id))).map(x => {
      const prev = keepPinned?.days.flatMap(d => d.stops).find(s => s.placeId === x.id)
      const live = peek(x.id)
      return {
        id: prev?.id ?? newId(), placeId: x.id, stayMin: Math.max(15, Math.min(240, x.stayMin || 60)),
        kind: x.kind ?? 'sight', pinned: prev?.pinned ?? false, official: prev?.official,
        googleCoord: live ? { ...live.location, fetchedAt: new Date().toISOString() } : prev?.googleCoord,
      }
    })
    const keptLodging = keepPinned?.days.find(d => d.date === sk.date)?.lodging
    return { ...sk, stops, lodgingArea: dd?.lodgingArea, rainPlan: dd?.rainPlan, lodging: keptLodging?.pinned ? keptLodging : undefined }
  })
  return { id: newId(), angle, days, issues: [], status: 'ok', attempts: 0, createdAt: new Date().toISOString(), wishHits: {} }
}

function planToDraft(p: Plan): Draft {
  return { days: p.days.map(d => ({ date: d.date, stops: d.stops.map(s => ({ id: s.placeId, stayMin: s.stayMin, kind: s.kind })), lodgingArea: d.lodgingArea, rainPlan: d.rainPlan })) }
}

/** 組み直しで直せる見込みのある指摘か。候補に無い必須と、夜に着いて宿へ行くだけの日の遅れ・宿なしは、何度頼んでも直らない（費用だけかかる） */
function canRepair(x: Issue, plan: Plan, c: Conditions, pool: CandidatePool) {
  if (isNoteOnly(x)) return false
  if (x.kind === 'missing_must') return c.wishes.some(w => w.priority === 'must' && !plan.wishHits[w.id] && pool.wishPlace[w.id])
  const d = x.dayIndex === null ? undefined : plan.days[x.dayIndex]
  return !(d && !d.stops.length && arrivesLate(c, d))
}

/** 1案を作る：組み立て→計算→検証→（破綻があれば）組み直し を上限回数まで */
export async function generatePlan(s: Settings, c: Conditions, areas: MapArea[], pool: CandidatePool, angle: string, meter: CostMeter, progress: Progress): Promise<Plan> {
  await ensureOrigin(s, c)
  if ((c.startBasis === 'home' || c.endBasis === 'home') && !c.homeTravelMin && !c.homeTravelEst) progress('家から玄関口までの所要時間の目安を調べています')
  const travel = await ensureHomeTravel(s, c, u => meter.add(u))
  const problem = timeProblem(c, travel?.minutes ?? 0)
  if (problem) throw new Error(problem)
  const skeleton = buildDaySkeletons(c, areas, travel)
  const base = `${describeConditions(c, skeleton, pool, angle, areas)}\n\n候補（id | 名前 | 種類 | 評価(件数) | 緯度,経度 | 該当曜日の営業時間）：\n${describeCandidates(pool.all, skeleton.map(d => d.date))}`
  progress(`「${angle}」の案を組み立てています`)
  let res = await claudeJSON<Draft>(s, SYSTEM, base, { tool: DRAFT_TOOL, maxTokens: 16000 })
  meter.add(res.usage)
  let plan = draftToPlan(res.data, skeleton, angle, pool.all)
  for (let attempt = 0; ; attempt++) {
    plan = await assignLodging(s, c, plan, meter, progress)
    progress(`「${angle}」の移動時間と営業時間を確認しています（${attempt + 1}回目）`)
    plan = await scheduleAndValidate(s, c, plan)
    plan.attempts = attempt + 1
    if (!plan.issues.some(x => canRepair(x, plan, c, pool)) || attempt >= s.maxRepair) return plan
    progress(`「${angle}」の破綻を直しています（${plan.issues.length}件）`)
    const fix = `${base}\n\n前回の案：\n${JSON.stringify(planToDraft(plan))}\n\n計算で見つかった破綻：\n${plan.issues.map(i => `- ${i.text}`).join('\n')}\n\n各日の移動時間（分）と空き時間：\n${plan.days.map((d, i) => `${i + 1}日目 移動${d.moveMinutes}分・余り${d.slackMinutes}分・歩行${(d.walkMeters / 1000).toFixed(1)}km`).join('\n')}\n\n破綻を解消した案を同じ形式で出し直してください。必須同士がどうしても両立しない場合も、必須を黙って外さず、入れたまま出してください。`
    try {
      res = await claudeJSON<Draft>(s, SYSTEM, fix, { tool: DRAFT_TOOL, maxTokens: 16000 })
    } catch (e) {
      // 組み直しに失敗しても、できている案（費用がかかっている）は捨てずに返す
      progress(`組み直しに失敗したので、直す前の案を残します：${(e as Error).message}`)
      return plan
    }
    meter.add(res.usage)
    plan = draftToPlan(res.data, skeleton, angle, pool.all)
  }
}

/** 作り直しの注文。rain は雨の日用。done は、旅の当日に、もう行った所（いまいる所も）と、飛ばすと決めた所の id と、いまの時刻 */
export interface Remake { rain?: boolean; done?: { ids: string[]; skip: string[]; now: string } }

/** 指定した1日だけ作り直す（固定した立ち寄り先と、もう行った所は残す） */
export async function regenerateDay(s: Settings, trip: Trip, plan: Plan, dayIndex: number, areas: MapArea[], meter: CostMeter, progress: Progress, { rain, done }: Remake = {}): Promise<Plan> {
  const c = trip.conditions
  const pool = await gatherCandidates(s, c, areas, meter, progress)
  const day = { ...plan.days[dayIndex] }
  if (dayIndex > 0 && toMin(day.startTime) < toMin(dayStart(c))) day.startTime = dayStart(c) // 帰りに合わせて早めてあっても、作り直しはいつもの時刻から
  const others = new Set(plan.days.filter((_, i) => i !== dayIndex).flatMap(d => d.stops.map(x => x.placeId)))
  const skipped = day.stops.filter(x => done?.skip.includes(x.id))
  skipped.forEach(x => others.add(x.placeId))
  day.stops = day.stops.filter(x => !skipped.includes(x))
  const visited = day.stops.filter(x => done?.ids.includes(x.id))
  const pinned = day.stops.filter(x => x.pinned || visited.includes(x))
  pinned.forEach(p => { const l = peek(p.placeId); if (l && !pool.all.some(x => x.id === l.id)) pool.all.push(l) })
  const cands = pool.all.filter(x => !others.has(x.id))
  const prompt = `${describeConditions(c, [day], pool, plan.angle, areas, plan.days[0])}\n\nこの日（${dayText(c, day, !!pinned.length)}、出発地点 ${day.startPoint.label}）だけを作り直します。${plan.days.length}日間のうちの${dayIndex + 1}日目で、${dayIndex === plan.days.length - 1 ? '最終日（玄関口に戻って終わる）' : '最終日ではない（玄関口には戻らず、宿で終わる）'}。\n固定（必ず残す。順番は変えてよい）：${pinned.map(p => `id=${p.placeId} ${nameOf(p)}`).join('、') || 'なし'}\n他の日に入っている場所は使わない。${done ? `\nいま${done.now}。これより前の時刻に回る所は入れない。` : ''}${visited.length ? `もう行った所：${visited.map(p => `id=${p.placeId}`).join('、')}（この順番のまま最初に置き、そのあとに、いまから回る分を続ける）` : ''}${rain ? `\nこの日は雨。屋内で過ごせる所（美術館・博物館・市場・屋内の施設・温泉・カフェなど）を中心に選び、歩く距離と屋外にいる時間を短くする。必須と固定は、屋外でも外さない。${day.rainPlan ? `前に考えた雨の日の案：${day.rainPlan}` : ''}` : ''}\n\n候補：\n${describeCandidates(cands, [day.date])}\n\n1日分だけを days に入れて提出する。`
  progress(`${dayIndex + 1}日目を作り直しています`)
  const res = await claudeJSON<Draft>(s, SYSTEM, prompt, { tool: DRAFT_TOOL, maxTokens: 16000 })
  meter.add(res.usage)
  // 帰りの便の時刻は、最後の立ち寄り先が変わるので引き継がない。ほかの日の場所は、返ってきても採らない
  const one = draftToPlan(res.data, [{ ...day, returnTransit: undefined }], plan.angle, cands, { ...plan, days: [day] })
  // 固定した場所が返答から抜けていたら、元の順番の位置に戻す
  for (const p of pinned) if (!one.days[0].stops.some(x => x.placeId === p.placeId)) one.days[0].stops.splice(day.stops.indexOf(p), 0, { ...p, transitIn: undefined })
  // もう行った所は、順番も滞在もそのまま最初に置く
  if (visited.length) one.days[0].stops = [...visited, ...one.days[0].stops.filter(x => !visited.some(v => v.placeId === x.placeId))]
  const days = plan.days.map((d, i) => (i === dayIndex ? { ...one.days[0], hotels: d.hotels.filter(h => h.source !== 'rakuten') /* 場所が変わるので、前の場所の空室は残さない */, hotelsFetchedAt: d.hotelsFetchedAt, lodging: d.lodging?.pinned ? d.lodging : undefined } : d))
  const withLodging = await assignLodging(s, c, { ...plan, days }, meter, progress)
  progress('移動時間と営業時間を確認しています')
  return scheduleAndValidate(s, c, { ...withLodging, days: withLodging.days.map((_, i) => dropStaleTransit(plan.days, withLodging.days, i)) })
}

/** 日ごとに別の案を選んで1つにまとめ、つなぎ目を検証し直す */
export async function combinePlans(s: Settings, trip: Trip, picks: string[]): Promise<Plan> {
  const src = picks.map(pid => structuredClone(trip.plans.find(p => p.id === pid)!.days))
  const picked = src.map((d, i) => d[i])
  const days = src.map((d, i) => dropStaleTransit(d, picked, i))
  const angle = `組み合わせ（${picks.map((pid, i) => `${i + 1}日目:${trip.plans.find(p => p.id === pid)!.angle}`).join('・')}）`
  const plan: Plan = { id: newId(), angle, days, issues: [], status: 'ok', attempts: 1, createdAt: new Date().toISOString(), wishHits: {} }
  // 同じ場所が2日に入っていないかは validatePlan が調べる
  return scheduleAndValidate(s, trip.conditions, plan)
}

// ---------- 見頃・イベント（ウェブ検索、出典付き） ----------

export async function fetchEvents(s: Settings, areas: MapArea[], c: Conditions, meter: CostMeter): Promise<EventInfo[]> {
  const from = c.start?.slice(0, 10) ?? today(), to = c.end?.slice(0, 10) ?? from
  const res = await claudeJSON<{ events: { title: string; period?: string; place?: string; sourceUrl: string }[] }>(s,
    'ウェブ検索で調べた事実だけを書く。記憶から日程を書かない。出典URLが確認できないものは出さない。出力はJSONのみ。',
    `${areas.map(area => `${area.name}周辺（中心 ${area.center.lat.toFixed(3)},${area.center.lng.toFixed(3)}、半径${area.radiusKm}km）`).join('、')}で、${from}〜${to}に見頃の花・紅葉・食材、開催中のイベント・祭り・展覧会を調べてください。日程が今年のものか必ず確認すること。\n{"events":[{"title":"","period":"","place":"","sourceUrl":""}]}`,
    { maxSearches: 5, maxTokens: 4000 })
  meter.add(res.usage)
  const now = new Date().toISOString()
  return (res.data.events ?? []).filter(e => e.sourceUrl).map(e => ({ ...e, checkedAt: now }))
}

// ---------- 公式サイトの控え（ウェブ検索、出典付き） ----------

/** 6か所ずつ調べる。途中で失敗したら、取れた分だけ入れて failed に理由を返す（1つも取れなければ例外） */
export async function fetchOfficialInfo(s: Settings, plan: Plan, meter: CostMeter, progress: Progress): Promise<{ plan: Plan; failed?: string }> {
  const stops = plan.days.flatMap(d => d.stops).filter(x => !x.official)
  const now = new Date().toISOString()
  const found = new Map<string, OfficialInfo>()
  let failed: string | undefined
  type Item = { key: string; name: string; address?: string; hours?: string; closed?: string; fee?: string; highlight?: string; sourceUrl?: string; official: boolean }
  for (let i = 0; i < stops.length; i += 6) {
    const batch = stops.slice(i, i + 6)
    progress(`公式サイトを確認しています（${i + 1}〜${i + batch.length}／${stops.length}か所）`)
    const list = batch.map(x => { const l = peek(x.placeId); return `- key=${x.placeId} | ${l?.name ?? ''} | ${l?.address ?? ''}` }).join('\n')
    const res = await claudeJSON<{ items: Item[] }>(s,
      'ウェブ検索で各施設の公式サイト（なければ自治体・観光協会のページ）を探し、そこに書かれている内容だけを書く。記憶から書かない。見つからない項目は省く。出力はJSONのみ。',
      `次の施設について、公式の名称・住所・営業時間・定休日・料金・見どころ（1文）と、その出典URLを調べてください。公式サイトが見つからない場合は official:false。\n${list}\n\n{"items":[{"key":"","name":"","address":"","hours":"","closed":"","fee":"","highlight":"","sourceUrl":"","official":true}]}`,
      { maxSearches: batch.length * 2, maxTokens: 6000 }).catch((e: Error) => { if (!found.size) throw e; failed = e.message; return null })
    if (!res) break
    meter.add(res.usage)
    for (const it of res.data.items ?? []) {
      let coord
      if (it.address) { try { coord = (await gsiGeocode(it.address))[0]?.coord } catch { /* 住所検索に失敗しても続行 */ } }
      found.set(it.key, { name: it.name, address: it.address, coord, hours: it.hours, closed: it.closed, fee: it.fee, highlight: it.highlight, sourceUrl: it.sourceUrl, checkedAt: now, needsCheck: !it.official || !it.sourceUrl })
    }
    for (const x of batch) if (!found.has(x.placeId)) found.set(x.placeId, { name: peek(x.placeId)?.name ?? '（名称不明）', checkedAt: now, needsCheck: true })
  }
  return { failed, plan: { ...plan, days: plan.days.map(d => ({ ...d, stops: d.stops.map(x => (found.has(x.placeId) ? { ...x, official: found.get(x.placeId) } : x)) })) } }
}

// ---------- 宿（Google Places の宿泊施設＋予約サイトへのリンク、楽天キーがあれば空室検索も） ----------

/** 楽天の検索に失敗しても Google の候補は返し、failed に理由を入れる */
export async function fetchHotels(s: Settings, plan: Plan, c: Conditions, meter: CostMeter, progress: Progress): Promise<{ plan: Plan; failed?: string }> {
  const withGoogle = await assignLodging(s, c, { ...plan, days: plan.days.map(d => ({ ...d, hotels: d.hotels.filter(h => h.source !== 'rakuten') })) }, meter, progress)
  if (!(s.rakutenAppId && s.rakutenAccessKey)) return { plan: withGoogle }
  let failed: string | undefined
  const days = [...withGoogle.days]
  for (let i = 0; i < days.length - 1; i++) {
    const p = (days[i].lodging && coordOf(days[i].lodging!)) || (days[i].stops.at(-1) && coordOf(days[i].stops.at(-1)!))
    if (!p) continue
    progress(`${i + 1}日目：楽天トラベルの空室を確認しています`)
    try {
      const r = await rakutenVacant(s, p, 3, days[i].date, days[i + 1].date, c.adults ?? 1)
      const now = new Date().toISOString()
      days[i] = { ...days[i], hotels: [...days[i].hotels, ...r.hotels.slice(0, 8).map(h => ({ source: 'rakuten' as const, hotelNo: h.hotelNo, name: h.hotelName, minCharge: h.hotelMinCharge, url: h.planListUrl ?? h.hotelInformationUrl ?? '', fetchedAt: now }))] }
    } catch (e) { failed ??= (e as Error).message }
    await new Promise(res => setTimeout(res, 1100)) // 楽天の短時間連続アクセス制限への配慮
  }
  return { failed, plan: { ...withGoogle, days } }
}
