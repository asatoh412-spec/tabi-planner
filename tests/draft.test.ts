import assert from 'node:assert/strict'
import { test } from 'node:test'
import { USUAL, areaUsed, chosen, draftHasInput, fillUsual, gateBack, gateDrop, gateKey, gateMoved, gateNext, gateOf, gateReady, gateState, liveAngles, type GateWas } from '../src/lib/draft'
import { emptyConditions, type Conditions, type MapArea, type Preset, type Trip } from '../src/types'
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
test('いつもの条件：まだ触っていない欄だけに入れる。自分で入れた値・触って空に戻した欄・選んだ日付は変えない', () => {
  const st = { ...settings, home: '中野駅', defaultMode: 'train' as const, defaultPace: 'relaxed' as const, defaultPlane: true, defaultAdults: 2, leaveTime: '06:30' }
  const fresh: Conditions = { ...emptyConditions(), startBasis: 'gateway', endBasis: 'gateway', plane: false }
  const got = fillUsual(fresh, st, USUAL)
  assert.deepEqual([got.home, got.mode, got.pace, got.plane, got.adults, got.startBasis, got.endBasis, got.start], ['中野駅', 'train', 'relaxed', true, 2, 'home', 'home', null])
  // 自宅とペースは自分で決めた。移動は、触って「おまかせ」に戻した
  const mine = fillUsual({ ...fresh, home: '三鷹駅', pace: 'packed' }, st, ['startBasis', 'endBasis', 'plane', 'adults'])
  assert.deepEqual([mine.home, mine.pace, mine.mode, mine.adults], ['三鷹駅', 'packed', null, 2])
  // 日付だけ選んであれば、日付はそのままで、時刻を家の時刻にする。時刻を自分で決めた（基準も触った）なら、そのまま
  const dated = { ...fresh, start: '2027-02-05T10:00', end: '2027-02-07T17:00', homeTravelEst: 90 }
  const d = fillUsual(dated, st, USUAL)
  assert.deepEqual([d.start, d.end, d.homeTravelEst], ['2027-02-05T06:30', '2027-02-07T21:00', null])
  const t = fillUsual({ ...dated, start: '2027-02-05T12:20' }, st, USUAL.filter(k => !k.endsWith('Basis')))
  assert.deepEqual([t.start, t.end, t.startBasis, t.home], ['2027-02-05T12:20', '2027-02-07T17:00', 'gateway', '中野駅'])
  assert.equal(fillUsual(dated, st, []), dated) // 前の旅行から開いた条件
  assert.equal(fillUsual(got, st, USUAL), got) // もう同じ
  assert.equal(fillUsual(fresh, settings, USUAL).home, null) // 設定が空
})
test('玄関口：行き先が変わったら、自動で選んだものは使わず、自分で選んだものは確かめる', () => {
  const o = { label: '金沢駅', coord: { lat: 36.6, lng: 136.6 } }
  const auto = conditions({ origin: o, originAuto: true, originAutoFor: 'a|中野駅|0', areaIds: ['a'] }), own = conditions({ origin: o, originAuto: false, areaIds: ['a'] })
  assert.deepEqual([gateOf(auto), gateOf(own), gateOf(conditions({ origin: null, areaIds: ['a'] }))], ['a', 'a', undefined])
  const of = (c: Conditions, areaIds: string[]) => gateState({ ...c, areaIds }, gateOf(c))
  assert.deepEqual([of(auto, ['a']), of(auto, ['a', 'b']), of(auto, ['b']), of(auto, ['b', 'a'])], ['ok', 'ok', 'old', 'old'])
  assert.deepEqual([of(own, ['a', 'b']), of(own, ['b']), of(own, [])], ['ok', 'ask', 'ok'])
  assert.equal(gateState(conditions({ origin: null, areaIds: ['b'] }), 'a'), 'none')
  assert.equal(of(conditions({ origin: o, originAuto: true, areaIds: ['a'] }), ['a']), 'ok') // 印の無い、前の版の条件
  assert.equal(of({ ...auto, areaIds: ['b'] }, ['b']), 'old') // 前の版で、違う行き先のまま残った控え
})
test('設定を変えて戻ったとき：玄関口を自動で探し直さず、時刻の基準も家に変えない（取得が増える）', () => {
  const o = { label: '金沢駅', coord: { lat: 36.6, lng: 136.6 } }
  const a = conditions({ origin: o, originAuto: true, originAutoFor: 'a|中野駅|0', areaIds: ['a'], home: '中野駅', plane: false }), none = { ...a, origin: null, originAutoFor: undefined }
  assert.equal(gateKey(a), a.originAutoFor)
  assert.deepEqual([gateNext(a, 'a', {}), gateNext({ ...a, home: '札幌駅' }, 'a', {}), gateNext({ ...a, plane: true }, 'a', {})], ['keep', 'keep', 'keep'])
  assert.deepEqual([gateMoved(a), gateMoved({ ...a, home: '札幌駅' }), gateMoved({ ...a, plane: true }), gateMoved({ ...a, areaIds: ['b'] }), gateMoved({ ...a, originAuto: false, home: '札幌駅' })], ['', 'home', 'plane', '', ''])
  // 探すのは、ボタンを押したとき・この画面で自宅を変えたとき・行き先が変わったとき
  assert.deepEqual([gateNext({ ...a, home: '札幌駅' }, 'a', { asked: true }), gateNext({ ...a, home: '札幌駅' }, 'a', { mine: true }), gateNext({ ...a, areaIds: ['b'] }, 'a', {}), gateNext(none, undefined, {})], ['search', 'search', 'search', 'search'])
  assert.deepEqual([gateNext({ ...a, originAuto: false, areaIds: ['b'] }, 'a', {}), gateNext({ ...a, originAuto: false, areaIds: ['b'] }, 'a', { asked: true })], ['keep', 'search'])
  // 探しても無かった行き先は、画面を開き直しても、設定の自宅が変わっても、探し直さない
  assert.deepEqual([gateNext(none, undefined, { miss: 'a' }), gateNext({ ...none, home: '札幌駅' }, undefined, { miss: 'a' }), gateNext(none, undefined, { miss: 'b' })], ['missed', 'missed', 'search'])
  // 元の行き先に戻したら、消した玄関口を使う
  const was: GateWas = { origin: o, originAutoFor: 'a|中野駅|0', homeTravelEst: null, homeTravelSource: null, home: '中野駅', plane: false, car: false }
  assert.deepEqual([gateNext(none, undefined, { was, miss: 'b' }), gateNext({ ...none, home: '札幌駅' }, undefined, { was }), gateNext({ ...none, areaIds: ['b'] }, undefined, { was })], ['back', 'back', 'search'])
  // 戻ったときに自宅だけ入れて、時刻の基準は変えない（初めて開いたときは、今までどおり家にする）
  const st = { ...settings, home: '中野駅', homeTravelBasis: true, leaveTime: '06:30' }, f: Conditions = { ...emptyConditions(), start: '2027-02-05T10:00', end: '2027-02-07T17:00' }
  const late = fillUsual(f, st, USUAL, true)
  assert.deepEqual([late.home, late.startBasis ?? 'gateway', late.start], ['中野駅', 'gateway', '2027-02-05T10:00'])
  assert.equal(fillUsual(f, st, USUAL).startBasis, 'home')
})
test('消した玄関口を戻すとき：自宅・飛行機・車が替わっていたら、前の所要時間の目安を使わない。本人が入れた分数は残す', () => {
  const o = { label: '金沢駅', coord: { lat: 36.6, lng: 136.6 } }
  const c = conditions({ origin: o, originAuto: true, originAutoFor: 'a|中野駅|0', areaIds: ['a'], home: '中野駅', plane: false, mode: 'train', homeTravelEst: 77, homeTravelSource: 'x', homeTravelMin: null })
  const none = { ...c, origin: null, originAutoFor: undefined, homeTravelEst: null, homeTravelSource: null }, est = (x: Partial<Conditions>, was = gateDrop(c)) => { const r = gateBack({ ...none, ...x }, was); assert.equal(r.origin, o); return [r.homeTravelEst, r.homeTravelSource] }
  assert.deepEqual([est({}), est({ mode: null })], [[77, 'x'], [77, 'x']]) // 同じ条件なら、調べ直さない
  assert.deepEqual([est({ home: '札幌駅' }), est({ plane: true }), est({ mode: 'car' }), est({ home: null })], [[null, null], [null, null], [null, null], [null, null]])
  // 玄関口を残したまま自宅を変えて作った旅行（玄関口の印は、前の自宅のまま）
  const later = gateDrop({ ...c, home: '札幌駅', homeTravelEst: 190 })
  assert.deepEqual([est({}, later), est({ home: '札幌駅' }, later)], [[null, null], [null, null]])
  assert.equal(gateBack({ ...none, home: '札幌駅', homeTravelMin: 150 }, gateDrop(c)).homeTravelMin, 150)
})
test('玄関口が空でも、片道の分数を入れれば作れる。前の行き先の玄関口が残っている間は作れない', () => {
  const home = conditions({ origin: null, startBasis: 'home', endBasis: 'home', homeTravelMin: null }), min = { ...home, homeTravelMin: 150 }
  assert.deepEqual([gateReady(home, 'none'), gateReady(min, 'none'), gateReady({ ...home, startBasis: 'gateway', endBasis: 'gateway' }, 'none')], [false, true, true])
  assert.deepEqual([gateReady(min, 'old'), gateReady(min, 'ask'), gateReady(home, 'ok')], [false, false, true])
})
test('行き先を直すとき：保存してある旅行か「よく使う条件」が使っていれば、写しを作る', () => {
  const t = { conditions: conditions({ areaIds: ['a', 'b'] }) } as unknown as Trip, old = { conditions: { ...conditions(), areaIds: undefined, areaId: 'c' } } as unknown as Preset
  assert.deepEqual(['a', 'b', 'c', 'd'].map(id => areaUsed(id, [t], [old])), [true, true, true, false])
})
