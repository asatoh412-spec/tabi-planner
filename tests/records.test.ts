import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bestSpot, matchSpot, prefStats, rateColor, spotMarks, otherTrips, autoDates, tripHits, tripMarks, listName, nextTrip, recordItems, keptItems, type RecordItem, type Seen } from '../src/lib/records'
import spots from '../src/data/spots.json'
import type { PrefSpots, SpotRecord, TripLog, Wish } from '../src/types'
import { conditions, day, plan, stop } from './helpers'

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
test('名所の印：ほかの旅行の印と手で付けた印は変えず、手で直した日付は残す。自動の日付は合わせる', () => {
  const rec = (x: Partial<SpotRecord>): SpotRecord => ({ id: '2:城', pref: 2, visited: true, date: '2026-12-10', fromTrip: 'A', ...x })
  const hit = (date: string) => ({ id: '2:城', pref: 2, date })
  assert.deepEqual(spotMarks('A', [], [{ ...hit('2026-12-10'), memo: '雪' }]), [rec({ memo: '雪' })])
  assert.deepEqual(spotMarks('B', [rec({})], [hit('2026-12-20')]), []) // A の印のまま
  assert.deepEqual(spotMarks('A', [rec({ fromTrip: undefined })], [hit('2026-12-10')]), []) // 手で付けた印
  const again = (date: string, autoDates: string[]) => spotMarks('A', [rec({ date })], [{ ...hit('2026-12-12'), autoDates }])[0].date
  assert.equal(again('2026-12-11', ['2026-12-10']), '2026-12-11') // 手で直した日付
  assert.equal(again('2026-12-10', ['2026-12-10']), '2026-12-12') // 自動のままなら、行った日の変更に合わせる
  assert.deepEqual(spotMarks('A', [rec({})], []).map(r => [r.visited, r.fromTrip]), [[false, undefined]])
})
test('名所の印：外しても、ほかの旅行で行っていればその旅行の印にし、名前が取れず確かめられなければ残す', async () => {
  const r0 = rec('2:弘前城', { date: '2026-12-10', fromTrip: 'A' })
  const item = (placeId: string, day: number) => ({ placeId, kind: 'sight' as const, day, visited: true, pref: 2 })
  const logs = [log({ tripId: 'A', start: '2026-12-10', items: [item('p1', 0)] }), log({ tripId: 'B', start: '2026-12-20', items: [item('p2', 1)] })]
  const run = async (name: string | undefined, seen: Seen[] = [], pref?: number) => spotMarks('A', [r0], [], await otherTrips('A', [r0], [], logs, data, async () => name, seen, async () => pref)).map(r => [r.visited, r.date, r.fromTrip])
  assert.deepEqual(await run('弘前城（弘前公園）'), [[true, '2026-12-21', 'B']]) // 場所のIDが違っても、同じ名所なら
  assert.deepEqual(await run('ねぶた'), [[false, '2026-12-10', undefined]])
  assert.deepEqual(await run(undefined), [[true, '2026-12-10', 'A']])
  assert.deepEqual(await run('ねぶた', [{ pref: 2 }]), [[true, '2026-12-10', 'A']])
  assert.deepEqual(await run('ねぶた', [{ name: '弘前城' }]), [[true, '2026-12-10', 'A']]) // 名前は取れて、県が取れない
  assert.deepEqual(await run('ねぶた', [{ name: 'ねぶた' }, { name: 'ねぶた', pref: 2 }, { pref: 1 }]), [[false, '2026-12-10', undefined]]) // 別の所と分かっている
  logs[1].items[0] = { ...logs[1].items[0], pref: undefined } // ほかの旅行の記録に県が入っていない
  assert.deepEqual(await run('弘前城', [], 2), [[true, '2026-12-21', 'B']])
  assert.deepEqual(await run('弘前城', [], 20), [[false, '2026-12-10', undefined]]) // 別の県の、似た名前の所
  assert.deepEqual(await run('弘前城'), [[true, '2026-12-10', 'A']]) // 県を確かめられない
  assert.deepEqual(await run('ねぶた'), [[false, '2026-12-10', undefined]])
  assert.deepEqual(await run(undefined), [[true, '2026-12-10', 'A']])
  logs[1].items[0].pref = 1
  assert.deepEqual(await run(undefined), [[false, '2026-12-10', undefined]]) // 別の県と分かっている
  assert.deepEqual(await autoDates(logs[1], 'p2'), ['2026-12-21'])
})
test('記録の保存：同じ名所に当たる2か所の片方を外したら日付を合わせ、手で直した日付は残す。県や名前が取れなくても印を外さない', async () => {
  const names: Record<string, string> = { k1: '弘前城公園', k2: '弘前城', k3: 'ねぶた' }
  let days = ['2026-12-10', '2026-12-11', '2026-12-12']
  type S = { recs: SpotRecord[]; log?: TripLog }
  const save = async (s: S, went: boolean[], o: { pref?: number; name?: boolean } = { pref: 2 }): Promise<S> => {
    const getName = async (id: string) => (o.name === false ? undefined : names[id])
    const items = went.map((visited, day) => ({ placeId: `k${day + 1}`, kind: 'sight' as const, day, visited }))
    const { out, hits, seen } = await tripHits('A', items, x => days[x.day], s.recs, s.log, data, async x => ({ name: await getName(x.placeId), coord: { lat: 40, lng: 140 } }), async () => o.pref, getName)
    const marks = spotMarks('A', s.recs, hits, await otherTrips('A', s.recs, hits, [], data, getName, seen))
    return { recs: [...s.recs.filter(r => !marks.some(m => m.id === r.id)), ...marks], log: log({ tripId: 'A', start: days[0], items: out }) }
  }
  const castle = (s: S) => { const r = s.recs.find(r => r.id === '2:弘前城')!; return [r.visited, r.date] }
  const edit = (s: S, date: string): S => ({ ...s, recs: s.recs.map(r => ({ ...r, date })) })
  const both = await save({ recs: [] }, [true, true, true])
  assert.deepEqual(castle(await save(both, [true, true, true])), castle(both)) // 何も変えずに保存し直しても、日付は動かない
  assert.deepEqual(castle(await save(both, [true, false, true])), [true, days[0]])
  assert.deepEqual(castle(await save(both, [false, true, true])), [true, days[1]])
  assert.deepEqual(castle(await save(edit(both, '2026-12-01'), [true, false, true])), [true, '2026-12-01'])
  assert.deepEqual(castle(await save(edit(both, days[2]), [true, false, true])), [true, days[2]]) // 別の名所に行った日に、手で直した
  const hand = edit(both, '2026-12-01')
  assert.deepEqual(castle(await save(hand, [true, false, false], {})), [true, '2026-12-01']) // 県だけ取れない
  assert.deepEqual(castle(await save(hand, [true, false, false], { pref: 2, name: false })), [true, '2026-12-01']) // 名前だけ取れない
  assert.deepEqual(castle(await save(hand, [false, false, true], {})), [false, '2026-12-01']) // 行ったのは別の名所
  const second = await save(await save({ recs: [] }, [true, false, false]), [true, true, false]) // 印は1日目の日付のまま
  assert.deepEqual([castle(both), castle(second)], [[true, days[1]], [true, days[0]]])
  days = ['2026-12-09', '2026-12-10', '2026-12-11'] // 旅行を1日早めた
  assert.deepEqual([castle(await save(both, [true, true, false])), castle(await save(second, [true, true, false]))], [[true, days[1]], [true, days[0]]])
})
test('記録の保存：Google から取る回数は、2026-12-25 の改修の前（画面に出す所＋取れていない、チェックの付いた所）より増えない', async () => {
  const at = { lat: 40, lng: 140 }, names: Record<string, string> = { a: '弘前公園弘前城', b: '弘前城', c: 'ねぶた' }
  const it = (placeId: string, day: number, visited: boolean, pref?: number) => ({ placeId, kind: 'sight' as const, day, visited, pref })
  const far = [...Array(8)].map((_, i) => it(`f${i}`, 0, true))
  /** 記録の画面を開き、保存する。gone は Google の返事が無い場所、shown は前からこのページで見ている場所 */
  const save = async (went: boolean[], others: TripLog[], o: { gone?: string[]; shown?: string[]; mine?: ReturnType<typeof it>[]; date?: string } = {}) => {
    const count = async (how: 'before' | 'now') => {
      const seen = new Set(o.shown ?? []), calls: string[] = []
      const known = async (id: string) => (seen.has(id) ? { name: names[id] ?? 'どこか', location: at } : null)
      const fetch = async (id: string) => { if (!seen.has(id)) { calls.push(id); if (!o.gone?.includes(id)) seen.add(id) } return known(id) }
      const items = went.map((v, day) => it('abc'[day], day, v))
      for (const x of items) await fetch(x.placeId) // 画面に名前を出す
      if (how === 'before') { for (const x of items) if (x.visited) await fetch(x.placeId); return { calls } }
      const mine = log({ tripId: 'A', start: '2026-12-10', items: o.mine ?? items.map(x => ({ ...x, visited: true, pref: 2 })) })
      const r = await tripMarks('A', items, x => `2026-12-1${x.day}`, () => null, [rec('2:弘前城', { date: o.date ?? '2026-12-10', fromTrip: 'A' })], [mine, ...others], data, async () => 2, { fetch, known })
      return { calls, r }
    }
    const before = await count('before'), now = await count('now')
    assert.deepEqual(now.calls, before.calls)
    return [now.calls.length, ...now.r!.marks.map(m => [m.visited, m.date, m.fromTrip].join(' ')), ...now.r!.left.map(m => `残した ${m.id}`), ...now.r!.oldDates.map(m => `日付 ${m.date}`)]
  }
  const B = (...items: TripLog['items']) => log({ tripId: 'B', start: '2026-12-20', items })
  const stay = 'true 2026-12-10 A', off = 'false 2026-12-10 ', kept = '残した 2:弘前城'
  assert.deepEqual(await save([false, false, false], [B(...far)]), [3, stay, kept]) // 県の無い記録が8か所
  assert.deepEqual(await save([false, false, false], [B(...far.map(x => ({ ...x, pref: 2 })))]), [3, stay, kept]) // 県はあるが、名前が手元に無い
  assert.deepEqual(await save([false, false, false], [B(...far.map(x => ({ ...x, pref: 1 })))]), [3, off]) // 別の県
  assert.deepEqual(await save([false, false, false], []), [3, off])
  assert.deepEqual(await save([false, false, false], [B(...far, it('b', 1, true))]), [3, 'true 2026-12-21 B']) // 同じ場所。県が無くても分かる
  assert.deepEqual(await save([false, false, false], [B(...far)], { shown: far.map(x => x.placeId) }), [3, off]) // 見たことがあり、別の所と分かる
  assert.deepEqual(await save([true, true, false], [B(...far)]), [3, stay])
  assert.deepEqual(await save([false, true, false], [B(...far)]), [3, 'true 2026-12-11 A'])
  assert.deepEqual(await save([true, false, false], [B(...far)], { gone: ['a', 'b', 'c'] }), [4, stay, kept]) // 圏外など
  assert.deepEqual(await save([false, true, false], [], { mine: [it('old', 0, true, 2), it('b', 1, true, 2)] }), [3, stay, '日付 2026-12-10']) // 前の記録の場所が、もう予定に無い
  assert.deepEqual(await save([false, true, false], [], { mine: [it('old', 0, true, 2), it('b', 1, true, 2)], shown: ['old'] }), [3, stay]) // 別の所と分かれば、手で直した日付
})
test('記録の名所の ID：保存のときに残し、別の旅行の印を、Google から取らずに外す・残す。ID の無い古い記録は今までどおり', async () => {
  const at = { lat: 40, lng: 140 }, names: Record<string, string> = { a: '弘前城', b: 'ねぶた', c: '食堂' }
  const open = async (o: { went: boolean[]; other: TripLog; mine?: TripLog; date?: string; gone?: boolean; list?: PrefSpots[] }) => {
    const items = o.went.map((visited, day) => { const old = o.mine?.items.find(i => i.placeId === 'abc'[day] && i.day === day); return { placeId: 'abc'[day], kind: 'sight' as const, day, visited, pref: old?.pref, spot: old?.spot } })
    const calls: string[] = [], seen = new Set(o.gone ? [] : ['a', 'b', 'c'])
    const known = async (id: string) => (seen.has(id) ? { name: names[id], location: at } : null)
    const before = JSON.stringify(o.other)
    const r = await tripMarks('A', items, x => `2026-12-1${x.day}`, () => null, [rec('2:弘前城', { date: o.date ?? '2026-12-10', fromTrip: 'A' })], [...(o.mine ? [o.mine] : []), o.other], o.list ?? data, async () => 2, { fetch: async id => { if (!seen.has(id)) calls.push(id); return known(id) }, known })
    assert.equal(JSON.stringify(o.other), before) // 別の旅行の記録は書き換えない
    return { spots: r.out.map(i => i.spot), marks: r.marks.map(m => [m.visited, m.date, m.fromTrip].join(' ')), left: r.left.length, oldDates: r.oldDates.length, calls: calls.length }
  }
  const B = (spot: string | null | undefined, pref: number | undefined = 2) => log({ tripId: 'B', start: '2026-12-20', items: [{ placeId: 'z', kind: 'sight', day: 1, visited: true, pref, spot }] })
  const off = { spots: [undefined, undefined, undefined], left: 0, oldDates: 0, calls: 0 }, none = { ...off, marks: ['false 2026-12-10 '] }
  assert.deepEqual((await open({ went: [true, true, true], other: B(null) })).spots, ['2:弘前城', '2:ねぶた', null])
  assert.deepEqual(await open({ went: [false, false, false], other: B(null) }), none) // 別の旅行で行ったのは、名所ではない
  assert.deepEqual(await open({ went: [false, false, false], other: B('2:ねぶた') }), none)
  assert.deepEqual(await open({ went: [false, false, false], other: B('2:弘前城') }), { ...off, marks: ['true 2026-12-21 B'] })
  const kept = { ...off, marks: ['true 2026-12-10 A'], left: 1 }
  assert.deepEqual(await open({ went: [false, false, false], other: B(undefined) }), kept) // 古い記録
  assert.deepEqual(await open({ went: [false, false, false], other: B('2:弘前城（前の名前）') }), kept) // リストの名前が変わって、無くなった ID
  assert.deepEqual(await open({ went: [false, false, false], other: B('1:五稜郭', undefined) }), none)
  // この旅行の前の記録に ID があれば、名前が取れなくても（圏外など）名所が分かる
  const mine = log({ tripId: 'A', start: '2026-12-10', items: [{ placeId: 'a', kind: 'sight', day: 0, visited: true, pref: 2, spot: '2:弘前城' }, { placeId: 'c', kind: 'sight', day: 2, visited: true, pref: 2, spot: null }] })
  assert.deepEqual(await open({ went: [true, false, false], other: B(null), mine, gone: true }), { spots: ['2:弘前城', undefined, null], marks: ['true 2026-12-10 A'], left: 0, oldDates: 0, calls: 1 })
  assert.deepEqual(await open({ went: [false, false, true], other: B(null), mine, gone: true }), { spots: ['2:弘前城', undefined, null], marks: ['false 2026-12-10 '], left: 0, oldDates: 0, calls: 1 })
  // 予定に無くなった場所が前の記録にある：ID があれば、その日が自動の日付かどうかが分かる
  const old = (spot?: string | null) => log({ tripId: 'A', start: '2026-12-10', items: [{ placeId: 'old', kind: 'sight', day: 1, visited: true, pref: 2, spot }, { placeId: 'a', kind: 'sight', day: 0, visited: true, pref: 2 }] })
  const run = async (spot?: string | null) => { const r = await open({ went: [true, false, false], other: B(null), mine: old(spot), date: '2026-12-11' }); return [r.marks[0], r.oldDates] }
  assert.deepEqual([await run('2:弘前城'), await run(null), await run()], [['true 2026-12-10 A', 0], ['true 2026-12-11 A', 0], ['true 2026-12-11 A', 1]])
})
test('名所リストの名前：括弧の読みを外す。リストに無ければ出さない', () => {
  const d: PrefSpots[] = [{ code: 17, name: '石川県', sources: [], spots: ['妙立寺（忍者寺）', '兼六園'].map(n => ({ id: `17:${n}`, name: n, city: '', cat: '寺社', src: '' })) }]
  assert.deepEqual([listName('17:妙立寺（忍者寺）', d), listName('17:兼六園', d), listName('17:無い', d), listName(null, d), listName(undefined, d)], ['妙立寺', '兼六園', undefined, undefined, undefined])
})
test('次の旅の条件：行った希望を外し、行った名所だけを除外に入れる。行けなかった希望・元の条件はそのまま', () => {
  const w = (id: string, text: string, priority: Wish['priority'], placeId?: string): Wish => ({ id, text, priority, placeId })
  const c = conditions({ start: '2026-05-01T07:00', wishes: [w('1', '弘前城', 'must', 'p1'), w('2', '奥入瀬', 'want', 'p2'), w('3', 'そば', 'must', 'p3'), w('4', '温泉', 'auto'), w('5', 'ねぶた', 'exclude')] })
  const was = JSON.stringify(c)
  const it = (placeId: string, kind: 'sight' | 'meal' | 'lodging', visited: boolean, spot?: string | null) => ({ placeId, kind, day: 0, visited, spot })
  const l = log({ items: [it('p1', 'sight', true, '2:弘前城'), it('p2', 'sight', false), it('p3', 'meal', true, '2:奥入瀬渓流'), it('p4', 'sight', true, '2:ねぶた'), it('p5', 'lodging', true, '2:奥入瀬渓流'), it('p6', 'sight', true, null)] })
  const r = nextTrip(c, l, data, () => 'n')
  assert.deepEqual(r.conditions.wishes.map(x => [x.priority, x.text]), [['want', '奥入瀬'], ['auto', '温泉'], ['exclude', 'ねぶた'], ['exclude', '弘前城']])
  assert.deepEqual([r.gone.map(x => x.text), r.out, r.conditions.start, JSON.stringify(c) === was], [['弘前城', 'そば'], ['弘前城'], c.start, true])
})
test('次の旅の条件：温泉と、残る希望に含まれる名前は除外に入れない。外した希望の「○○を優先」は残さない', () => {
  const d: PrefSpots[] = [{ code: 17, name: '石川県', sources: [], spots: [['和倉温泉', '温泉'], ['金沢城', '城・史跡'], ['兼六園', '公園・庭園']].map(([n, cat]) => ({ id: `17:${n}`, name: n, city: '', cat, src: '' })) }]
  const w = (text: string, placeId: string): Wish => ({ id: text, text, priority: 'must', placeId })
  const l = log({ items: ['和倉温泉', '金沢城', '兼六園'].map((n, i) => ({ placeId: `p${i}`, kind: 'sight' as const, day: 0, visited: true, spot: `17:${n}` })) })
  const next = (wishes: Wish[]) => nextTrip(conditions({ wishes, angles: ['バランス', '兼六園を優先', '金沢城 夜の庭を優先'] }), l, d, () => 'n')
  const r = next([w('兼六園', 'p2'), w('金沢城 夜の庭', 'x'), w('妙立寺', 'y')])
  assert.deepEqual([r.out, r.conditions.angles], [['兼六園'], ['バランス', '金沢城 夜の庭を優先']])
  assert.deepEqual(next([w('兼六園', 'p2'), w('金沢城 夜の庭', 'x')]).conditions.angles, ['バランス']) // 必須が1つだけになると、選択肢に出ない
})
test('これから付ける印：同じ名前・長く重なる方を先に選び、食事と宿は同じ名前だけ。リスト自身の名前は全部その名所に当たる', () => {
  const l = (code: number) => (spots as PrefSpots[]).find(p => p.code === code)!.spots
  const of = (name: string, code: number, kind: Parameters<typeof bestSpot>[1] = 'sight') => bestSpot(name, kind, l(code))?.name
  assert.deepEqual([of('青井阿蘇神社', 43), of('阿蘇神社', 43), of('国宝 青井阿蘇神社', 43), of('氷川神社', 11), of('筑波山神社 拝殿', 8), of('高知城 天守', 39)], ['青井阿蘇神社', '阿蘇神社', '青井阿蘇神社', '氷川神社（大宮）', '筑波山神社', '高知城'])
  assert.deepEqual([of('兼六園茶店 見本', 17, 'meal'), of('兼六園茶店 見本', 17, 'cafe'), of('ホテル兼六園前', 17, 'lodging'), of('兼六園', 17, 'meal'), of('兼六園 桂坂口', 17), of('園', 17)], [undefined, undefined, undefined, '兼六園', '兼六園', undefined])
  // 温泉地の名前で始まる宿は、その温泉に泊まったことにする。「商店街」が付くだけのものも同じ所
  assert.deepEqual([of('和倉温泉 加賀屋', 17, 'lodging'), of('有馬温泉 見本旅館', 28, 'lodging'), of('城崎温泉 見本屋', 28, 'lodging'), of('和倉温泉 見本食堂', 17, 'meal'), of('錦市場商店街', 26, 'meal')], ['和倉温泉', '有馬温泉', '城崎温泉', undefined, '錦市場'])
  const bad = (spots as PrefSpots[]).flatMap(p => p.spots.filter(s => ![s.name, ...(s.name.match(/[（(]([^）)]+)[）)]/)?.slice(1) ?? [])].every(n => n.length < 2 || [bestSpot(n, 'sight', p.spots)?.id].includes(s.id))).map(s => s.name))
  assert.deepEqual(bad, [])
})
test('記録の保存し直し：前に付いた印は、合わせ方が変わっても付け替えない。新しく付ける所と、手で外した印は新しい合わせ方', async () => {
  const d: PrefSpots[] = [{ code: 43, name: '熊本県', sources: [], spots: ['阿蘇神社', '青井阿蘇神社'].map(n => ({ id: `43:${n}`, name: n, city: '', cat: '寺社', src: '' })) }]
  const mark = (x: Partial<SpotRecord> = {}): SpotRecord => ({ id: '43:阿蘇神社', pref: 43, visited: true, date: '2026-12-10', fromTrip: 'A', ...x })
  const save = async (spot: string | null | undefined, recs: SpotRecord[], wasVisited = true) => {
    const it = { placeId: 'p', kind: 'sight' as const, day: 0, visited: true, pref: 43, spot }
    const live = async () => ({ name: '青井阿蘇神社', location: { lat: 32, lng: 130 } })
    const r = await tripMarks('A', [it], () => '2026-12-10', () => null, recs, [log({ tripId: 'A', start: '2026-12-10', items: [{ ...it, visited: wasVisited }] })], d, async () => 43, { fetch: live, known: live })
    return [r.out[0].spot, ...r.marks.map(m => `${m.id} ${m.visited}`)]
  }
  assert.deepEqual(await save('43:阿蘇神社', [mark()]), ['43:阿蘇神社', '43:阿蘇神社 true'])
  assert.deepEqual(await save(undefined, [mark()]), ['43:阿蘇神社', '43:阿蘇神社 true']) // 名所の ID の無い古い記録
  assert.deepEqual((await save('43:阿蘇神社', [mark({ fromTrip: 'B' })]))[0], '43:阿蘇神社') // ほかの旅行の印になっている（つながりを消すと、その旅行の印が外れたときに一緒に消える）
  assert.deepEqual(await save(undefined, [], false), ['43:青井阿蘇神社', '43:青井阿蘇神社 true'])
  assert.deepEqual(await save('43:阿蘇神社', [mark({ visited: false })]), ['43:青井阿蘇神社', '43:阿蘇神社 false', '43:青井阿蘇神社 true']) // 県の画面で、手で外してあった
})
test('記録を直す：別の案を採用しても、前に付けた所・メモ・印を残す。外すのは、チェックを外したときだけ', async () => {
  const it = (placeId: string, d: number, x: Partial<TripLog['items'][0]> = {}) => ({ placeId, kind: 'sight' as const, day: d, visited: true, pref: 2, ...x })
  const old = log({ tripId: 'A', start: '2026-12-10', end: '2026-12-11', items: [it('castle', 0, { spot: '2:弘前城', memo: '雪' }), it('stay', 0, { spot: null }), it('skip', 0, { visited: false }), it('note', 0, { visited: false, memo: '次こそ' }), it('nebuta', 1, { spot: '2:ねぶた' })] })
  const now = plan([day('2026-12-10', [stop('stay')]), day('2026-12-11', [stop('new'), stop('castle')])])
  const items = recordItems(now, old)
  assert.deepEqual(items.map(x => [x.placeId, x.day, x.visited, x.memo, x.former]), [['stay', 0, true, undefined, undefined], ['new', 1, false, undefined, undefined], ['castle', 0, true, '雪', undefined], ['note', 0, false, '次こそ', 'memo'], ['nebuta', 1, true, undefined, 'went']])
  const mark = (id: string, x: Partial<SpotRecord> = {}): SpotRecord => ({ id, pref: 2, visited: true, date: '2026-12-10', fromTrip: 'A', ...x })
  const recs = [mark('2:弘前城'), mark('2:ねぶた', { date: '2026-12-11' })], fetched: string[] = []
  const B = log({ tripId: 'B', start: '2026-12-20', items: [it('b', 1, { spot: '2:ねぶた' })] })
  const save = async (xs: RecordItem[], logs = [old]) => {
    const r = await tripMarks('A', keptItems(xs), x => `2026-12-1${x.day}`, () => null, recs, logs, data, async () => 2, { fetch: async id => { fetched.push(id); return { name: '名も無い所', location: { lat: 0, lng: 0 } } }, known: async () => null })
    return { out: r.out.map(x => [x.placeId, x.visited, x.memo]), marks: r.marks.map(m => [m.id, m.visited, m.date, m.fromTrip]), left: r.left.length, raw: r.out }
  }
  const same = await save(items)
  assert.deepEqual(same.out, [['stay', true, undefined], ['new', false, undefined], ['castle', true, '雪'], ['note', false, '次こそ'], ['nebuta', true, undefined]])
  assert.deepEqual(same.marks, [['2:弘前城', true, '2026-12-10', 'A'], ['2:ねぶた', true, '2026-12-11', 'A']])
  assert.deepEqual(fetched, ['stay', 'castle']) // 今の案に無い所は、Google に取りに行かない
  assert.deepEqual(Object.keys(same.raw[2]).sort(), ['day', 'kind', 'memo', 'pref', 'spot', 'placeId', 'visited'].sort()) // 保存の形は同じ
  // もう一度開いて保存しても、減りも増えもしない
  assert.deepEqual(recordItems(now, { ...old, items: same.raw }).map(x => x.placeId), items.map(x => x.placeId))
  // ねぶたのチェックを外す：記録から外れ、印は、ほかの旅行で行っていればその旅行の印になる
  const off = items.map(x => (x.placeId === 'nebuta' ? { ...x, visited: false } : x))
  const gone = await save(off), moved = await save(off, [old, B])
  assert.equal(gone.out.some(x => x[0] === 'nebuta'), false)
  assert.deepEqual([gone.marks[1], moved.marks[1]], [['2:ねぶた', false, '2026-12-11', undefined], ['2:ねぶた', true, '2026-12-21', 'B']])
})
test('記録を付ける画面の所：同じ日に同じ所が2回あれば、それぞれの記録を重ねる。記録が無ければ、今の案だけ', () => {
  const p = plan([day('2026-12-10', [stop('a'), stop('b'), stop('a')], { lodging: stop('h', 0, { kind: 'lodging' }) })])
  assert.deepEqual(recordItems(p, undefined).map(x => [x.placeId, x.visited, x.former]), [['a', false, undefined], ['b', false, undefined], ['a', false, undefined], ['h', false, undefined]])
  const l = log({ items: ['朝', '昼'].map(memo => ({ placeId: 'a', kind: 'sight' as const, day: 0, visited: true, memo })) })
  assert.deepEqual(recordItems(p, l).map(x => x.memo), ['朝', undefined, '昼', undefined])
})
test('記録のあとで別の日に移った所：1行にまとめて、記録の日・メモ・名所の印を引き継ぐ。2回行く案は2回のまま', async () => {
  const it = (placeId: string, d: number, x: Partial<TripLog['items'][0]> = {}) => ({ placeId, kind: 'sight' as const, day: d, visited: true, pref: 2, ...x })
  const days = (...ds: ReturnType<typeof stop>[][]) => plan(ds.map((s, i) => day(`2026-12-1${i}`, s)))
  const of = (p: ReturnType<typeof plan>, items: TripLog['items']) => recordItems(p, log({ items })).map(x => [x.placeId, x.at ?? x.day, x.day, x.visited, x.memo, x.former])
  const all = (xs: RecordItem[]) => keptItems(xs.map(x => (x.former ? x : { ...x, visited: true })))
  // 2日目 → 1日目に移った。「全部行った」で保存し直しても、増えない
  const castle = it('castle', 1, { spot: '2:弘前城', memo: '雪' }), moved = days([stop('castle'), stop('b')], [stop('c')]), L = log({ tripId: 'A', start: '2026-12-10', items: [castle, it('b', 0), it('c', 1)] })
  assert.deepEqual(of(moved, L.items), [['castle', 0, 1, true, '雪', undefined], ['b', 0, 0, true, undefined, undefined], ['c', 1, 1, true, undefined, undefined]])
  const place = async () => ({ name: '弘前城', location: { lat: 0, lng: 0 } }), mark: SpotRecord = { id: '2:弘前城', pref: 2, visited: true, date: '2026-12-11', fromTrip: 'A', memo: '雪' }
  const r = await tripMarks('A', all(recordItems(moved, L)).filter(x => x.placeId === 'castle'), x => `2026-12-1${x.day}`, () => null, [mark], [L], data, async () => 2, { fetch: place, known: place })
  assert.deepEqual([r.out.map(x => [x.placeId, x.day, x.memo]), r.marks], [[['castle', 1, '雪']], [mark]])
  assert.deepEqual(Object.keys(r.out[0]).sort(), ['day', 'kind', 'memo', 'placeId', 'pref', 'spot', 'visited']) // 保存の形は同じ
  // 2回行く案・2回行った記録は、2回のまま
  assert.deepEqual(of(days([stop('a')], [], [stop('a')]), [it('a', 0, { memo: '朝' }), it('a', 1, { memo: '夜' })]), [['a', 0, 0, true, '朝', undefined], ['a', 2, 1, true, '夜', undefined]])
  assert.deepEqual(of(days([stop('a')], [stop('a')]), [it('a', 1)]), [['a', 0, 0, false, undefined, undefined], ['a', 1, 1, true, undefined, undefined]])
  assert.deepEqual(of(days([stop('a')]), [it('a', 0), it('a', 1)]).map(x => x[5]), [undefined, 'went'])
  // 行っていない日のメモも、同じ行に。前に「行っていない」と残した空の記録より、行った記録を先に
  assert.deepEqual(of(days([], [stop('a')]), [it('a', 0, { memo: '雪' }), it('a', 1, { visited: false, memo: '次こそ' })]), [['a', 1, 0, true, '雪／次こそ', undefined]])
  // 宿に泊まった記録を、同じ場所に寄るだけの行に付けない
  assert.deepEqual(of(days([stop('h')]), [it('h', 1, { kind: 'lodging' })]).map(x => [x[3], x[5]]), [[false, undefined], [true, 'went']])
})
test('記録のまとめで、別の記録に置き換えない：泊まった宿と、同じ場所での食事・番号の違う同じ名所の中の場所', () => {
  const h = (kind: 'lodging' | 'meal', visited: boolean, memo?: string) => ({ placeId: 'h', kind, day: 0, visited, memo })
  const p = plan([day('2026-12-10', [stop('h', 0, { kind: 'meal' })], { lodging: stop('h', 0, { kind: 'lodging' }) })])
  const of = (items: TripLog['items']) => recordItems(p, log({ items })).map(x => [x.kind, x.visited, x.memo, x.former])
  assert.deepEqual(of([h('lodging', true, '良い宿')]), [['meal', false, undefined, undefined], ['lodging', true, '良い宿', undefined]])
  assert.deepEqual(of([h('meal', false), h('lodging', true, '良い宿')]), [['meal', false, undefined, undefined], ['lodging', true, '良い宿', undefined]])
  assert.deepEqual(of([h('meal', false, '次こそ'), h('lodging', true)]), [['meal', false, '次こそ', undefined], ['lodging', true, undefined, undefined]])
  // 二月堂の記録は、今の案が大仏殿だけでも、二月堂のまま残る
  const a = recordItems(plan([day('2026-12-10', [stop('大仏殿')])]), log({ items: [{ placeId: '二月堂', kind: 'sight', day: 0, visited: true, memo: '夕日', spot: '29:東大寺' }] }))
  assert.deepEqual(a.map(x => [x.placeId, x.visited, x.memo, x.former]), [['大仏殿', false, undefined, undefined], ['二月堂', true, '夕日', 'went']])
})
