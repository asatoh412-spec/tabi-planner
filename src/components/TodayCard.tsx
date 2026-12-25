import { coordOf, legMin, showTime } from '../lib/schedule'
import { peek, wordOf } from '../lib/live'
import { fromMin } from '../lib/time'
import { END, START, directionsUrl, latestLeave, left, skipIdeas, skipped, staying, type Forecast, type Mark, type Row } from '../lib/today'
import { transitLinks } from '../lib/transit'
import { KIND, LEGMODE } from '../lib/words'
import type { Conditions, Plan } from '../types'
import Icon from './Icon'

const span = (min: number) => `${min >= 60 ? `${Math.floor(min / 60)}時間` : ''}${min % 60 || min < 60 ? `${min % 60}分` : ''}`

/**
 * 旅の当日に、いまいる所と次に行く所を出す。「ここを出た」を押すと、残りの時刻をいまからに直し、間に合わない所があれば飛ばす案を出す。
 * 保存してある区間の分数だけで計算するので、何度押しても費用はかからず、圏外でも使える。予定そのものは変えない
 */
export default function TodayCard({ c, plan, di, now, f, mark, setMark }: { c: Conditions; plan: Plan; di: number; now: number; f: Forecast; mark: Mark | null; setMark: (m: Mark | null) => void }) {
  const day = plan.days[di], isLast = di === plan.days.length - 1
  if (f.state === 'done' && isLast) return null // 旅の終わり
  const gate = c.origin?.label ?? '玄関口'
  /** 圏外で開き直したときは名前を取れないので、何番目の何かで出す（Google の名前は保存しない決まり） */
  const name = (id: string) => {
    if (id === START) return di > 0 && plan.days[di - 1].lodging ? `宿（${day.startPoint.label}）` : day.startPoint.label
    if (id === END) return gate
    if (id === day.lodging?.id) return day.lodging.official?.name ?? peek(day.lodging.placeId)?.name ?? '宿'
    const i = day.stops.findIndex(s => s.id === id), s = day.stops[i]
    return s ? s.official?.name ?? peek(s.placeId)?.name ?? wordOf(s.placeId) ?? `${i + 1}か所目（${KIND[s.kind]}）` : ''
  }
  const time = (r: Row) => showTime(fromMin(r.arrive), r.approx)
  const mine = mark?.plan === plan.id && mark.date === day.date ? mark : null
  const moving = f.state === 'move' || f.state === 'before'
  const toId = f.state === 'before' ? START : f.next?.id
  const { next } = f
  const limit = f.state === 'stay' ? latestLeave(plan, di, now, mark) : undefined
  const over = f.due !== undefined ? now - f.due : 0
  /** 日帰りは、出発と帰りが同じ玄関口になる */
  const both = di === 0 && isLast
  const ideas = skipIdeas(c, plan, di, now, mark)
  const lastRow = f.rows.filter(r => !r.skipped).at(-1)
  const at = (r: Row) => (r.id === END ? c.origin?.coord : r.stop && coordOf(r.stop)) ?? undefined
  const from = f.rows.find(r => r.id === f.here), here = (from && at(from)) ?? day.startPoint
  const mode = next && (next.via?.mode ?? next.leg?.mode)
  const known = (id: string) => !/^\d+か所目|^宿$/.test(name(id))

  return <section className="box today no-print" aria-label="いま・つぎ">
    <div className="today-head"><b>{showTime(fromMin(now))}</b> {di + 1}日目
      {Math.abs(f.late) >= 5 && f.state !== 'done' && <span className={`badge ${f.late > 0 ? 'warn' : ''}`}>予定より{span(Math.abs(f.late))}{f.late > 0 ? 'おくれ' : '早い'}</span>}
      {mine && <button className="link small" onClick={() => setMark(null)}>元の予定の時刻に戻す</button>}
    </div>
    <div className="today-here">
      <label>いま
        <select value={moving ? 'moving' : f.state === 'done' ? 'done' : f.here} onChange={e => setMark(staying(plan, di, e.target.value, now, mark))}>
          {moving && toId && <option value="moving" disabled>{name(toId)} へ移動中</option>}
          {f.state === 'done' && <option value="done" disabled>きょうの予定は済み</option>}
          <option value={START}>{name(START)}{both && '（出発）'}</option>
          {f.rows.map(r => <option key={r.id} value={r.id}>{name(r.id)}{both && r.id === END && '（帰り）'}</option>)}
        </select>
      </label>
      {f.state === 'stay' && next && <button className="primary" onClick={() => setMark(left(plan, di, f.here, now, mark))}>ここを出た</button>}
    </div>
    {f.state === 'before' && <p>{showTime(day.startTime, day.startApprox)} {gate} 着{c.startBasis === 'home' && c.start && `（家を${c.start.slice(11, 16)}に出る）`}</p>}
    {f.state === 'stay' && next && <p>{over > 0 ? `出る予定を${span(over)}過ぎています`  : `${showTime(fromMin(f.leave), !!from?.approx)}に出る予定`}{limit !== undefined && (next.ride
      ? <>。<b>{next.ride.depart ? `${next.ride.depart}発` : `${next.ride.arrive}着`}の便</b>に乗れるように、乗り場へ</>
      : limit > Math.max(now, f.leave)
        ? <>。<b>{showTime(fromMin(limit))}{f.rows.some(r => !r.past && r.approx) && 'ごろ'}までに出れば</b>、あとの予定に間に合います{f.rows.some(r => !r.past && r.ride) && '（便の乗り場までの時間は入っていません）'}</>
        : '。これより遅れると、あとの予定に間に合いません')}</p>}
    {f.unchecked && next && <p className="note">これから行く所の営業時間は、まだ確かめていません（つながる所で開き直すと確かめます）</p>}
    {f.here === END && <p>{showTime(day.endTime, day.endApprox)}発の予定</p>}
    {!next && !isLast && <p>あすは{plan.days[di + 1].startTime}に出発</p>}
    {next && <p className="today-next"><span className="note">つぎ</span> <b>{time(next)}</b> <Icon name={next.id === END ? 'gate' : next.stop!.kind} size={16} /><b>{name(next.id)}</b>
      {next.leg && <span className="note">{next.ride ? `${next.ride.depart ? `${next.ride.depart}発→` : ''}${next.ride.arrive}着の便` : next.via ? `${LEGMODE[next.via.mode]} 長くて約${next.via.minutes}分` : `${LEGMODE[next.leg.mode]} ${legMin(next.leg)}`}</span>}
      {f.state !== 'before' && <a className="bk" href={directionsUrl({ name: name(next.id), ...at(next), placeId: next.id === END ? c.origin?.placeId : next.stop!.placeId }, mode)} target="_blank" rel="noreferrer">道順</a>}
      {mode === 'train' && known(f.here) && known(next.id) && <a className="bk" href={transitLinks(f.here === START ? day.startPoint.label : name(f.here), name(next.id), here, at(next) ?? { lat: NaN, lng: NaN }, day.date, fromMin(f.state === 'stay' ? Math.max(now, f.leave) : now))[0].url} target="_blank" rel="noreferrer">便を調べる</a>}
    </p>}
    {f.problems.length > 0 && <div className="today-bad">
      <b>このままだと</b>
      <ul>{f.problems.map((x, i) => <li key={i}>{name(x.id)}：{x.text}</li>)}</ul>
      {ideas.length > 0 && <div className="row wrap">{ideas.map(({ stop, after, rest }) => { const end = after.rows.filter(r => !r.skipped).at(-1); return <button key={stop.id} onClick={() => setMark(skipped(plan, di, stop.id, mark))}>{name(stop.id)} を飛ばす<small>{rest ? `（残り${rest}件）` : end ? `（${name(end.id)}に${time(end)}）` : ''}</small></button> })}</div>}
    </div>}
    {next && lastRow && lastRow.id !== next.id && <p className="note">このあと {name(lastRow.id)} に {time(lastRow)}着{lastRow.id === END && `（${showTime(day.endTime, day.endApprox)}発）`}</p>}
  </section>
}
