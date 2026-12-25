// 同行者に渡す文（アプリを使っていない人が、LINE やメールで読む）。通信も保存もしない。送るのは、使う人が端末の共有の画面で相手を選んだときだけ
import type { Conditions, Leg, Plan, Stop } from '../types'
import { peek } from './live'
import { homeArrive, knownName, legMin, showTime } from './schedule'
import { fmtDate, fmtNights, fmtSpan, fromMin, toMin } from './time'
import { KIND, LEGMODE } from './words'

export interface ShareOptions {
  /** この日（0から）だけ。無ければ全日程 */
  day?: number
  /** 場所ごとに Google マップのリンクを付ける */
  links: boolean
  /** 家を出る・家に着く時刻も入れる。条件の「自宅」に書いた場所は、どちらでも入れない */
  home: boolean
  /** 頭に付けるひとこと */
  note: string
  /** いつの予定か（'YYYY-MM-DD HH:mm'）。あとで変えて送り直したとき、どちらが新しいか分かるように入れる */
  now: string
}

export const mapLink = (placeId: string) => peek(placeId)?.mapsUri ?? `https://www.google.com/maps/place/?q=place_id:${placeId}`
/** 文に名前を出せない場所 */
export const nameless = (plan: Plan, day?: number) => plan.days.filter((_, i) => day === undefined || i === day).flatMap(d => [...d.stops, ...(d.lodging ? [d.lodging] : [])]).filter(s => !knownName(s))

export function planText(name: string, c: Conditions, plan: Plan, o: ShareOptions): string {
  const last = plan.days.length - 1, out: string[] = []
  const title = (s: Stop) => { const n = knownName(s), kind = s.kind === 'sight' || s.kind === 'other' ? '' : KIND[s.kind]; return s.kind === 'lodging' ? `宿：${n ?? '（名前は確認中）'}` : n ? `${n}${kind && `（${kind}）`}` : `${KIND[s.kind]}（名前は確認中）` }
  /** 自宅の駅や住所を玄関口にしているときは、その名前を書かない */
  const flat = (s: string) => s.normalize('NFKC').replace(/\s/g, ''), own = flat(c.home ?? '')
  const gate = (label: string) => (own && (flat(label).includes(own) || own.includes(flat(label))) ? '出発地' : label)
  /** 2日目からの出発は、前の日の宿（無ければ最後の所）。計算したときに名前が取れていないと、保存してある名前は使えない */
  const from = (i: number) => { const d = plan.days[i - 1], s = d.lodging ?? d.stops.at(-1), l = plan.days[i].startPoint.label; return (s && knownName(s)) ?? (l.startsWith('（') ? '前の日の宿' : l) }
  const link = (s: Stop) => (o.links ? [mapLink(s.placeId)] : [])
  /** 調べた便が入っている区間だけ、便の時刻を書く（目安の分数は、前後の時刻で分かる） */
  const ride = (l: Leg | undefined, t: Stop['transitIn']) => (l && t ? [`（${t.depart ? `${t.depart}発→` : ''}${t.arrive}着の便）`] : l?.mode === 'car' ? [`（${LEGMODE.car} ${legMin(l)}）`] : [])
  out.push(name)
  if (o.day === undefined) out.push(`${last ? fmtSpan(plan.days[0].date, plan.days[last].date, o.now) : fmtSpan(plan.days[0].date, null, o.now).split('〜')[0]}・${fmtNights(last)}`)
  out.push(`${fmtDate(o.now.slice(0, 10))}${o.now.slice(11)} 時点の予定`)
  if (o.note.trim()) out.push('', o.note.trim())
  plan.days.forEach((d, i) => {
    if (o.day !== undefined && i !== o.day) return
    out.push('', `■ ${i + 1}日目 ${fmtDate(d.date)}`)
    if (i === 0 && o.home && c.startBasis === 'home' && c.start) out.push(`${c.start.slice(11, 16)} 家を出る`)
    out.push(`${showTime(d.startTime, d.startApprox)} ${i === 0 ? `${gate(d.startPoint.label)} 着` : `${from(i)} 発`}`)
    d.stops.forEach((s, j) => out.push(...ride(d.legs[j], s.transitIn), `${showTime(s.arrive, s.approx)}–${showTime(s.depart, s.approx)} ${title(s)}`, ...link(s)))
    if (d.lodging) out.push(...ride(d.lodgingLeg, d.lodging.transitIn), `${showTime(d.lodging.arrive, d.lodging.approx)} ${title(d.lodging)}`, ...link(d.lodging))
    else if (i < last) out.push('宿：未定')
    if (i === last) {
      const end = c.origin ? gate(c.origin.label) : '玄関口', arrive = homeArrive(c, d)
      out.push(...ride(d.returnLeg, d.returnTransit), `${d.returnLeg ? `${showTime(fromMin(toMin(d.endTime) - d.slackMinutes), d.returnApprox)} ${end} 着、${showTime(d.endTime, d.endApprox)} 発` : `${showTime(d.endTime, d.endApprox)} ${end} 発`}`)
      if (o.home && arrive) out.push(`${arrive}${d.endApprox && !c.homeTravelMin ? '頃' : ''} 家に着く`)
    }
  })
  out.push('')
  if (out.some(x => /\d頃/.test(x))) out.push('「頃」の付いた時刻は目安です。')
  out.push('場所の情報：Google Maps')
  return out.join('\n')
}
