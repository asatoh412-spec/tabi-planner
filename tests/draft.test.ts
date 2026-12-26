import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chosen, draftHasInput, liveAngles } from '../src/lib/draft'
import type { Conditions, MapArea, Trip } from '../src/types'
import { conditions, settings } from './helpers'

test('入力中の控えに中身があるか：開いただけ・いつもの条件だけ・保存してある旅行のままなら、無しとみなす', () => {
  const st = { ...settings, home: '中野駅', defaultMode: 'train' as const, defaultPace: 'standard' as const, defaultAdults: 2 }
  const area = (id: string): MapArea => ({ id, name: id, center: { lat: 40, lng: 140 }, radiusKm: 5, minZoom: 0, maxZoom: 0, createdAt: '', tilesSavedAt: null })
  const fresh: Partial<Conditions> = { home: '中野駅', mode: 'train', pace: 'standard', adults: 2, plane: false, startBasis: 'home', endBasis: 'home', areaIds: ['a'], originAuto: true }
  const has = (c: Partial<Conditions>, x: object = {}, areas = [area('a')], trips: Trip[] = [], next?: { name: string; conditions: Conditions }) => draftHasInput({ name: '', withEvents: true, conditions: conditions({ ...fresh, ...c }), ...x }, st, areas, trips, next)
  assert.equal(has({}), false)
  assert.equal(has({ mode: null, pace: null, home: null, adults: null }), false) // いつもの条件を決める前に開いた
  assert.equal(has({}, {}, [area('a'), area('b')]), true) // 行き先を選んだ
  for (const c of [{ start: '2027-02-06T07:00' }, { wishes: [{ id: '1', priority: 'must', text: '城' }] }, { food: 'そば' }, { originAuto: false }, { pace: 'packed' }, { angles: ['食事重視'] }, { homeTravelMin: 90 }] as Partial<Conditions>[]) assert.equal(has(c), true, JSON.stringify(c))
  assert.deepEqual([has({}, { name: '冬' }), has({}, { withEvents: false }), has({}, { wish: { text: 'ねぶた', priority: 'must' } }), has({}, { wish: { text: ' ', priority: 'must' } })], [true, true, true, false])
  // 「全体を作り直す」で開いた条件。目安の時間や玄関口の座標が変わっていても、同じ条件とみなす
  const c = conditions({ start: '2027-02-06T07:00', wishes: [{ id: '1', priority: 'must', text: '城' }] })
  const trip = { id: 't', name: '旅', conditions: { ...c, wishes: [{ ...c.wishes[0], placeId: 'p' }], homeTravelEst: 80 } } as unknown as Trip
  const d = { name: '旅', withEvents: true, conditions: c }
  assert.equal(draftHasInput(d, st, [], [trip]), false)
  assert.equal(draftHasInput({ ...d, conditions: { ...c, food: 'そば' } }, st, [], [trip]), true)
  assert.equal(draftHasInput(d, st, [], [], { name: '旅', conditions: c }), false) // 同じ条件に置き換わるだけ
  assert.equal(draftHasInput(d, st, [], []), true)
  // 開いたあとで、元の旅行の時刻が変わったり、旅行が消えたりしても、変えていなければ中身なし
  const from = chosen(trip.name, trip.conditions)
  assert.equal(draftHasInput({ ...d, from }, st, [], []), false)
  assert.equal(draftHasInput({ ...d, from, conditions: { ...c, food: 'そば' } }, st, [], []), true)
})
test('作り分け：希望から消えた「○○を優先」と、必須が1つだけになったときの「○○を優先」は選ばない。ほかはそのまま', () => {
  const w = (text: string, priority: 'must' | 'want' = 'must') => ({ id: text, text, priority })
  const angles = ['バランス', '城を優先', '庭を優先']
  assert.deepEqual(liveAngles({ angles, wishes: [w('城'), w('庭')] }), angles)
  assert.deepEqual(liveAngles({ angles, wishes: [w('城'), w('寺')] }), ['バランス', '城を優先'])
  assert.deepEqual(liveAngles({ angles, wishes: [w('城'), w('庭', 'want')] }), ['バランス'])
  assert.deepEqual(liveAngles({ angles: ['城を優先'], wishes: [] }), [])
})
