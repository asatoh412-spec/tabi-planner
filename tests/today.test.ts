import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import TodayCard from '../src/components/TodayCard'
import { scheduleAndValidate } from '../src/lib/schedule'
import { END, START, directionsUrl, followEdit, forecast, latestLeave, left, loadMark, onTrip, skipIdeas, skipped, staying, storeMark, todayOf } from '../src/lib/today'
import { fromMin, toMin } from '../src/lib/time'
import { conditions, day, fakeFetch, place, plan, settings, stop } from './helpers'
import type { Mark } from '../src/lib/today'
import type { Conditions, Day, Plan, Stop } from '../src/types'

const lodging = (id: string): Stop => stop(id, 0, { kind: 'lodging' })
/** 2日の旅行を、いつもの計算に通してから使う（1日目：駅→a→b→c→宿、2日目：宿→d→駅） */
async function trip(o: { c?: Partial<Conditions>; d1?: Partial<Day>; d2?: Partial<Day>; b?: Partial<Stop>; cStop?: Partial<Stop> } = {}) {
  const calls = fakeFetch()
  place('a', 1); place('b', 2); place('c', 3); place('h', 4); place('d', 3)
  const c = conditions(o.c)
  const p = await scheduleAndValidate(settings, c, plan([day('2027-02-06', [stop('a'), stop('b', 60, o.b), stop('c', 60, o.cStop)], { lodging: lodging('h'), ...o.d1 }), day('2027-02-07', [stop('d')], { endTime: '13:00', ...o.d2 })]))
  calls.length = 0
  return { c, p, calls }
}
const at = (hhmm: string) => toMin(hhmm)
const times = (f: ReturnType<typeof forecast>) => f.rows.map(r => `${r.id.replace('s-', '')} ${fromMin(r.arrive)}${r.past ? '済' : ''}${r.skipped ? '飛' : ''}`)

