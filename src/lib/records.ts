// 旅の記録：名所の制覇率と、県ごとの関わりの深さ（経県値）を計算する
import { request } from '../api/clients'
import { liveAngles } from './draft'
import { addDays } from './time'
import type { Conditions, LatLng, Plan, PrefLevel, PrefRecord, PrefSpots, SpotRecord, Stop, StopKind, TripLog, TripLogItem, Wish } from '../types'

export const LEVELS: { v: PrefLevel; label: string; short: string }[] = [
  { v: 0, label: '未踏', short: '未踏' },
  { v: 1, label: '通過した', short: '通過' },
  { v: 2, label: '降り立った', short: '降立' },
  { v: 3, label: '歩いた（観光した）', short: '歩いた' },
  { v: 4, label: '泊まった', short: '泊まった' },
]
/** 経県値の点数（一般的な付け方のうち「住んだ5点」を除いたもの。満点は47×4=188点） */
export const LEVEL_POINTS: Record<PrefLevel, number> = { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4 }

export const LEVEL_COLORS: Record<PrefLevel, string> = { 0: '#d6d2c7', 1: '#f3e2b3', 2: '#eebd76', 3: '#dc8448', 4: '#b8432d' }
export const RATE_STEPS: { min: number; color: string; label: string }[] = [
  { min: 0, color: '#d6d2c7', label: '0%' },
  { min: 0.0001, color: '#d6ecd2', label: '〜10%' },
  { min: 0.1, color: '#a6d49e', label: '10〜30%' },
  { min: 0.3, color: '#69b764', label: '30〜60%' },
  { min: 0.6, color: '#3a8d3f', label: '60〜99%' },
  { min: 1, color: '#1d5a28', label: '100%' },
]
export const rateColor = (r: number) => [...RATE_STEPS].reverse().find(s => r >= s.min)!.color

let spotData: Promise<PrefSpots[]> | null = null
/** 同梱の名所リスト（出典付き。初めて開いたときに読み込む） */
export function loadSpots(): Promise<PrefSpots[]> {
  // 失敗は覚えておかない（次に開いたときに読み直せるように）
  if (!spotData) spotData = import('../data/spots.json').then(m => m.default as PrefSpots[]).catch(e => { spotData = null; throw e })
  return spotData
}

export interface PrefStat { code: number; total: number; visited: number; rate: number; level: PrefLevel; autoLevel: PrefLevel }

/** 県ごとの集計。段階は「手で選んだ値」と「記録から自動で決まる値」の高い方 */
export function prefStats(data: PrefSpots[], spots: SpotRecord[], prefs: PrefRecord[], logs: TripLog[]): Map<number, PrefStat> {
  const byId = new Map(spots.map(r => [r.id, r]))
  const auto = new Map<number, PrefLevel>()
  const up = (code: number | undefined, l: PrefLevel) => { if (code && l > (auto.get(code) ?? 0)) auto.set(code, l) }
  for (const r of spots) if (r.visited && !r.hidden) up(r.pref, 3)
  for (const g of logs) {
    for (const it of g.items) if (it.visited) up(it.pref, it.kind === 'lodging' ? 4 : 3)
    for (const x of g.extraPrefs ?? []) up(x.code, x.level)
  }
  const manual = new Map(prefs.map(p => [p.code, p.level ?? 0]))
  const out = new Map<number, PrefStat>()
  for (const p of data) {
    const list = p.spots.filter(s => !byId.get(s.id)?.hidden)
    const custom = spots.filter(r => r.custom && r.pref === p.code && !r.hidden)
    const total = list.length + custom.length
    const visited = list.filter(s => byId.get(s.id)?.visited).length + custom.filter(r => r.visited).length
    const a = auto.get(p.code) ?? 0
    const m = (manual.get(p.code) ?? 0) as PrefLevel
    out.set(p.code, { code: p.code, total, visited, rate: total ? visited / total : 0, autoLevel: a, level: (Math.max(a, m) as PrefLevel) })
  }
  return out
}

