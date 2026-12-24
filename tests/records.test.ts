import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchSpot, prefStats, rateColor, spotMarks } from '../src/lib/records'
import spots from '../src/data/spots.json'
import type { PrefSpots, SpotRecord, TripLog } from '../src/types'

const data: PrefSpots[] = [{ code: 2, name: '青森県', sources: [], spots: ['弘前城', '奥入瀬渓流', 'ねぶた'].map(n => ({ id: `2:${n}`, name: n, city: '', cat: '自然', src: '' })) }]
const rec = (id: string, x: Partial<SpotRecord> = {}): SpotRecord => ({ id, pref: 2, visited: true, ...x })
const log = (x: Partial<TripLog>): TripLog => ({ tripId: 't', tripName: '', start: '', end: '', items: [], savedAt: '', ...x })

test('制覇率：外した名所は数えず、自分で足した名所は数える', () => {
  const s = prefStats(data, [rec('2:弘前城'), rec('2:ねぶた', { visited: false, hidden: true }), rec('c:1', { custom: { name: '滝' }, visited: false })], [], []).get(2)!
  assert.deepEqual([s.visited, s.total, s.level], [1, 3, 3])
})
test('県の段階：手で選んだ値と記録から決まる値の高い方', () => {
  assert.equal(prefStats(data, [], [{ code: 2, level: 1 }], [log({ items: [{ placeId: 'h', kind: 'lodging', day: 0, visited: true, pref: 2 }] })]).get(2)!.level, 4)
  assert.equal(prefStats(data, [], [{ code: 2, level: 4 }], [log({ extraPrefs: [{ code: 2, level: 1 }] })]).get(2)!.level, 4)
  assert.equal(prefStats(data, [], [], []).get(2)!.level, 0)
})
test('名前の突き合わせ：括弧・空白・全角の違いを無視し、短すぎる名前は合わせない', () => {
  const l = [{ id: '1', name: '弘前城（弘前公園）' }, { id: '2', name: '岩木山' }]
  assert.equal(matchSpot('弘前公園', l)?.id, '1')
  assert.equal(matchSpot('岩木山 神社', l)?.id, '2')
  assert.equal(matchSpot('城', l), undefined)
})
test('色分けの境目', () => { assert.equal(new Set([0, 0.05, 0.1, 0.3, 0.6, 1].map(rateColor)).size, 6) })
test('同梱の名所リスト：47県・IDの重なりなし・出典あり', () => {
  const all = (spots as PrefSpots[]).flatMap(p => p.spots)
  assert.equal((spots as PrefSpots[]).length, 47)
  assert.equal(new Set(all.map(s => s.id)).size, all.length)
  assert.ok(all.every(s => /^https?:\/\//.test(s.src)))
})
test('名所の印：ほかの旅行の印と手で付けた印は変えず、手で直した日付は残す。外しても、ほかの旅行で行っていれば残す', () => {
  const rec = (x: Partial<SpotRecord>): SpotRecord => ({ id: '2:城', pref: 2, visited: true, date: '2026-12-10', fromTrip: 'A', ...x })
  const hit = (date: string) => ({ id: '2:城', pref: 2, date })
  assert.deepEqual(spotMarks('A', [], [{ ...hit('2026-12-10'), memo: '雪' }]), [rec({ memo: '雪' })])
  assert.deepEqual(spotMarks('B', [rec({})], [hit('2026-12-20')]), []) // A の印のまま
  assert.deepEqual(spotMarks('A', [rec({ fromTrip: undefined })], [hit('2026-12-10')]), []) // 手で付けた印
  assert.equal(spotMarks('A', [rec({ date: '2026-12-11' })], [hit('2026-12-10')])[0].date, '2026-12-11')
  assert.deepEqual(spotMarks('A', [rec({})], []).map(r => [r.visited, r.fromTrip]), [[false, undefined]])
  assert.deepEqual(spotMarks('A', [rec({})], [], [{ ...hit('2026-12-20'), tripId: 'B' }]).map(r => [r.visited, r.date, r.fromTrip]), [[true, '2026-12-20', 'B']])
})
