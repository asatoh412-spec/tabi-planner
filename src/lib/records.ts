// 旅の記録：名所の制覇率と、県ごとの関わりの深さ（経県値）を計算する
import { request } from '../api/clients'
import type { PrefLevel, PrefRecord, PrefSpots, SpotRecord, TripLog } from '../types'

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
/** 旅行で行った場所の名前と、名所リストの名前を突き合わせる（片方がもう片方を含めば同じとみなす） */
export function matchSpot(placeName: string, list: { id: string; name: string }[]) {
  const a = norm(placeName)
  if (a.length < 2) return undefined
  return list.find(s => {
    const parts = [s.name, ...(s.name.match(/[（(]([^）)]+)[）)]/)?.slice(1) ?? [])].map(norm).filter(x => x.length >= 2)
    return parts.some(b => a === b || (b.length >= 3 && a.includes(b)) || (a.length >= 3 && b.includes(a)))
  })
}