/** 旅行のあとの記録を付ける画面の1か所。former は、今の案に無い、前の記録にだけある所（went は行ったと付けてあった所、memo は行っていないがメモのある所）。at は、前の記録と違う日に出す所の、今の案の日（day は記録の日のまま） */
export type RecordItem = TripLogItem & { stop?: Stop; former?: 'went' | 'memo'; at?: number; /** 行った記録を引き継いだ行 */ went?: true }
const stay = (x: { kind: StopKind }) => x.kind === 'lodging'
const joinMemo = (a?: string, b?: string) => (a && b && a !== b ? `${a}／${b}` : a || b)
/** 今の案の行 x に、前の記録 i を引き継ぐ。行った日は、記録の日のまま（名所の印の日付が変わらないように） */
const inherit = (x: RecordItem, i: TripLogItem): RecordItem => ({ ...x, visited: x.visited || i.visited, memo: joinMemo(i.memo, x.memo), pref: i.pref ?? x.pref, spot: i.spot === undefined ? x.spot : i.spot, ...(i.visited ? { went: true, ...(i.day !== x.day ? { day: i.day, at: x.day } : {}) } : {}) })
/**
 * 記録を付ける画面に出す所。今の案の所に、前の記録を重ねる。同じ日の記録を先に、無ければ別の日の同じ所の記録を引き継ぐ（1つの記録は1行にだけ使うので、2回行く案は2回のまま）。
 * 記録したあとで別の案を採用したり所を外したりしても、行った所とメモは消さず、後ろに足す
 */
export function recordItems(plan: Plan, log: TripLog | undefined): RecordItem[] {
  const rest = [...(log?.items ?? [])], got = new Set<number>()
  const now = plan.days.flatMap((d, day) => [...d.stops, ...(d.lodging ? [d.lodging] : [])].map((stop): RecordItem => ({ placeId: stop.placeId, kind: stop.kind, day, visited: false, memo: undefined, pref: undefined, spot: undefined, stop })))
  const take = (ok: (i: TripLogItem, x: RecordItem) => boolean) => now.forEach((x, n) => {
    if (got.has(n)) return
    const near = rest.filter(i => i.placeId === x.placeId && ok(i, x)).sort((a, b) => Math.abs(a.day - x.day) - Math.abs(b.day - x.day))[0]
    if (near) { rest.splice(rest.indexOf(near), 1); got.add(n); now[n] = inherit(x, near) }
  })
  take((i, x) => i.visited && i.day === x.day)
  take((i, x) => i.visited && stay(i) === stay(x))
  take((i, x) => i.day === x.day)
  take((i, x) => !!i.memo && stay(i) === stay(x))
  // 行った記録を引き継いだ所に、行っていない日のメモだけが余っていたら、同じ行にまとめる
  const left = rest.filter(i => {
    if (i.visited || !i.memo) return i.visited
    const n = now.findIndex(x => x.placeId === i.placeId && stay(x) === stay(i))
    if (n >= 0) now[n] = { ...now[n], memo: joinMemo(now[n].memo, i.memo) }
    return n < 0
  })
  return [...now, ...left.sort((a, b) => a.day - b.day).map((i): RecordItem => ({ ...i, former: i.visited ? 'went' : 'memo' }))]
}
/** 場所の番号が違っても、同じ名所（名所リストの ID）なら、前の案の場所の記録を今の案の行に引き継ぐ。宿は、温泉地の名前で同じ名所に当たるだけなので除く。nameOf は、手元で分かっている名前。変わらなければ items をそのまま返す */
export function mergeSpots(items: RecordItem[], data: PrefSpots[], nameOf: (x: RecordItem) => string | undefined): RecordItem[] {
  let out = items
  for (const f of items) {
    if (!f.former || !f.spot || stay(f)) continue
    const list = data.find(d => d.spots.some(s => s.id === f.spot))?.spots ?? []
    const to = out.find(x => !x.former && !stay(x) && !x.went && bestSpot(nameOf(x) ?? '', x.kind, list)?.id === f.spot)
    if (to) out = out.filter(x => x !== f).map(x => (x === to ? inherit(x, f) : x))
  }
  return out
}
/** 保存する所。今の案に無い所は、使う人がチェックを外したときだけ記録から外す */
export const keptItems = (items: RecordItem[]) => items.filter(x => x.former !== 'went' || x.visited)

