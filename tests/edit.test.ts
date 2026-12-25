import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addStop, canUndo, kindOf, undoOf, undone } from '../src/lib/edit'
import { CostMeter, regenerateDay } from '../src/lib/generate'
import { scheduleAndValidate } from '../src/lib/schedule'
import { doneStops, forecast, left, remakeToday, skipped, startFromNow } from '../src/lib/today'
import type { MapArea, Trip } from '../src/types'
import { at, conditions, day, fakeFetch, place, plan, settings, stop, toolReply } from './helpers'

const hours = (o: number, c: number) => ({ periods: [0, 1, 2, 3, 4, 5, 6].map(d => ({ open: { day: d, hour: o, minute: 0 }, close: { day: d, hour: c, minute: 0 } })) })
const area: MapArea = { id: 'ar', name: '町', center: at(0), radiusKm: 5, minZoom: 0, maxZoom: 0, createdAt: '', tilesSavedAt: null }
const tripOf = (p: ReturnType<typeof plan>, c = conditions()): Trip => ({ id: 't', name: '', conditions: c, plans: [p], adoptedPlanId: null, events: [], createdAt: '' })

test('1か所足す：遠回りにならない所に入れ、元の予定は変えず、通信しない', async () => {
  const calls = fakeFetch()
  place('ea', 1); place('eb', 3); place('ec', 5); place('eh', 6)
  const lodging = stop('eh', 0, { kind: 'lodging' })
  const p = await scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('ea', 30), stop('eb', 30), stop('ec', 30)], { lodging }), day('2027-02-07', [stop('ea2', 30)])]))
  const was = JSON.stringify(p), n = calls.length
  const add = (km: number, extra = {}, from = 0) => { const r = addStop(conditions(), p, 0, place('ex', km, extra), 'new', from); return [r.plan.days[0].stops.map(s => s.placeId).join(), r.after] }
  assert.deepEqual(add(4), ['ea,eb,ex,ec', '場所eb'])
  assert.deepEqual(add(0.5), ['ex,ea,eb,ec', '駅'])
  assert.deepEqual(add(5.5), ['ea,eb,ec,ex', '場所ec'])
  // 直線の長さではなく、足して増える分で比べる（3kmと20kmの間の10kmは、遠回りにならない）
  const far = plan([day('2027-02-06', [stop('ea'), stop('eb'), stop('eq')])]); place('eq', 20)
  assert.equal(addStop(conditions({ origin: null }), far, 0, place('ex', 10), 'new').after, '場所eb')
  // もう済んだ所より前には入れない
  assert.deepEqual(add(0.5, {}, 2), ['ea,eb,ex,ec', '場所eb'])
  // 営業時間に合う所を、遠回りより先に選ぶ（ea のあとは9:30ごろ、最後は11:30ごろ）
  assert.deepEqual(add(0.5, hours(11, 23)), ['ea,eb,ec,ex', '場所ec'])
  // 食事は食事どきに（eb のあとは10:50ごろ）
  assert.deepEqual(add(0.5, { type: 'ramen_restaurant' }), ['ea,eb,ex,ec', '場所eb'])
  assert.equal(JSON.stringify(p), was)
  assert.equal(calls.length, n)
})
test('1か所足す：帰りの玄関口に戻る日は、玄関口までの道で考える。立ち寄り先の無い日にも足せる', () => {
  place('fa', 5); place('fb', 2)
  const p = plan([day('2027-02-06', [stop('fa')])])
  assert.equal(addStop(conditions(), p, 0, place('fx', 8), 'n').after, '駅') // どちらでも同じ遠回りなら前に
  const only = addStop(conditions(), plan([day('2027-02-06', [])]), 0, place('fb', 2, { typeLabel: 'カフェ' }), 'n')
  assert.deepEqual(only.plan.days[0].stops.map(s => [s.id, s.placeId, s.kind, s.stayMin, s.pinned]), [['n', 'fb', 'cafe', 45, false]])
})
test('場所の種類：Google の種類から、食事・カフェ・買い物・名所に分ける', () => {
  const k = (type?: string, typeLabel?: string) => kindOf({ type, typeLabel })
  assert.deepEqual([k('japanese_restaurant'), k('bar'), k(undefined, '寿司店'), k('coffee_shop'), k('cafe'), k('gift_shop'), k('market'), k(undefined, 'ショッピング モール'), k('museum'), k('barbecue_area'), k('tourist_attraction', '観光名所'), k()],
    ['meal', 'meal', 'meal', 'cafe', 'cafe', 'shop', 'shop', 'shop', 'sight', 'sight', 'sight', 'sight'])
})
test('元に戻す：変わった案と時刻の条件だけを戻し、採用の印・ほかの案・見頃は残す。続けて戻せる', async () => {
  place('ga', 1); place('gb', 2)
  const c = conditions({ start: '2027-02-06T10:00', end: '2027-02-06T17:00' })
  const p = plan([day('2027-02-06', [stop('ga'), stop('gb')])]), q = plan([day('2027-02-06', [stop('gb')])], { id: 'q' })
  const t0: Trip = { ...tripOf(p, c), plans: [p, q] }
  const t1: Trip = { ...t0, plans: [{ ...p, days: [{ ...p.days[0], stops: [p.days[0].stops[0]] }] }, q] }
  const t2: Trip = { ...t1, conditions: { ...c, end: '2027-02-06T15:00' }, plans: [{ ...t1.plans[0], days: [{ ...t1.plans[0].days[0], endTime: '15:00' }] }, q] }
  const u1 = undoOf('外す', t0, t1)!, u2 = undoOf('早く帰る', t1, t2)!
  assert.deepEqual(u1.before.map(x => x.id), ['p'])
  assert.equal(undoOf('何も', t0, structuredClone(t0)), null)
  const now: Trip = { ...t2, adoptedPlanId: 'p', events: [{ title: '祭り', sourceUrl: 'x', checkedAt: '' }] }
  assert.deepEqual([canUndo(u2, now), canUndo(u1, now)], [true, false]) // 新しいものから
  const back = undone(u2, now)
  assert.deepEqual([back.conditions.end, back.adoptedPlanId, back.events.length], ['2027-02-06T17:00', 'p', 1])
  assert.equal(canUndo(u1, back), true)
  assert.deepEqual(undone(u1, back).plans, t0.plans)
  // 手直しのあとに、ほかの変更（公式情報など）が入っていれば戻さない。関わらない案の変更なら戻せる
  const edited = (i: number): Trip => ({ ...t1, plans: t1.plans.map((x, j) => (j === i ? { ...x, issues: [{ dayIndex: 0, kind: 'other' as const, text: '変' }] } : x)) })
  assert.deepEqual([canUndo(u1, edited(0)), canUndo(u1, edited(1)), canUndo(u1, { ...t1, plans: [q] })], [false, true, false])
  assert.equal(canUndo(u1, { ...t1, conditions: { ...c, start: '2027-02-06T11:00' } }), false)
  assert.equal(undone(u1, edited(1)).plans[1].issues.length, 1)
})
test('1日の作り直し：雨の日用と伝え、もう行った所は順番も滞在もそのまま最初に残す。取得の回数は、ふつうの作り直しと同じ', async () => {
  const raw = (id: string, km: number) => ({ id, displayName: { text: `場所${id}` }, location: { latitude: at(km).lat, longitude: 140 } })
  for (const [id, km] of [['r1', 1], ['r2', 1.2], ['r3', 1.4]] as const) place(id, km)
  const go = async (how?: Parameters<typeof regenerateDay>[7]) => {
    const calls = fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: [{ id: 'in', stayMin: 60, kind: 'sight' }, { id: 'r2', stayMin: 15, kind: 'sight' }, { id: 'r3', stayMin: 60, kind: 'sight' }] }] }) : u.includes('places') ? { body: { places: b.includedType ? [] : [raw('in', 1.1)] } } : null)
    const p = plan([day('2027-02-06', [stop('r1', 40), stop('r2', 50), stop('r3')], { rainPlan: '美術館へ' })])
    const r = await regenerateDay(settings, tripOf(p), p, 0, [area], new CostMeter(), () => {}, how)
    const ask = String((calls.find(x => x.url.includes('anthropic'))!.body.messages as { content: string }[])[0].content)
    return { stops: r.days[0].stops.map(s => `${s.placeId}:${s.stayMin}`).join(), ask, paid: ['anthropic', 'places'].map(k => calls.filter(x => x.url.includes(k)).length) }
  }
  const plain = await go(), rain = await go({ rain: true, done: { ids: ['s-r1', 's-r2'], skip: ['s-r3'], now: '11:30' } })
  assert.equal(plain.stops, 'in:60,r2:15,r3:60')
  assert.equal(rain.stops, 'r1:40,r2:50,in:60')
  assert.match(rain.ask, /この日は雨[^\n]*美術館へ/)
  assert.match(rain.ask, /いま11:30。[^\n]*もう行った所：id=r1、id=r2/)
  assert.doesNotMatch(plain.ask, /この日は雨|もう行った所/)
  assert.deepEqual(rain.paid, plain.paid)
})
test('旅の当日：足した・作り直した所がもう過ぎた時刻に入ったら、最後に行った所をいま出たものとする。飛ばした所は作り直しに渡す', async () => {
  fakeFetch(); place('ta', 1); place('tb', 2); place('tn', 3); place('th', 4)
  const c = conditions(), lodging = stop('th', 0, { kind: 'lodging' }), rest = day('2027-02-07', [])
  const p = await scheduleAndValidate(settings, c, plan([day('2027-02-06', [stop('ta'), stop('tb')], { lodging }), rest]))
  const q = await scheduleAndValidate(settings, c, { ...p, days: [{ ...p.days[0], stops: [...p.days[0].stops, stop('tn')] }, p.days[1]] })
  const now = 15 * 60 // 予定は昼前に済み、宿にいる
  assert.deepEqual(doneStops(forecast(q, 0, now, null)), ['s-ta', 's-tb', 's-tn']) // 印が無ければ、足した所まで行ったことになってしまう
  const m = startFromNow({ plan: p, mark: null }, q, 0, now, null), f = forecast(q, 0, now, m)
  assert.deepEqual([m?.id, m?.at, f.next?.id, f.next!.arrive > now], ['s-tb', '15:00', 's-tn', true])
  // これからの時刻に入った・新しい所が無いときは、印を変えない
  assert.equal(startFromNow({ plan: p, mark: null }, q, 0, 9 * 60 + 30, null), null)
  assert.equal(startFromNow({ plan: q, mark: null }, p, 0, now, null), null)
  // 飛ばすと決めた所
  const s = skipped(p, 0, 's-tb', left(p, 0, 's-ta', 10 * 60 + 20, null))
  assert.deepEqual(remakeToday(p, 0, 10 * 60 + 30, s), { ids: ['s-ta'], skip: ['s-tb'], now: '10:30' })
  assert.equal(remakeToday(p, 0, 8 * 60, null)?.ids.length, undefined)
  // 足す所は、いまより後の営業時間で決める
  assert.equal(addStop(c, p, 0, place('tx', 0.5, hours(9, 12)), 'n').after, '駅')
  assert.equal(addStop(c, p, 0, place('tx', 4, hours(16, 18)), 'n', 1, 15 * 60 + 50).after, '場所tb')
})
