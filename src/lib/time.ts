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
/** 保存してある時点（UTCのISO形式）を日本時間の 'YYYY-MM-DD HH:mm' にする。そのまま切り出すと9時間ずれ、朝は日付も前の日になる */
export const jst = (iso: string) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')
export const today = () => jst(new Date().toISOString()).slice(0, 10)