/** 旅行の記録で行った所と一致した名所。autoDates は、前の記録から自動で付けた日付。was は、前の記録で同じ日程のこの場所に行った日 */
export interface SpotHit { id: string; pref: number; date: string; memo?: string; autoDates?: string[]; was?: string }
/**
 * 旅行の記録を保存するときに書く名所の印。前にこの旅行から付けた印は外してから付け直す。
 * 手で付けた印と、ほかの旅行の記録から付いた印は変えない（付け替えると、こちらのチェックを外したときに印ごと消える）。
 * 自分の印の日付は、自動で付けたままなら新しい日付にし、手で直してあれば残す（同じ名所に2か所が当たるときは、前にその日付の元になった方に合わせる）。
 * keep は otherTrips の結果（外さずに残す印）
 */
export function spotMarks(tripId: string, recs: SpotRecord[], hits: SpotHit[], keep: SpotRecord[] = []): SpotRecord[] {
  const byId = new Map(recs.map(r => [r.id, r]))
  const marks = new Map<string, SpotRecord>(recs.filter(r => r.fromTrip === tripId).map(r => [r.id, { ...r, visited: false, fromTrip: undefined }]))
  for (const h of hits) {
    const cur = byId.get(h.id)
    const mine = !!cur?.visited && cur.fromTrip === tripId
    if (cur?.visited && !mine) continue
    if (mine && marks.get(h.id)?.visited) continue // 同じ名所に2か所が当たったら、先の方のまま
    const edited = mine && cur.date && !h.autoDates?.includes(cur.date)
    const src = (mine && cur.date && hits.find(x => x.id === h.id && x.was === cur.date)) || h
    marks.set(h.id, { ...(cur ?? { id: h.id, pref: h.pref }), visited: true, date: edited ? cur.date : src.date, fromTrip: tripId, memo: cur?.memo ?? h.memo })
  }
  for (const r of keep) if (marks.get(r.id)?.visited === false) marks.set(r.id, r)
  return [...marks.values()]
}

/** 記録に残した名所の ID で、その名所かどうかを答える。分からなければ undefined（ID の無い古い記録や、リストの名前が変わって、同じ県のリストに無くなった ID） */
const isSpot = (i: { spot?: string | null }, id: string, spots: PrefSpots['spots']): boolean | undefined =>
  i.spot === undefined ? undefined : i.spot === id || (i.spot === null || i.spot.split(':')[0] !== id.split(':')[0] || spots.some(s => s.id === i.spot) ? false : undefined)

type GetName = (placeId: string) => Promise<string | undefined>
/**
 * 前の記録で、この場所に自動で付けた日付。別の場所に入れ替わっていたら、前の記録で行った日を全部。
 * mark（今の印）の日付が、同じ名所に当たる別の場所（「弘前公園」と「弘前城」など）に行った日なら、それも自動で付けた日付
 */
export async function autoDates(log: TripLog | undefined, placeId: string, mark?: SpotRecord, spots: PrefSpots['spots'] = [], getName: GetName = async () => undefined): Promise<string[]> {
  const went = (log?.items.filter(i => i.visited) ?? []).map(i => ({ id: i.placeId, spot: i.spot, date: addDays(log!.start, i.day) }))
  const same = went.filter(i => i.id === placeId)
  const out = (same.length ? same : went).map(i => i.date)
  for (const i of went) {
    if (!mark || i.date !== mark.date || out.includes(i.date)) continue
    const known = isSpot(i, mark.id, spots), name = known === undefined ? await getName(i.id) : undefined
    if (known || (name && matchSpot(name, spots)?.id === mark.id)) out.push(i.date)
  }
  return out
}

