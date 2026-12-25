import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nameless, planText, type ShareOptions } from '../src/lib/share'
import { conditions, day, place, plan, stop } from './helpers'

place('s1', 1, { name: '弘前城', mapsUri: 'https://maps.google.com/?cid=1' }); place('s2', 2, { name: '津軽そば' }); place('s3', 3, { name: '朝市' }); place('sh', 2, { name: '城下の宿' })
const o = (x: Partial<ShareOptions> = {}): ShareOptions => ({ links: false, home: false, note: '', now: '2026-12-26 08:05', ...x })
const train = { mode: 'train' as const, minutes: 40, estimated: true }
const p = plan([
  day('2027-01-10', [stop('s1', 60, { arrive: '10:30', depart: '11:30', approx: true }), stop('s2', 60, { arrive: '12:10', depart: '13:10', kind: 'meal', transitIn: { depart: '11:42', arrive: '12:05' } })], {
    startTime: '10:10', startApprox: true, startPoint: { lat: 40, lng: 140, label: '弘前駅' }, legs: [{ mode: 'walk', minutes: 10 }, train], lodging: stop('sh', 0, { kind: 'lodging', arrive: '17:20' }), lodgingLeg: { mode: 'walk', minutes: 9 } }),
  day('2027-01-11', [stop('s3', 45, { arrive: '09:15', depart: '10:00', kind: 'shop' })], { startPoint: { lat: 40, lng: 140, label: '城下の宿' }, legs: [{ mode: 'walk', minutes: 5 }], returnLeg: train, slackMinutes: 30, endTime: '12:00', endApprox: true }),
])
const c = conditions({ origin: { label: '弘前駅', coord: { lat: 40, lng: 140 } }, home: '中野駅', start: '2027-01-10T07:00', end: '2027-01-11T17:00', startBasis: 'home', endBasis: 'home', homeTravelEst: 190 })

test('同行者に送る文：全日程。調べた便・宿・玄関口の時刻が入り、家の時刻と自宅の駅は入らない', () => {
  assert.equal(planText('弘前', c, p, o({ note: ' 改札で待ち合わせ ' })), `弘前
2027/1/10（日）〜1/11（月）・1泊2日
12/26（土）08:05 時点の予定

改札で待ち合わせ

■ 1日目 1/10（日）
10:15頃 弘前駅 着
10:30頃–11:30頃 弘前城
（11:42発→12:05着の便）
12:10–13:10 津軽そば（食事）
17:20 宿：城下の宿

■ 2日目 1/11（月）
09:00 城下の宿 発
09:15–10:00 朝市（買い物）
11:30 弘前駅 着、12:00頃 発

「頃」の付いた時刻は目安です。
場所の情報：Google Maps`)
})
test('同行者に送る文：家の時刻を入れても、自宅の駅は入らない。1日だけ・地図のリンク', () => {
  const t = planText('弘前', c, p, o({ home: true }))
  assert.ok(t.includes('\n07:00 家を出る\n10:15頃') && t.endsWith('12:00頃 発\n15:10頃 家に着く\n\n「頃」の付いた時刻は目安です。\n場所の情報：Google Maps'), t)
  assert.ok(!t.includes('中野'))
  const one = planText('弘前', c, p, o({ day: 1, links: true, home: true }))
  assert.ok(!one.includes('1日目') && !one.includes('家を出る') && one.includes('朝市（買い物）\nhttps://www.google.com/maps/place/?q=place_id:s3'))
  assert.ok(planText('弘前', c, p, o({ day: 0, links: true })).includes('弘前城\nhttps://maps.google.com/?cid=1'))
})
test('同行者に送る文：名前を取れない場所は、分かるように出して数える。宿が決まっていない日', () => {
  const q = plan([day('2027-01-10', [stop('zz', 60, { arrive: '10:00', depart: '11:00', kind: 'meal' })]), day('2027-01-11', [])])
  assert.equal(nameless(q).length, 1); assert.equal(nameless(q, 1).length, 0)
  const t = planText('旅', conditions(), q, o())
  assert.ok(t.includes('食事（名前は確認中）\n') && t.includes('宿：未定') && !t.includes('頃」'))
})
test('同行者に送る文：日帰りは、日付を1つだけ書く', () => {
  assert.equal(planText('旅', conditions(), plan([day('2026-12-30', [])]), o()).split('\n')[1], '12/30（水）・日帰り')
})
test('同行者に送る文：玄関口が自宅の駅なら、名前を書かない。2日目の出発は、前の日の宿の名前にする', () => {
  const near = { ...c, home: '弘前駅' }, q = plan([p.days[0], { ...p.days[1], startPoint: { ...p.days[1].startPoint, label: '（名称を取得中）' } }]), t = planText('弘前', near, q, o())
  assert.ok(!t.includes('弘前駅') && t.includes('10:15頃 出発地 着') && t.includes('11:30 出発地 着、12:00頃 発') && t.includes('09:00 城下の宿 発'), t)
  const r = plan([day('2027-01-10', [], { lodging: stop('nn', 0, { kind: 'lodging', arrive: '17:00' }) }), q.days[1]])
  const u = planText('弘前', c, r, o())
  assert.ok(u.includes('17:00 宿：（名前は確認中）') && u.includes('09:00 前の日の宿 発'), u)
})
