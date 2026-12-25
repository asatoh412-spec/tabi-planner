import { useEffect, useState } from 'react'
import { newId } from '../db'
import { fetchLive, peek, wordOf } from '../lib/live'
import { LEVELS, listName, nextTrip } from '../lib/records'
import { mapLink } from '../lib/share'
import { addDays, fmtDate, fmtNights, fmtSpan, nightsOf } from '../lib/time'
import { KIND } from '../lib/words'
import type { Conditions, PrefSpots, Trip, TripLog, TripLogItem } from '../types'

/** 旅行のあとの記録を見返す。記録だけから出すので、旅行を一覧から消したあとや、別の端末で記録だけを読み込んだときも見られる */
export default function TripReview({ log, trip, data, onBack, onEdit, onNext }: { log: TripLog; /** 一覧に残っていれば */ trip?: Trip; data: PrefSpots[]; onBack: () => void; onEdit?: () => void; onNext: (c: Conditions) => void }) {
  const went = log.items.filter(i => i.visited), missed = log.items.filter(i => !i.visited)
  const [open, setOpen] = useState(false)
  const [fresh, setFresh] = useState(true)
  const next = trip && nextTrip(trip.conditions, log, data, newId), nights = nightsOf(log.start, log.end)
  useEffect(() => { scrollTo(0, 0) }, []) // 一覧は画面の下の方にあるので、そのままだと途中から始まる
  const dropped = next ? next.gone.map(w => w.text).filter(t => !next.out.includes(t)) : [] // 除外に入れるものは、そちらにだけ出す
  const days = [...new Set(went.map(i => i.day))].sort((a, b) => a - b)
  return (
    <section className="page records">
      <button className="link" onClick={onBack}>← 戻る</button>
      <h1>{log.tripName}</h1>
      <p className="note">{fmtSpan(log.start, log.end)}{nights !== null && `・${fmtNights(nights)}`}・行った所 {went.length}か所</p>
      {log.memo && <p className="trip-memo">{log.memo}</p>}
      {went.length === 0 && <p className="note">行った所に、まだチェックが付いていません。</p>}
      {days.map(d => <div key={d} className="box">
        <h3>{d + 1}日目 {fmtDate(addDays(log.start, d))}</h3>
        <ul className="spot-list review">{went.filter(i => i.day === d).map((i, k) => <Place key={k} x={i} listed={listName(i.spot, data)} only={log.items.filter(o => o.spot === i.spot).length === 1} />)}</ul>
      </div>)}
      {missed.length > 0 && <details className="box" onToggle={e => setOpen(e.currentTarget.open)}>
        <summary>予定にあって、行かなかった所（{missed.length}か所）</summary>
        {open /* 開くまで、名前を取りに行かない */ && <ul className="spot-list review">{missed.map((i, k) => <Place key={k} x={i} listed={listName(i.spot, data)} only={log.items.filter(o => o.spot === i.spot).length === 1} />)}</ul>}
      </details>}
      {!!log.extraPrefs?.length && <p className="note">通っただけ・乗り換えで降りた県：{log.extraPrefs.map(e => `${data.find(d => d.code === e.code)?.name ?? ''}（${LEVELS[e.level].label}）`).join('、')}</p>}
      <p className="note">情報：Google Maps・名所リスト</p>
      {onEdit ? <div className="row"><button onClick={onEdit}>記録を直す</button></div> : <p className="note">{trip ? 'この旅行には、案が残っていないので、記録は直せません。' : 'この旅行は「旅行」の一覧に無いので、記録を見るだけです。'}</p>}
      {next && <div className="box">
        <h3>次の旅に使う</h3>
        <p className="note">この旅行の行き先・移動・希望を入れた、条件の画面を開きます。日付を選び直してから作ってください（押しただけでは費用はかかりません）。</p>
        {(next.gone.length > 0 || next.out.length > 0) && <>
          <label className="check"><input type="checkbox" checked={fresh} onChange={e => setFresh(e.target.checked)} />もう行った所は、次の旅では外す</label>
          {fresh && <p className="note">{[dropped.length > 0 && `希望から外す：${dropped.join('、')}`, next.out.length > 0 && `「除外」に入れる：${next.out.join('、')}`].filter(Boolean).map(x => `${x}。`).join('')}「除外」に入るのは、名所リストにある名所だけです（温泉を除く）。条件の画面で変えられます。</p>}
        </>}
        <div className="row"><button className="primary" onClick={() => onNext(fresh ? next.conditions : trip.conditions)}>次の旅の条件を開く</button></div>
      </div>}
    </section>
  )
}

/** 1か所。名所リストにある名所は、その名前を出す（Google に聞くと、見返すたびに場所の数だけ取得が増える）。ほかは Google に聞き、取れなければ、分かる言葉で代える */
function Place({ x, listed, only }: { x: TripLogItem; listed?: string; /** その名所に当たる所が、この旅で1つだけか（東大寺の大仏殿と二月堂のように2つあると、同じ名前が並んで見分けられない） */ only: boolean }) {
  const [name, setName] = useState<string | null | undefined>(() => peek(x.placeId)?.name ?? (x.kind === 'sight' && only ? listed : undefined))
  useEffect(() => { let off = false; if (name === undefined) fetchLive(x.placeId).then(c => { if (!off) setName(c?.name ?? null) }); return () => { off = true } }, [x.placeId, name])
  const word = wordOf(x.placeId) ?? listed
  return <li>
    <span className="place"><b>{name ?? (name === null ? (word ? `${KIND[x.kind]}（${word}）` : `${KIND[x.kind]}（名前を取れませんでした）`) : '（名前を取得中）')}</b> <small className="note">{x.kind === 'sight' || x.kind === 'other' ? '' : KIND[x.kind]}</small>
      {x.memo && <span className="memo">{x.memo}</span>}</span>
    <a href={mapLink(x.placeId)} target="_blank" rel="noreferrer">地図</a>
  </li>
}