/** この旅行で行った所の名前・県・名所の ID（分からなかったものは空） */
export interface Seen { name?: string; pref?: number; spot?: string | null }
/** 旅行の記録で行った所の県を調べ、名所リストの同じ名前の場所を探す。名前が取れないときは、前に記録した名所の ID を使う */
export async function tripHits<T extends TripLogItem>(tripId: string, items: T[], dateOf: (x: T) => string, recs: SpotRecord[], log: TripLog | undefined, data: PrefSpots[],
  look: (x: T) => Promise<{ name?: string; coord?: LatLng | null }>, getPref: (lat: number, lng: number) => Promise<number | undefined>, getName: GetName): Promise<{ out: TripLogItem[]; hits: (SpotHit & { name: string })[]; seen: Seen[] }> {
  const out: TripLogItem[] = [], hits: (SpotHit & { name: string })[] = [], seen: Seen[] = []
  for (const x of items) {
    let pref = x.pref, spot = x.spot
    if (x.visited) {
      const { name, coord } = await look(x)
      if (!pref && coord) pref = await getPref(coord.lat, coord.lng)
      const p = data.find(d => d.code === pref)
      // 前の保存でこの場所から付いた印（ほかの旅行の印になっているものも）は、名前の合わせ方が変わっても、付け替えも外しもしない
      const old = p && name && log?.items.some(i => i.visited && i.placeId === x.placeId) ? p.spots.find(s => s.id === (spot === undefined ? matchSpot(name, p.spots)?.id : spot)) : undefined
      const kept = old && recs.some(r => r.id === old.id && r.visited && r.fromTrip) ? old : undefined
      const hit = p && (kept ?? (name ? bestSpot(name, x.kind, p.spots) : p.spots.find(s => s.id === spot)))
      if (p && name) spot = hit?.id ?? null
      seen.push({ name, pref, spot })
      if (hit) {
        const mark = recs.find(r => r.id === hit.id && r.visited && r.fromTrip === tripId)
        const was = log?.items.some(i => i.visited && i.placeId === x.placeId && i.day === x.day) ? addDays(log.start, x.day) : undefined
        hits.push({ id: hit.id, name: hit.name, pref: p!.code, date: dateOf(x), memo: x.memo, was, autoDates: await autoDates(log, x.placeId, mark, p!.spots, getName) })
      }
    }
    out.push({ placeId: x.placeId, kind: x.kind, day: x.day, visited: x.visited, memo: x.memo || undefined, pref, spot })
  }
  return { out, hits, seen }
}

/**
 * この旅行の記録から外れる印のうち、残すもの。ほかの旅行の記録で同じ名所に行っていれば、その旅行の印にする。
 * 記録に名所の ID が残っていれば、それで決める。無ければ名前で比べる。
 * 県が入っていない記録（調べられなかった）は、名前が合ったら getPref で県も確かめる。
 * getName と getPref は、手元にある情報だけで答える（ほかの旅行の場所を Google に取りに行くと、場所の数だけ費用が増える）。
 * 名前か県が分からず確かめられないときは、消さずにそのまま残す。seen は、この旅行で行った所
 */
export async function otherTrips(tripId: string, recs: SpotRecord[], hits: SpotHit[], logs: TripLog[], data: PrefSpots[], getName: GetName, seen: Seen[] = [], getPref: (placeId: string) => Promise<number | undefined> = async () => undefined): Promise<SpotRecord[]> {
  const out: SpotRecord[] = []
  for (const r of recs.filter(r => r.visited && r.fromTrip === tripId && !hits.some(h => h.id === r.id))) {
    const spots = data.find(d => d.code === r.pref)?.spots ?? []
    const isIt = (name: string) => matchSpot(name, spots)?.id === r.id
    let unsure = seen.some(x => (!x.pref || x.pref === r.pref) && (isSpot(x, r.id, spots) ?? (!x.name || isIt(x.name))))
    let kept: SpotRecord | undefined
    const others = logs.filter(l => l.tripId !== tripId).flatMap(l => l.items.filter(i => i.visited && (!i.pref || i.pref === r.pref)).map(i => ({ l, i })))
    for (const { l, i } of others.sort((a, b) => Number(!a.i.pref) - Number(!b.i.pref))) {
      if (kept) break
      const known = isSpot(i, r.id, spots)
      if (known) kept = { ...r, date: addDays(l.start, i.day), fromTrip: l.tripId }
      if (known !== undefined) continue
      const name = await getName(i.placeId)
      if (!name) { unsure = true; continue }
      if (!isIt(name)) continue
      const code = i.pref ?? await getPref(i.placeId)
      if (!code) unsure = true
      else if (code === r.pref) kept = { ...r, date: addDays(l.start, i.day), fromTrip: l.tripId }
    }
    if (kept || unsure) out.push(kept ?? r)
  }
  return out
}

