import type { EventInfo, Trip } from '../types'

/**
 * できた案を先に保存し、見頃・イベント（返事まで最大10分）は後から足す。待っている間にアプリが閉じても、費用のかかった案は残る。
 * stopped（「今の案で止める」）が来たら待つのをやめる。もう頼んだ検索の返事は、来たときに足す。
 * 先の保存に失敗したら、見頃を trip に入れてからもう一度保存し、止めたあとに来た返事は、保存できていれば足す。それも失敗したら例外にする（呼び出した側が trip を持っていて、保存し直せる）
 */
export async function saveFirst(trip: Trip, o: {
  /** 見頃・イベントの検索。調べないなら無し */
  events?: () => Promise<EventInfo[]>; stopped: Promise<unknown>
  save: (t: Trip) => Promise<void>; add: (id: string, events: EventInfo[]) => Promise<void>
  onSaved: () => void; progress: (msg: string) => void
}): Promise<void> {
  let saved = await o.save(trip).then(() => true, () => false)
  if (saved) o.onSaved()
  if (o.events) {
    o.progress(`${saved ? 'プランを保存しました。' : ''}見頃・イベントを調べています`)
    const got = o.events().then(
      ev => (saved ? ev.length ? o.add(trip.id, ev).catch(e => o.progress(`見頃・イベントを保存できませんでした：${(e as Error).message}`)) : undefined : void (trip.events = ev)),
      e => o.progress(`見頃・イベントの取得に失敗：${(e as Error).message}`))
    await Promise.race([got, o.stopped])
  }
  if (saved) return
  const had = trip.events
  await o.save(trip)
  saved = true
  o.onSaved()
  if (trip.events !== had) await o.add(trip.id, trip.events).catch(e => o.progress(`見頃・イベントを保存できませんでした：${(e as Error).message}`)) // 保存している間に返事が来た
}