test('当日：何も知らせなければ、保存してある予定の時刻のまま、時刻でいまの所とつぎが決まる', async () => {
  const { p, calls } = await trip()
  assert.deepEqual(p.days[0].stops.map(s => `${s.arrive}-${s.depart}`), ['09:13-10:13', '10:26-11:26', '11:39-12:39'])
  const f = forecast(p, 0, at('10:30'), null)
  assert.deepEqual([f.state, f.here, fromMin(f.leave), f.next!.id, f.late, f.problems.length], ['stay', 's-b', '11:26', 's-c', 0, 0])
  assert.deepEqual(times(f), ['a 09:13済', 'b 10:26', 'c 11:39', 'h 12:52'])
  const go = forecast(p, 0, at('10:20'), null)
  assert.deepEqual([go.state, go.here, go.next!.id], ['move', 's-a', 's-b'])
  assert.deepEqual([forecast(p, 0, at('08:00'), null).state, forecast(p, 1, at('08:00'), null).state], ['before', 'stay'])
  const inn = forecast(p, 0, at('13:00'), null)
  assert.deepEqual([inn.state, inn.here, inn.next], ['stay', 's-h', undefined])
  assert.equal(calls.length, 0)
})
test('当日：「ここを出た」で残りをいまからの時刻に直す。予定そのものは変えず、通信もしない', async () => {
  const { p, calls } = await trip(), before = JSON.stringify(p)
  const m = left(p, 0, 's-a', at('11:00'), null)
  const f = forecast(p, 0, at('11:05'), m)
  assert.deepEqual([f.state, f.here, f.next!.id, f.late], ['move', 's-a', 's-b', 47])
  assert.deepEqual(times(f), ['a 09:13済', 'b 11:13', 'c 12:26', 'h 13:39'])
  // そのあとは、押さなくても時刻で進む
  assert.deepEqual([forecast(p, 0, at('12:00'), m).here, forecast(p, 0, at('12:20'), m).state], ['s-b', 'move'])
  // 早く出れば早まる
  assert.equal(forecast(p, 0, at('10:00'), left(p, 0, 's-a', at('10:00'), null)).late, -13)
  assert.equal(JSON.stringify(p), before)
  assert.equal(calls.length, 0)
})
test('当日：「まだここにいる」と知らせると、出たと聞くまで、いま出るものとして計算する。早く着いたら滞在の分だけいる', async () => {
  const { p } = await trip()
  const m = staying(p, 0, 's-a', at('10:40'), null)
  assert.deepEqual([m.since, forecast(p, 0, at('10:40'), m).due, forecast(p, 0, at('10:40'), m).rows[1].arrive], ['09:13', at('10:13'), at('10:53')])
  const later = forecast(p, 0, at('11:30'), m)
  assert.deepEqual([later.state, later.here, fromMin(later.leave), later.late], ['stay', 's-a', '11:30', 77])
  const b = staying(p, 0, 's-b', at('10:30'), null)
  assert.equal(fromMin(forecast(p, 0, at('10:30'), b).leave), '11:26') // 予定どおりの所なら、予定の時刻まで
  assert.equal(fromMin(forecast(p, 0, at('10:30'), staying(p, 0, 's-c', at('10:30'), null)).leave), '11:30') // a から c へ先回り
  assert.deepEqual(times(forecast(p, 0, at('10:30'), staying(p, 0, 's-c', at('10:30'), null))), ['a 09:13済', 'b 10:26済', 'c 11:39', 'h 11:43'])
  // 選んだあとで滞在を延ばしたら、出る時刻も延びる
  const longer = await scheduleAndValidate(settings, conditions(), { ...p, days: p.days.map((d, i) => (i ? d : { ...d, stops: d.stops.map(s => (s.id === 's-b' ? { ...s, stayMin: 75 } : s)) })) })
  const f = forecast(longer, 0, at('10:30'), b)
  assert.deepEqual([fromMin(f.leave), f.late], ['11:41', 0])
  // 2日目の宿：いつもの時刻まで。過ぎていれば今
  assert.deepEqual(['08:00', '09:30'].map(t => fromMin(forecast(p, 1, at(t), staying(p, 1, START, at(t), null)).leave)), ['09:00', '09:30'])
})
test('当日：間に合わない所を知らせ、必須・固定でない所から、飛ばせば間に合う案を出す', async () => {
  const { c, p } = await trip({ cStop: { pinned: true } })
  assert.equal(skipIdeas(c, p, 0, at('10:00'), null).length, 0) // 困っていなければ出さない
  const m = left(p, 0, 's-a', at('16:00'), null), f = forecast(p, 0, at('16:00'), m)
  // 宿には19時までだが、この日の終わりは17時なので17時まで
  assert.deepEqual(f.problems.map(x => `${x.id} ${x.text}`), ['s-h 着くのが18:39になる（17:00までの想定）'])
  const { c: c2, p: p2 } = await trip({ d1: { endTime: '20:00' }, cStop: { pinned: true } })
  const m2 = left(p2, 0, 's-a', at('16:50'), null), ideas = skipIdeas(c2, p2, 0, at('16:50'), m2)
  assert.deepEqual(ideas.map(x => [x.stop.id, x.after.problems.length]), [['s-b', 0]])
  assert.equal(skipIdeas({ ...c2, wishes: [{ id: 'w', priority: 'must', text: 'b', placeId: 'b' }] }, p2, 0, at('16:50'), m2).length, 0)
  const s = forecast(p2, 0, at('16:50'), skipped(p2, 0, 's-b', m2))
  assert.deepEqual([s.next!.id, s.next!.via, s.next!.arrive, s.next!.approx], ['s-c', { minutes: 26, mode: 'walk' }, at('17:16'), true]) // 飛ばした所を通る長さのまま（長め）
  assert.deepEqual(times(s), ['a 09:13済', 'b 10:26飛', 'c 17:16', 'h 18:29'])
})
test('当日：閉まる時刻は、手元にある営業時間で確かめる', async () => {
  const { p } = await trip()
  place('c', 3, { periods: [{ open: { day: 6, hour: 9, minute: 0 }, close: { day: 6, hour: 14, minute: 0 } }] }) // 2027-02-06 は土曜
  assert.equal(forecast(p, 0, at('10:00'), null).problems.length, 0)
  assert.match(forecast(p, 0, at('12:30'), left(p, 0, 's-a', at('12:30'), null)).problems[0].text, /14:00まで/)
  assert.equal(fromMin(latestLeave(p, 0, at('10:00'), null)!), '11:30') // 11:34 に出ると、c が 13:00〜14:00
  place('c', 3)
})
test('当日：遅くとも何時に出ればよいか。4時間いても平気なら出さない。もう間に合わないときも出さない', async () => {
  const { p } = await trip({ d1: { endTime: '15:00' } })
  assert.equal(fromMin(latestLeave(p, 0, at('10:00'), null)!), '12:20') // 宿に15時まで：13+60+13+60+13分
  assert.equal(latestLeave(p, 0, at('10:20'), null), undefined) // 移動中
  assert.equal(latestLeave(p, 0, at('16:00'), staying(p, 0, 's-a', at('16:00'), null)), undefined)
  const { p: long } = await trip({ d1: { endTime: '23:00' } })
  assert.equal(latestLeave(long, 0, at('10:00'), null), undefined)
})
test('当日：調べた便には、間に合えばその時刻で乗り、遅れたら知らせて目安の分数で進める。前の場所を飛ばしたら、その便は使わない', async () => {
  place('far', 20)
  const calls = fakeFetch(); place('a', 1); place('b', 2); place('h', 21); place('n', 2.5)
  const c = conditions(), p = await scheduleAndValidate(settings, c, plan([day('2027-02-06', [stop('a'), stop('b'), stop('far', 60, { transitIn: { depart: '12:00', arrive: '12:40' } })], { lodging: lodging('h') }), day('2027-02-07', [])]))
  calls.length = 0
  assert.equal(p.days[0].legs[2].mode, 'train')
  const min = p.days[0].legs[2].minutes
  assert.deepEqual(forecast(p, 0, at('11:40'), left(p, 0, 's-b', at('11:50'), null)).next!.ride, { depart: '12:00', arrive: '12:40' })
  const f = forecast(p, 0, at('12:10'), left(p, 0, 's-b', at('12:10'), null))
  assert.deepEqual([f.next!.arrive, f.next!.approx, f.next!.ride], [at('12:10') + min, true, undefined])
  assert.match(f.problems[0].text, /12:00発の便に間に合わない/)
  assert.equal(skipIdeas(c, p, 0, at('12:10'), left(p, 0, 's-b', at('12:10'), null)).length, 0) // 便の行き先を飛ばしても、便に乗れるようにはならない
  // 乗る前の寄り道を飛ばせば乗れるときは、勧める
  const via = await scheduleAndValidate(settings, c, plan([day('2027-02-06', [stop('a'), stop('b'), stop('n'), stop('far', 60, { transitIn: { depart: '12:20', arrive: '13:00' } })], { lodging: lodging('h') }), day('2027-02-07', [])]))
  calls.length = 0
  const late = left(via, 0, START, at('09:45'), null) // n を出るのは 13:17。a か b を飛ばせば 12:17
  assert.deepEqual(skipIdeas(c, via, 0, at('09:45'), late).map(x => [x.stop.id, x.rest]), [['s-a', 0], ['s-b', 0]]) // n を飛ばすと便の出る所が変わるので、勧めない
  assert.equal(fromMin(latestLeave(p, 0, at('11:00'), null)!), '12:00')
  const s = forecast(p, 0, at('10:00'), skipped(p, 0, 's-b', null))
  assert.deepEqual([s.rows[2].ride, s.rows[2].via, s.rows[2].arrive], [undefined, { minutes: 13 + min, mode: 'train' }, at('10:13') + 13 + min])
  assert.equal(calls.length, 0)
})
test('当日：最終日は、玄関口を出る時刻に間に合うかを見る。出る時刻を過ぎたら終わり', async () => {
  const { p } = await trip()
  assert.deepEqual(p.days[1].stops.map(s => `${s.arrive}-${s.depart}`), ['09:13-10:13'])
  const f = (now: string, m = null as ReturnType<typeof left> | null) => forecast(p, 1, at(now), m)
  assert.deepEqual([f('10:20').next!.id, f('10:20').next!.arrive], [END, at('10:31')])
  assert.match(f('12:50', left(p, 1, 's-d', at('12:50'), null)).problems[0].text, /13:00発に間に合わない（13:15頃着）/)
  assert.match(f('12:35', left(p, 1, 's-d', at('12:35'), null)).problems[0].text, /13:00発まで約7分しかない/)
  assert.deepEqual([f('11:00').state, f('11:00').here, f('11:00').problems.length, f('13:00').state], ['stay', END, 0, 'done'])
})
test('当日：日付をまたいでも、前の日の予定が済むまでは前の日のまま。宿に着いていれば次の日', async () => {
  const { p } = await trip({ d1: { startTime: '21:00', endTime: '23:30' } })
  assert.equal(p.days[0].lodging!.arrive, '24:52')
  const iso = (d: string, t: string) => new Date(`${d}T${t}:00+09:00`).toISOString()
  assert.deepEqual(todayOf(p, null, iso('2027-02-06', '22:00')), { di: 0, now: at('22:00') })
  assert.deepEqual(todayOf(p, null, iso('2027-02-07', '00:30')), { di: 0, now: at('24:30') })
  assert.deepEqual(todayOf(p, null, iso('2027-02-07', '01:00')), { di: 1, now: at('01:00') })
  // 遅れていれば、着くまで前の日
  const m = left(p, 0, 's-b', at('24:20'), null)
  assert.deepEqual([m.at, forecast(p, 0, at('24:40'), m).here, todayOf(p, m, iso('2027-02-07', '01:00'))!.di, todayOf(p, m, iso('2027-02-07', '05:00'))!.di], ['24:20', 's-c', 0, 1])
  assert.deepEqual([todayOf(p, null, iso('2027-02-05', '12:00')), todayOf(p, null, iso('2027-02-08', '01:00'))], [null, null])
})
test('当日：ほかの案・ほかの日の印や、予定から外した所の印は使わない', async () => {
  const { p } = await trip(), same = JSON.stringify(forecast(p, 0, at('10:30'), null))
  const m = left(p, 0, 's-a', at('11:00'), null)
  for (const x of [{ ...m, plan: 'q' }, { ...m, date: '2027-02-07' }, { ...m, id: 's-zzz' }, { ...m, id: undefined, at: undefined, skip: ['s-zzz'] }]) assert.equal(JSON.stringify(forecast(p, 0, at('10:30'), x)), same)
  assert.equal(left(p, 1, START, at('09:00'), { ...m, skip: ['s-b'] }).skip.length, 0) // 日が替わったら、前の日の「飛ばす」は持ち越さない
})
test('当日：古い保存（帰りの区間・便・推定の印が無い）や、立ち寄り先の無い日でも計算できる', async () => {
  const { p } = await trip()
  const old = JSON.parse(JSON.stringify(p)) as Plan
  for (const d of old.days) { delete d.returnApprox; delete d.startApprox; delete d.endApprox; for (const s of d.stops) delete s.approx }
  delete old.days[0].lodging; delete old.days[0].lodgingLeg; delete old.days[1].returnLeg
  assert.equal(forecast(old, 0, at('13:00'), null).state, 'done')
  assert.equal(forecast(old, 1, at('12:00'), null).state, 'done')
  const empty = { ...old, days: [{ ...old.days[0], stops: [], legs: [] }] }
  assert.deepEqual([forecast(empty, 0, at('08:00'), null).state, forecast(empty, 0, at('12:00'), null).state, forecast(empty, 0, at('12:00'), null).late], ['before', 'done', 0])
})
test('当日の印：端末に控えて読み直せる。壊れた控えは無視する', () => {
  const box = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => box.set(k, v), removeItem: (k: string) => box.delete(k) } })
  const m = { plan: 'p', date: '2027-02-06', id: 's-a', at: '11:00', skip: ['s-b'] }
  storeMark(m); assert.deepEqual(loadMark(), m)
  for (const bad of ['{', 'null', '3', '{"plan":"p"}', '{"plan":"p","date":"x","skip":3}', '{"plan":"p","date":"x","skip":[],"id":"a","at":600}', '{"plan":"p","date":"x","skip":[],"id":"a","at":"abc"}', '{"plan":"p","date":"x","skip":[],"id":3}']) { box.set('tabi-today', bad); assert.equal(loadMark(), null) }
  storeMark(null); assert.equal(box.size, 0)
})
test('道順のリンク：場所のIDと座標を渡し、座標が無ければ名前で。出発地は書かない（端末の今いる所から）', () => {
  const u = new URL(directionsUrl({ name: '兼六園', lat: 36.56, lng: 136.66, placeId: 'x' }, 'walk'))
  assert.deepEqual([u.searchParams.get('destination'), u.searchParams.get('destination_place_id'), u.searchParams.get('travelmode'), u.searchParams.has('origin')], ['36.56,136.66', 'x', 'walking', false])
  assert.equal(new URL(directionsUrl({ name: '金沢駅', lat: NaN, lng: NaN }, 'train')).searchParams.get('destination'), '金沢駅')
})
test('当日：いる所・着いた所では、済んだことを知らせない', async () => {
  // 居る所の営業時間は、着いた時刻ではなく今から先を見る（休憩の前に着いて、いまは再開したあと）
  const { p } = await trip({ d1: { endTime: '15:00' } })
  place('a', 1, { periods: [{ open: { day: 6, hour: 10, minute: 0 }, close: { day: 6, hour: 17, minute: 0 } }] })
  assert.match(forecast(p, 0, at('09:10'), null).problems[0].text, /開店前/)
  assert.equal(forecast(p, 0, at('10:05'), null).problems.length, 0)
  place('a', 1)
  // 飛ばすとした所に、やはり居るとき
  const here = forecast(p, 0, at('10:30'), staying(p, 0, 's-b', at('10:30'), skipped(p, 0, 's-b', null)))
  assert.deepEqual([here.here, here.rows[1].skipped, here.state], ['s-b', false, 'stay'])
  // 遅れて宿・玄関口に着いたあと
  const slow = left(p, 0, 's-a', at('14:00'), null), inn = (t: string) => forecast(p, 0, at(t), slow) // 宿に 16:39（15時まで）
  assert.deepEqual([inn('16:30').problems.length, inn('16:45').here, inn('16:45').problems.length], [1, 's-h', 0])
  const { p: q } = await trip({ d2: { returnTransit: { depart: '10:20', arrive: '10:40' } } })
  const gate = left(p, 1, 's-d', at('12:30'), null) // 玄関口に 12:48（13:00 発）
  assert.deepEqual([forecast(p, 1, at('12:40'), gate).problems.length, forecast(p, 1, at('12:50'), gate).here, forecast(p, 1, at('12:50'), gate).problems.length], [1, END, 0])
  const missed = left(q, 1, 's-d', at('10:30'), null)
  assert.equal(forecast(q, 1, at('10:35'), missed).problems.length, 1)
  assert.deepEqual([forecast(q, 1, at('10:50'), missed).here, forecast(q, 1, at('10:50'), missed).problems.length], [END, 0])
})
test('当日：境目。玄関口には15分前まで、日付をまたいだら朝5時まで、飛ばす案は3つまで', async () => {
  const { p } = await trip()
  const slack = (t: string) => forecast(p, 1, at(t), left(p, 1, 's-d', at(t), null)).problems.length // 18分で着く
  assert.deepEqual([slack('12:27'), slack('12:28')], [0, 1])
  const { p: late } = await trip({ d1: { startTime: '21:00', endTime: '23:30' } })
  const m = staying(late, 0, 's-b', at('23:30'), null), di = (t: string) => todayOf(late, m, new Date(`2027-02-07T${t}:00+09:00`).toISOString())!.di
  assert.deepEqual([di('04:59'), di('05:00')], [0, 1])
  fakeFetch(); for (const [i, id] of ['a', 'b', 'c', 'd', 'e'].entries()) place(id, 1 + i / 100)
  place('h', 1.1)
  const c = conditions(), many = await scheduleAndValidate(settings, c, plan([day('2027-02-06', ['a', 'b', 'c', 'd', 'e'].map(x => stop(x)), { lodging: lodging('h') }), day('2027-02-07', [])]))
  assert.equal(skipIdeas(c, many, 0, at('12:30'), left(many, 0, START, at('12:30'), null)).length, 3)
})
test('当日：予定を直したら、出た所の印も合わせる', async () => {
  const { p } = await trip(), d = p.days[0], [a, b, c] = d.stops
  const m = left(p, 0, 's-b', at('12:00'), null), ed = (stops: Stop[], x: Mark = m) => followEdit(d, { ...d, stops }, x)
  assert.deepEqual(ed([a, c]), { ...m, id: 's-a', since: undefined }) // 出た所を外す：前の所を同じ時刻に出た
  assert.equal(ed([b, c], left(p, 0, 's-a', at('11:00'), null))!.id, START)
  assert.equal(ed([a, b]), m); assert.equal(ed([b, c]), m); assert.equal(ed([b, a, c], left(p, 0, 's-c', at('13:00'), null))!.id, 's-c') // 先の所・済んだ所を直す
  assert.equal(ed([a, c, b]), null); assert.equal(ed([b, a, c]), null); assert.equal(ed([c]), null); assert.equal(ed([stop('x'), stop('y')]), null) // どこまで済んだか分からない
})
test('当日：旅の最中か。最終日に玄関口を出る時刻を過ぎたら、もう出さない', async () => {
  const { p } = await trip(), real = Date
  const on = (t: string) => { globalThis.Date = class extends real { constructor(...x: []) { super(...(x.length ? x : [`${t}:00+09:00`] as unknown as [])) } } as DateConstructor; try { return onTrip(p, null) } finally { globalThis.Date = real } }
  assert.deepEqual(['2027-02-05T12:00', '2027-02-06T07:00', '2027-02-07T12:59', '2027-02-07T13:00'].map(on), [false, true, true, false])
})
test('当日の表示：便があるときは「乗り場へ」、営業時間を確かめていなければ断る、日帰りは出発と帰りを分ける', async () => {
  const { c, p } = await trip({ d1: { endTime: '15:00' } })
  const html = (q: Plan, di: number, t: string, mark: Mark | null = null) => renderToStaticMarkup(createElement(TodayCard, { c, plan: q, di, now: at(t), f: forecast(q, di, at(t), mark), mark, setMark: () => {} })).replace(/<[^>]+>/g, '')
  assert.match(html(p, 0, '10:00'), /12:20までに出れば、あとの予定に間に合います/)
  assert.doesNotMatch(html(p, 0, '10:00'), /まだ確かめていません/)
  const { p: ride } = await trip({ d2: { returnTransit: { depart: '12:00', arrive: '12:20' } } })
  assert.match(html(ride, 1, '10:00'), /12:00発の便に乗れるように、乗り場へ/)
  assert.doesNotMatch(html(ride, 1, '10:00'), /までに出れば/)
  assert.match(html(ride, 1, '08:00'), /乗り場までの時間は入っていません/)
  const far = { ...p, days: p.days.map(d => ({ ...d, stops: d.stops.map(s => (s.id === 's-c' ? { ...s, placeId: '未取得' } : s)) })) }
  assert.match(html(far, 0, '10:00'), /まだ確かめていません/)
  assert.match(html(far, 0, '11:30'), /3か所目（名所）/)
  assert.match(html(p, 1, '08:00'), /宿（場所h）/)
  assert.match(html({ ...p, days: [{ ...p.days[0], lodging: undefined }, p.days[1]] }, 1, '08:00'), /いま場所h/)
  assert.match(html({ ...p, days: [{ ...p.days[1] }] }, 0, '09:30'), /場所h（出発）.*駅（帰り）/)
  assert.equal(html(p, 1, '13:00'), '')
})