type Place = { name: string; location: LatLng } | null
/**
 * 旅行の記録を保存するときの、書く記録（out）と名所の印（marks）。left は、行ったかどうかを確かめられずにそのまま残した印。
 * oldDates は、日付が、前の記録で行った名前の分からない場所の日と同じで、自動の日付か手で直した日付か分からずに残した印。
 * Google から取る（live.fetch。費用がかかる）のは、今の案の、今回チェックの付いた場所だけ。前の記録（今の案に無い所も）やほかの旅行の場所は、手元にある情報（live.known）だけで判断する
 */
export async function tripMarks<T extends TripLogItem & Pick<RecordItem, 'former'>>(tripId: string, items: T[], dateOf: (x: T) => string, coord: (x: T) => LatLng | null, recs: SpotRecord[], logs: TripLog[], data: PrefSpots[],
  getPref: (lat: number, lng: number) => Promise<number | undefined>, live: { fetch: (id: string) => Promise<Place>; known: (id: string) => Promise<Place> }) {
  const getName: GetName = async id => (await live.known(id))?.name
  const { out, hits, seen } = await tripHits(tripId, items, dateOf, recs, logs.find(l => l.tripId === tripId), data, async x => {
    const p = await (x.former ? live.known : live.fetch)(x.placeId)
    return { name: p?.name, coord: p?.location ?? coord(x) }
  }, getPref, getName)
  const keep = await otherTrips(tripId, recs, hits, logs, data, getName, seen, async id => { const c = (await live.known(id))?.location; return c && getPref(c.lat, c.lng) })
  const marks = spotMarks(tripId, recs, hits, keep), log = logs.find(l => l.tripId === tripId), oldDates: SpotRecord[] = []
  for (const m of marks) {
    if (!m.visited || !hits.some(h => h.id === m.id) || hits.some(h => h.id === m.id && (h.date === m.date || h.autoDates?.includes(m.date!)))) continue
    for (const i of log?.items ?? []) if (i.visited && addDays(log!.start, i.day) === m.date && !oldDates.includes(m) && isSpot(i, m.id, data.find(d => d.code === m.pref)?.spots ?? []) === undefined && !(await getName(i.placeId))) oldDates.push(m)
  }
  return { out, hits, marks, left: keep.filter(r => r.fromTrip === tripId), oldDates }
}

/** 国土地理院の住所変換で、座標から都道府県コードを求める */
export async function prefOf(lat: number, lng: number): Promise<number | undefined> {
  try {
    const { j } = await request('国土地理院 住所変換', `https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat}&lon=${lng}`)
    const cd = String(j?.results?.muniCd ?? '')
    if (!cd) return undefined
    const code = parseInt(cd.padStart(5, '0').slice(0, 2), 10)
    return code >= 1 && code <= 47 ? code : undefined
  } catch { return undefined }
}

