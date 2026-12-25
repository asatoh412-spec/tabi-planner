export const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
/** 先に分を丸める（端数のまま分けると「07:60」になる） */
export const fromMin = (min: number) => { const m = Math.round(min); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` }
/** 時刻をずらす。その日の 00:00〜23:59 に収める */
export const shiftTime = (hhmm: string, min: number) => fromMin(Math.max(0, Math.min(24 * 60 - 1, toMin(hhmm) + min)))
/** 'YYYY-MM-DD' の曜日（0=日曜） */
export const dow = (date: string) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay() }
export const addDays = (date: string, n: number) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) }
/** 一度に作れる日数の上限 */
export const MAX_DAYS = 14
export const daysBetween = (a: string, b: string) => {
  const out: string[] = []
  for (let d = a; d <= b && out.length < MAX_DAYS; d = addDays(d, 1)) out.push(d)
  return out
}
const W = ['日', '月', '火', '水', '木', '金', '土']
export const fmtDate = (date: string) => { const [, m, d] = date.split('-').map(Number); return `${m}/${d}（${W[dow(date)]}）` }
/** 期間。年は、今年と違うときだけ付ける。帰る日は、出発日と年が変わるときに付ける */
export const fmtSpan = (from?: string | null, to?: string | null, now = today()) => {
  const f = (d: string | null | undefined, year: string) => (d ? `${d.slice(0, 4) === year ? '' : `${Number(d.slice(0, 4))}/`}${fmtDate(d.slice(0, 10))}` : '未定')
  return `${f(from, now.slice(0, 4))}〜${f(to, (from ?? now).slice(0, 4))}`
}
/** 出発日が過ぎているか（日本時間。きょう出発は過ぎていない） */
export const isPast = (start: string | null | undefined, now = today()) => !!start && start.slice(0, 10) < now
/** 何泊か。日付が揃わない・前後が逆なら null */
export const nightsOf = (start?: string | null, end?: string | null) => {
  const n = start && end ? Math.round((Date.parse(end.slice(0, 10)) - Date.parse(start.slice(0, 10))) / 864e5) : -1
  return n >= 0 ? n : null
}
/** 前の旅・「よく使う条件」・控えから入った日付の、出発日と泊数。出発日を選び直すときに、泊数を保つために持っておく */
export interface Held { from: string; nights: number }
export const heldOf = (start?: string | null, end?: string | null): Held | null => {
  const nights = nightsOf(start, end)
  return nights === null || start! < '1000' ? null : { from: start!.slice(0, 10), nights }
}
/** 選び直した出発日 v に合わせた帰る日。入ったときの出発日が過ぎていないときは、動かさない（undefined）。年を打っている途中（0002年など）も、まだ動かさない */
export const heldEnd = (h: Held | null, v: string, now = today()) => (h && isPast(h.from, now) && v >= '1000' ? addDays(v, h.nights) : undefined)
export const fmtNights = (n: number) => (n ? `${n}泊${n + 1}日` : '日帰り')
/** 保存してある時点（UTCのISO形式）を日本時間の 'YYYY-MM-DD HH:mm' にする。そのまま切り出すと9時間ずれ、朝は日付も前の日になる */
export const jst = (iso: string) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')
export const today = () => jst(new Date().toISOString()).slice(0, 10)