const norm = (s: string) => s.normalize('NFKC').replace(/[\s・･]/g, '').replace(/[（(][^）)]*[）)]/g, '')
/** 名所リストの名前。括弧の中の別の名前も1つと数える */
const partsOf = (name: string) => [name, ...(name.match(/[（(]([^）)]+)[）)]/)?.slice(1) ?? [])].map(norm).filter(x => x.length >= 2)
/** 名前の重なり。同じ名前なら Infinity、片方がもう片方を含めば重なる字数、違えば 0 */
const overlap = (a: string, name: string) => Math.max(0, ...partsOf(name).map(b => (a === b ? Infinity : (b.length >= 3 && a.includes(b)) || (a.length >= 3 && b.includes(a)) ? Math.min(a.length, b.length) : 0)))
/** 旅行で行った場所の名前と、名所リストの名前を突き合わせる（片方がもう片方を含めば同じとみなし、リストで先にあるもの）。前に付いた印や、名所の ID の無い古い記録を見るときに使う（付けたときと同じ合わせ方） */
export function matchSpot(placeName: string, list: { id: string; name: string }[]) {
  const a = norm(placeName)
  return a.length < 2 ? undefined : list.find(s => overlap(a, s.name) > 0)
}
/** これから印を付ける名所。同じ名前を先に、無ければ長く重なるものを選ぶ。食事と宿は、店の名前が名所を含むだけのことがあるので、同じ名前だけ。
 * ただし、温泉地の名前で始まる宿（「和倉温泉 加賀屋」）はその温泉、「錦市場商店街」は「錦市場」とみなす */
export function bestSpot<T extends { id: string; name: string; cat?: string }>(placeName: string, kind: StopKind, list: T[]): T | undefined {
  const a = norm(placeName)
  if (a.length < 2) return undefined
  const least = kind === 'meal' || kind === 'cafe' || kind === 'lodging' ? Infinity : 1
  let best: T | undefined, most = 0
  for (const s of list) { 
    const n = overlap(a, s.name)
    const same = least > 1 && partsOf(s.name).some(b => b.length >= 3 && ((kind === 'lodging' && s.cat === '温泉' && a.startsWith(b)) || a === b + '商店街'))
    if ((n >= least || same) && n > most) { best = s; most = n }
  }
  return best
}

/** 名所リストの名前（同梱のもの。Google に聞かずに出せる）。「妙立寺（忍者寺）」は「妙立寺」 */
export function listName(spot: string | null | undefined, data: PrefSpots[]): string | undefined {
  if (!spot) return undefined
  const s = data.find(p => p.code === Number(spot.split(':')[0]))?.spots.find(s => s.id === spot)
  return s && (s.name.replace(/[（(][^）)]*[）)]/g, '').trim() || s.name)
}

/**
 * 行った旅の条件から、次の旅の条件を作る。行った所を必須・できればに書いてあれば外し、名所リストにある所は、また選ばれないように「除外」に入れる。
 * 除外に書くのは名所リストの名前だけ（Google の名前は保存しない。食事や宿は、名前が名所を含んでいるだけのことがあるので入れない）。
 * 除外は「名前にその言葉を含む所」を全部外すので、残る希望に含まれる名前と、温泉（1か所行っただけで、その温泉地の全部が外れる）は入れない。
 * 作り分けの「○○を優先」は、○○が希望から外れたら一緒に外す（条件の画面に出ないまま残り、案が増えて費用がかかるため）。
 * gone は外した希望、out は除外に入れる名前
 */
export function nextTrip(c: Conditions, log: TripLog, data: PrefSpots[], id: () => string): { conditions: Conditions; gone: Wish[]; out: string[] } {
  const went = log.items.filter(i => i.visited), same = (a: string, b: string) => norm(a) === norm(b)
  const gone = c.wishes.filter(w => (w.priority === 'must' || w.priority === 'want') && !!w.placeId && went.some(i => i.placeId === w.placeId))
  const left = c.wishes.filter(w => !gone.includes(w))
  const spa = (i: TripLogItem) => data.some(p => p.spots.some(s => s.id === i.spot && s.cat === '温泉'))
  const out = [...new Set(went.filter(i => i.kind === 'sight' && !spa(i)).map(i => listName(i.spot, data)).filter(n => n !== undefined))]
    .filter(n => !left.some(w => same(w.text, n) || ((w.priority === 'must' || w.priority === 'want') && norm(w.text).includes(norm(n)))))
  const angles = liveAngles({ angles: c.angles, wishes: left })
  return { conditions: { ...c, angles, wishes: [...left, ...out.map((text): Wish => ({ id: id(), priority: 'exclude', text }))] }, gone, out }
}
