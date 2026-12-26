import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeJSON, extractJSON, placesTextSearch } from '../src/api/clients'
import { CostMeter, buildDaySkeletons, combinePlans, fetchHotels, fetchOfficialInfo, gatherCandidates, generatePlan, lodgingCandidates, regenerateDay, timeProblem } from '../src/lib/generate'
import { autoGateway } from '../src/lib/geo'
import type { HotelCandidate, MapArea, Trip } from '../src/types'
import { at, conditions, day, fakeFetch, place, plan, settings, stop, textReply, toolReply } from './helpers'

const area: MapArea = { id: 'ar', name: '町', center: at(0), radiusKm: 5, minZoom: 0, maxZoom: 0, createdAt: '', tilesSavedAt: null }
const raw = (id: string, km: number, extra = {}) => ({ id, displayName: { text: `場所${id}` }, location: { latitude: at(km).lat, longitude: 140 }, ...extra })
const none = () => {}
const tripOf = (p: ReturnType<typeof plan>, c = conditions()): Trip => ({ id: 't', name: '', conditions: c, plans: [p], adoptedPlanId: null, events: [], createdAt: '' })

test('日ごとの枠：家の時刻から所要時間を足し引きし、時刻が無ければペースの既定', () => {
  const c = conditions({ start: '2027-02-06T07:00', end: '2027-02-07T21:00', startBasis: 'home', endBasis: 'home', home: '家' })
  const d = buildDaySkeletons(c, [area], { minutes: 200, estimated: true })
  assert.deepEqual(d.map(x => `${x.date} ${x.startTime}-${x.endTime}`), ['2027-02-06 10:20-19:30', '2027-02-07 09:00-17:40'])
  assert.deepEqual([d[0].startApprox, d[1].endApprox], [true, true])
})
test('JSONの取り出し：前後の文章・コードブロック', () => {
  assert.deepEqual(extractJSON('結果です。\n```json\n{"a":1}\n```\n以上'), { a: 1 })
  assert.deepEqual(extractJSON('答え {"a":[1,2]} です'), { a: [1, 2] })
  assert.throws(() => extractJSON('ありません'))
})
const tool = { name: 'submit', description: '', input_schema: { type: 'object', required: ['days'], properties: { days: { type: 'array' } } } }
test('Claude の道具の引数が欠けている（途中で切れた）ときは、分かる言葉で失敗にする', async () => {
  fakeFetch(() => toolReply('submit', {}, 'max_tokens'))
  await assert.rejects(claudeJSON(settings, 's', 'u', { tool }), /途中で切れ/)
})
test('Claude の応答がJSONでない（502のHTML・切れた本文）ときと、つながらないときの文言', async () => {
  fakeFetch(() => ({ status: 502, body: '<html>Bad gateway' }))
  await assert.rejects(claudeJSON(settings, 's', 'u'), /^Error: Claude HTTP 502/)
  fakeFetch(() => ({ body: '{"content":[{"ty' }))
  await assert.rejects(claudeJSON(settings, 's', 'u'), /Claude.*応答を読み取れませんでした/)
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(claudeJSON(settings, 's', 'u'), /Claude.*つながりません/)
})
test('文章でしか答えなかったときは、JSONだけで出し直させて使用量も足す', async () => {
  let n = 0
  fakeFetch(() => textReply(n++ ? '{"days":[]}' : 'できました'))
  const r = await claudeJSON<{ days: unknown[] }>(settings, 's', 'u', { tool })
  assert.deepEqual([r.data.days, r.usage.input], [[], 2])
})
test('候補：範囲と玄関口の周辺から大きく外れた場所を捨てる', async () => {
  fakeFetch((_u, b) => ({ body: { places: /お土産/.test(String(b.textQuery)) ? [raw('near', 0.5), raw('out', 90)] : [raw('in', 3), raw('out2', 40)] } }))
  const r = await gatherCandidates(settings, conditions(), [area], new CostMeter(), none)
  assert.deepEqual(r.all.map(x => x.id).sort(), ['in', 'near'])
})
test('候補：除外は名前にその言葉を含む所を外すが、必須に書いた場所は残す', async () => {
  fakeFetch((_u, b) => ({ body: { places: b.textQuery === '温泉会館' ? [raw('must', 1, { displayName: { text: '町の温泉会館' } })] : [raw('spa', 1, { displayName: { text: '町の温泉 総湯' } }), raw('in', 2)] } }))
  const r = await gatherCandidates(settings, conditions({ wishes: [{ id: 'w', priority: 'must', text: '温泉会館' }, { id: 'x', priority: 'exclude', text: '町の温泉' }] }), [area], new CostMeter(), none)
  assert.deepEqual(r.all.map(x => x.id).sort(), ['in', 'must'])
})
test('宿の候補は8km以内', async () => {
  fakeFetch(() => ({ body: { places: [raw('h9', 9), raw('h7', 7)] } }))
  assert.deepEqual((await lodgingCandidates(settings, conditions(), at(0), undefined, new CostMeter())).map(x => x.id), ['h7'])
})
const pool = () => ({ all: [place('a', 1), place('b', 2)], wishPlace: {} })
const c1 = () => conditions({ start: '2027-02-06T09:00', end: '2027-02-06T17:00' })
test('組み直しの途中で通信に失敗しても、できている案を返す', async () => {
  let n = 0
  fakeFetch(u => !u.includes('anthropic') ? null : n++ ? { status: 529, body: { error: { message: 'Overloaded' } } } : toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: [{ id: 'a', stayMin: 60, kind: 'sight' }] }] }))
  const p = await generatePlan(settings, c1(), [area], pool(), 'バランス', new CostMeter(), none)
  assert.deepEqual(p.days[0].stops.map(s => s.placeId), ['a'])
  assert.equal(n, 2)
})
test('現地で使える時間が無い条件は、Claude を呼ぶ前に止める', async () => {
  const calls = fakeFetch()
  await assert.rejects(generatePlan(settings, conditions({ start: '2027-02-06T07:00', end: '2027-02-06T21:00', startBasis: 'home', endBasis: 'home', homeTravelMin: 430 }), [area], pool(), 'バランス', new CostMeter(), none), /使える時間/)
  assert.equal(calls.length, 0)
})
test('1日だけ作り直す：固定した場所を残し、他の日の場所と古い帰りの便は入れない', async () => {
  place('pin', 1); place('other', 2); place('new', 1.2); place('h', 1)
  fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-07', stops: [{ id: 'new', stayMin: 60, kind: 'sight' }, { id: 'other', stayMin: 60, kind: 'sight' }] }] })
    : u.includes('places') ? { body: { places: b.includedType ? [raw('h', 1)] : [raw('new', 1.2), raw('other', 2)] } } : null)
  const p = plan([day('2027-02-06', [stop('other')]), day('2027-02-07', [stop('pin', 60, { pinned: true }), stop('old')], { returnTransit: { depart: '15:00', arrive: '15:30' } })])
  const r = await regenerateDay(settings, tripOf(p), p, 1, [area], new CostMeter(), none)
  assert.deepEqual(r.days[1].stops.map(s => s.placeId).sort(), ['new', 'pin'])
  assert.equal(r.days[1].returnTransit, undefined)
  assert.deepEqual(r.days[0].stops.map(s => s.placeId), ['other'])
})
test('案の組み合わせ：日ごとに選び、重なりを破綻にする', async () => {
  fakeFetch(); place('a', 1); place('b', 2); place('h', 1)
  const lodging = stop('h', 0, { kind: 'lodging' })
  const p1 = plan([day('2027-02-06', [stop('a')], { lodging }), day('2027-02-07', [stop('b')])], { id: '1', angle: '甲' })
  const p2 = plan([day('2027-02-06', [stop('b')], { lodging }), day('2027-02-07', [stop('a')])], { id: '2', angle: '乙' })
  const r = await combinePlans(settings, { ...tripOf(p1), plans: [p1, p2] }, ['1', '2'])
  assert.deepEqual(r.days.map(d => d.stops[0].placeId), ['a', 'a'])
  assert.equal(r.issues.filter(x => /重複/.test(x.text)).length, 1)
  assert.equal(p1.days[1].stops[0].placeId, 'b')
})
test('公式情報：2回目の取得で失敗しても、取れた分は残す', async () => {
  'pqrstuvw'.split('').forEach((x, i) => place(x, i))
  let n = 0
  fakeFetch((u, b) => !u.includes('anthropic') ? { body: [] } : n++ ? { status: 529, body: { error: { message: 'Overloaded' } } }
    : textReply(JSON.stringify({ items: [...String((b.messages as { content: string }[])[0].content).matchAll(/key=(\S+)/g)].map(m => ({ key: m[1], name: m[1], sourceUrl: 'https://e', official: true })) })))
  const log: string[] = []
  const { plan: r, failed } = await fetchOfficialInfo(settings, plan([day('2027-02-06', 'pqrstuvw'.split('').map(x => stop(x)))]), new CostMeter(), m => log.push(m))
  assert.equal(r.days[0].stops.filter(s => s.official).length, 6)
  assert.match(failed!, /529/)
})
test('日程の矛盾：帰りが先・14日超・当日中に着けない・使える時間なし', () => {
  const c = (start: string, end: string, home = false) => conditions({ start, end, startBasis: home ? 'home' : 'gateway', endBasis: home ? 'home' : 'gateway' })
  assert.equal(timeProblem(c('2027-02-06T07:00', '2027-02-06T21:00', true), 200), null)
  assert.equal(timeProblem(c('2027-02-01T10:00', '2027-02-14T17:00')), null)
  assert.match(timeProblem(c('2027-02-01T10:00', '2027-02-15T17:00'))!, /14日間まで.*15日間/)
  assert.match(timeProblem(c('2027-02-07T10:00', '2027-02-06T17:00'))!, /より前/)
  assert.match(timeProblem(c('2027-02-06T07:00', '2027-02-06T21:00', true), 430)!, /使える時間/)
  assert.match(timeProblem(c('2027-02-06T20:00', '2027-02-08T21:00', true), 300)!, /1日目のうち/)
  assert.match(timeProblem(c('2027-02-06T07:00', '2027-02-08T03:00', true), 300)!, /帰る日より前/)
  assert.equal(timeProblem(conditions()), null)
  assert.match(timeProblem(conditions({ start: '2027-02-06T07:00' }))!, /帰る日が入っていません/)
  assert.match(timeProblem(conditions({ end: '2027-02-06T07:00' }))!, /出発日が入っていません/)
  assert.equal(timeProblem(conditions({ end: '2027-02-06T07:00' }), 0, Infinity), null)
})
test('重複だけの指摘では、組み直し（費用）に回さず知らせるだけにする', async () => {
  const p1 = { all: [place('x1', 1), place('x2', 1.2)], wishPlace: {} }
  const calls = fakeFetch(u => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: [{ id: 'x1', stayMin: 200, kind: 'sight' }, { id: 'x2', stayMin: 200, kind: 'sight' }, { id: 'x1', stayMin: 15, kind: 'sight' }] }] }) : null)
  const p = await generatePlan(settings, c1(), [area], p1, 'バランス', new CostMeter(), none)
  assert.deepEqual(p.issues.map(x => x.text), ['1日目に「場所x1」が重複'])
  assert.equal(calls.filter(c => c.url.includes('anthropic')).length, 1)
})
test('応答がいつまでも返らないときは、待つのをやめて分かる言葉で失敗にする（Claude は10分、ほかは30秒）', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.fetch = (_u, init) => new Promise((_ok, ng) => init!.signal!.addEventListener('abort', () => ng(new DOMException('', 'AbortError'))))
  const a = assert.rejects(lodgingCandidates(settings, conditions(), at(77), undefined, new CostMeter()), /Placesから30秒待っても/)
  t.mock.timers.tick(30000); await a
  let ended = false
  const b = assert.rejects(claudeJSON(settings, 's', 'u').finally(() => { ended = true }), /Claudeから10分待っても/)
  t.mock.timers.tick(599000); await new Promise(r => setImmediate(r))
  assert.equal(ended, false)
  t.mock.timers.tick(1000); await b
})
const vacant = (name: string): HotelCandidate => ({ source: 'rakuten', name, url: 'https://e', fetchedAt: '2026-12-01T00:00:00Z' })
const rakuten = { ...settings, rakutenAppId: 'r', rakutenAccessKey: 'k' }
const twoDays = () => plan([day('2027-02-06', [stop('k1')], { hotels: [vacant('前の空室')] }), day('2027-02-07', [stop('k2')])])
test('待っている間に端末が休止して時間が過ぎていたら、復帰してすぐ打ち切らず、一度だけ30秒待つ', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  t.mock.method(performance, 'now', () => now)
  let answer: () => void = () => {}
  globalThis.fetch = ((_: string, init?: RequestInit) => new Promise((ok, ng) => { answer = () => ok(new Response('{"places":[]}')); init?.signal?.addEventListener('abort', () => ng(new DOMException('aborted', 'AbortError'))) })) as typeof fetch
  const start = () => { let r = '待ち'; placesTextSearch(settings, 'x', at(0), 1000).then(() => { r = '成功' }, e => { r = (e as Error).message }); return () => r }
  const settle = () => new Promise(r => setImmediate(r))
  const sleep = async () => { now += 3600_000; t.mock.timers.tick(30_000); await settle() } // 1時間休止し、復帰した瞬間に遅れてタイマーが動く
  const a = start(); await sleep()
  assert.equal(a(), '待ち'); answer(); await settle(); assert.equal(a(), '成功')
  const b = start(); await sleep()
  now += 3600_000; t.mock.timers.tick(29_999); await settle(); assert.equal(b(), '待ち')
  t.mock.timers.tick(1); await settle(); assert.match(b(), /Placesから30秒待っても応答がありませんでした/) // 延ばすのは一度だけ
})

test('楽天の空室：調べ直すと入れ替わり、失敗したら理由を返して Google の候補は残す', async () => {
  place('k1', 50); place('k2', 51)
  const google = { body: { places: [raw('kh', 50)] } }
  fakeFetch(u => u.includes('rakuten') ? { body: { hotels: [[{ hotelBasicInfo: { hotelNo: 1, hotelName: '新しい空室', hotelMinCharge: 8000, planListUrl: 'https://p' } }, { roomInfo: [] }]] } } : google)
  const ok = await fetchHotels(rakuten, twoDays(), conditions(), new CostMeter(), none)
  assert.deepEqual([ok.failed, ok.plan.days[0].hotels.map(h => h.name ?? h.placeId)], [undefined, ['kh', '新しい空室']])
  fakeFetch(u => u.includes('rakuten') ? { status: 400, body: { error_description: 'wrong id' } } : google)
  const ng = await fetchHotels(rakuten, twoDays(), conditions(), new CostMeter(), none)
  assert.match(ng.failed!, /楽天 HTTP 400: wrong id/)
  assert.deepEqual(ng.plan.days[0].hotels.map(h => h.placeId), ['kh'])
})
test('1日だけ作り直しても、ほかの日の楽天の空室は消さない（作り直した日の分は、場所が変わるので消す）', async () => {
  place('k1', 50); place('k2', 51); place('k3', 52); place('kh', 50)
  fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-07', stops: [{ id: 'k2', stayMin: 60, kind: 'sight' }] }] })
    : u.includes('places') ? { body: { places: b.includedType ? [raw('kh', 50)] : [raw('k2', 51)] } } : null)
  const p = plan([day('2027-02-06', [stop('k1')], { hotels: [vacant('1日目')] }), day('2027-02-07', [stop('k2')], { hotels: [vacant('2日目')] }), day('2027-02-08', [stop('k3')])])
  const r = await regenerateDay(settings, tripOf(p, conditions({ origin: { label: '駅', coord: at(50) } })), p, 1, [{ ...area, center: at(50) }], new CostMeter(), none)
  assert.deepEqual(r.days.map(d => d.hotels.filter(h => h.source === 'rakuten').map(h => h.name)), [['1日目'], [], []])
})
test('遠い行き先の玄関口：調べた駅の名前と同じものを、近くの別の駅より先に採る', async () => {
  let name = '中央駅'
  fakeFetch((u, b) => u.includes('anthropic') ? toolReply('report_gateway', { name, sourceUrl: 'https://e' })
    : { body: { places: b.textQuery === '家' ? [raw('home', 900)] : [{ ...raw('s1', 2), displayName: { text: '町駅' } }, { ...raw('s3', 5), displayName: { text: '央駅' } }, { ...raw('s2', 40), displayName: { text: '中央駅' } }] } })
  assert.equal((await autoGateway(settings, area, { home: '家' }))?.label, '中央駅')
  name = 'JR中央駅'
  assert.equal((await autoGateway(settings, area, { home: '家' }))?.label, '中央駅')
})
test('夜に着く初日：立ち寄り先を入れさせず、玄関口の近くで宿を決め、組み直し（費用）を繰り返さない', async () => {
  place('nh', 201)
  const calls = fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: [] }, { date: '2027-02-07', stops: [{ id: 'n1', stayMin: 240, kind: 'sight' }, { id: 'n2', stayMin: 180, kind: 'sight' }] }] })
    : b.includedType ? { body: { places: [raw('nh', 201)] } } : null)
  const c = conditions({ start: '2027-02-06T21:30', end: '2027-02-07T17:00', origin: { label: '駅', coord: at(200) } })
  const p = await generatePlan({ ...settings, maxRepair: 3 }, c, [area], { all: [place('n1', 201), place('n2', 201.2)], wishPlace: {} }, 'バランス', new CostMeter(), none)
  assert.equal(p.days[0].lodging?.placeId, 'nh')
  assert.deepEqual(p.issues.filter(x => x.kind !== 'idle').map(x => x.text), ['1日目：宿に着くのが19:00（または終了予定）より163分遅い'])
  const claude = calls.filter(x => x.url.includes('anthropic'))
  assert.equal(claude.length, 1)
  assert.match(JSON.stringify(claude[0].body), /2027-02-06 21:30着（宿へ行くだけの日/)
})
test('候補に無い必須だけが残ったときは、組み直し（費用）を繰り返さない。候補にあるなら組み直す', async () => {
  const run = async (found: boolean) => {
    const w = { id: 'w', priority: 'must' as const, text: '城', ...(found ? { placeId: 'm2' } : {}) }
    const calls = fakeFetch(u => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: [{ id: 'm1', stayMin: 240, kind: 'sight' }, { id: 'm3', stayMin: 180, kind: 'sight' }] }] }) : null)
    const p = await generatePlan({ ...settings, maxRepair: 3 }, conditions({ ...c1(), wishes: [w] }), [area], { all: [place('m1', 1), place('m2', 1.1), place('m3', 1.2)], wishPlace: { w: found ? place('m2', 1.1) : undefined } }, 'バランス', new CostMeter(), none)
    assert.deepEqual(p.issues.filter(x => x.kind === 'missing_must').length, 1)
    return calls.filter(x => x.url.includes('anthropic')).length
  }
  assert.deepEqual([await run(false), await run(true)], [1, 4])
})
test('夜に着く初日に宿が見つからなくても組み直しを繰り返さない。立ち寄り先の無い最終日の遅れは組み直す', async () => {
  const claude = (calls: { url: string }[]) => calls.filter(x => x.url.includes('anthropic')).length
  const o = { label: '駅', coord: at(300) }
  const two = (a: object[], b: object[], lodgingArea?: string) => toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: a, lodgingArea }, { date: '2027-02-07', stops: b }] })
  const s = (id: string, stayMin = 240) => ({ id, stayMin, kind: 'sight' })
  let calls = fakeFetch((u, b) => u.includes('anthropic') ? two([], [s('l1'), s('l2', 180)], '遠い町') : b.includedType ? { body: { places: [] } } : null)
  const p = await generatePlan({ ...settings, maxRepair: 3 }, conditions({ start: '2027-02-06T21:30', end: '2027-02-07T17:00', origin: o }), [area], { all: [place('l1', 301), place('l2', 301.2)], wishPlace: {} }, 'バランス', new CostMeter(), none)
  assert.ok(p.issues.some(x => /宿が決まっていない/.test(x.text)))
  assert.equal(claude(calls), 1)
  assert.doesNotMatch(JSON.stringify(calls.filter(x => x.url.includes('places')).map(x => x.body)), /遠い町/)
  let n = 0
  place('far', 420); place('near', 401); place('hf', 420); place('hn', 401)
  calls = fakeFetch((u, b) => u.includes('anthropic') ? two([s(n++ ? 'near' : 'far')], []) : b.includedType ? { body: { places: [raw('hf', 420), raw('hn', 401)] } } : null)
  const q = await generatePlan({ ...settings, maxRepair: 3 }, conditions({ start: '2027-02-06T10:00', end: '2027-02-07T09:40', origin: { label: '駅', coord: at(400) } }), [area], { all: [place('far', 420), place('near', 401)], wishPlace: {} }, 'バランス', new CostMeter(), none)
  assert.equal(q.days[0].stops[0].placeId, 'near')
  assert.ok(claude(calls) >= 2)
})
test('組み直しの判定：立ち寄り先の無い最終日の遅れと、夜に着くのに立ち寄り先を入れた日の遅れは、それだけが残っても組み直す', async () => {
  const s = (id: string, stayMin: number) => ({ id, stayMin, kind: 'sight' })
  const run = async (start: string, end: string, km: number, first: object[][], then: object[][], hotel: number) => {
    let n = 0
    const calls = fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: (n++ ? then : first).map((stops, i) => ({ date: `2027-02-0${6 + i}`, stops })) }) : b.includedType ? { body: { places: [raw(`hh${hotel}`, hotel)] } } : null)
    const p = await generatePlan({ ...settings, maxRepair: 1 }, conditions({ start, end, origin: { label: '駅', coord: at(km) } }), [area], { all: [place('r1', 501), place('r2', 501.2), place('r3', 520), place('r4', 520.2), place('r5', 500.9)], wishPlace: {} }, 'バランス', new CostMeter(), none)
    return [calls.filter(x => x.url.includes('anthropic')).length, p.issues.map(x => x.text)]
  }
  // 1日目に問題は無く、2日目（立ち寄り先なし）が帰りの時刻に間に合わないだけ
  const last = [[s('r3', 240), s('r4', 180)], []]
  assert.deepEqual(await run('2027-02-06T10:00', '2027-02-07T07:40', 500, last, last, 520), [2, ['2日目：終了予定07:40を2分遅い']])
  // 宿を早く出れば間に合うなら、組み直さない
  assert.deepEqual(await run('2027-02-06T10:00', '2027-02-07T09:40', 500, last, last, 520), [1, []])
  // 夜に着く1日目に、立ち寄り先を入れてしまった
  const ok = [s('r1', 240), s('r2', 180)]
  assert.equal((await run('2027-02-06T21:30', '2027-02-07T17:00', 500, [[s('r5', 60)], ok], [[], ok], 501))[0], 2)
})
test('夜に着く日だけを作り直すときも、宿へ行くだけの日と伝える（固定があれば、それだけ残す）', async () => {
  place('pin', 1); place('h', 1)
  const c = conditions({ start: '2027-02-06T21:30', end: '2027-02-07T17:00' })
  const ask = async (stops: ReturnType<typeof stop>[], i = 0) => {
    const calls = fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: `2027-02-0${6 + i}`, stops: [] }] }) : u.includes('places') ? { body: { places: b.includedType ? [raw('h', 1)] : [raw('pin', 1)] } } : null)
    const p = plan([day('2027-02-06', stops, { startTime: '21:30', endTime: '19:30' }), day('2027-02-07', [stop('pin')])])
    await regenerateDay(settings, tripOf(p, c), p, i, [area], new CostMeter(), none)
    return String((calls.find(x => x.url.includes('anthropic'))!.body.messages as { content: string }[])[0].content).match(/この日（(.*)、出発地点/)?.[1]
  }
  assert.equal(await ask([]), '2027-02-06 21:30着（宿へ行くだけの日。stops は空にする）')
  assert.equal(await ask([stop('pin', 60, { pinned: true })]), '2027-02-06 21:30着（宿へ行くだけの日。stops は固定した場所だけにする）')
  assert.equal(await ask([], 1), '2027-02-07 09:00〜17:00')
})
test('朝早く帰る最終日：宿から玄関口へ行くだけの日と伝え、宿を早く出て間に合わせ、組み直し（費用）をしない', async () => {
  const run = async (end: string, pace?: 'relaxed') => {
    const calls = fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: '2027-02-06', stops: [{ id: 'e1', stayMin: 240, kind: 'sight' }, { id: 'e2', stayMin: 180, kind: 'sight' }] }, { date: '2027-02-07', stops: [] }] })
      : b.includedType ? { body: { places: [raw('eh', 602)] } } : null)
    const p = await generatePlan({ ...settings, maxRepair: 3 }, conditions({ start: '2027-02-06T10:00', end: `2027-02-07T${end}`, pace: pace ?? null, origin: { label: '駅', coord: at(600) } }), [area], { all: [place('e1', 601), place('e2', 601.2)], wishPlace: {} }, 'バランス', new CostMeter(), none)
    const claude = calls.filter(x => x.url.includes('anthropic'))
    return [claude.length, p.days[1].startTime, p.issues.filter(x => x.kind !== 'idle').length, JSON.stringify(claude[0].body).match(/、2027-02-07 ([^\\]*)/)![1]]
  }
  place('eh', 602)
  assert.deepEqual(await run('08:10'), [1, '07:15', 0, '08:10に玄関口を出る（宿から玄関口へ行くだけの日。stops は空にする）'])
  assert.deepEqual((await run('10:20', 'relaxed')).slice(0, 3), [1, '09:25', 0])
  assert.equal((await run('10:00'))[3], '09:00〜10:00') // 1時間あれば、今までどおり伝える
})
test('ほかの日を作り直しても、宿への調べた便を残す。宿か、その前の場所が替わったら消す', async () => {
  for (const [id, km] of [['t1', 700], ['t2', 701], ['t3', 702], ['t4', 700.5], ['th', 700], ['tj', 700]] as const) place(id, km)
  const transitIn = { depart: '17:10', arrive: '17:42' }, lodging = stop('th', 0, { kind: 'lodging', transitIn })
  const run = async (di: number, hotel: string) => {
    fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: `2027-02-0${6 + di}`, stops: [{ id: 't4', stayMin: 60, kind: 'sight' }] }] })
      : u.includes('places') ? { body: { places: b.includedType ? [raw(hotel, 700)] : [raw('t4', 700.5)] } } : null)
    const p = plan([day('2027-02-06', [stop('t1')], { lodging, lodgingArea: `${di}${hotel}` /* 宿の候補の控えを分ける */ }), day('2027-02-07', [stop('t2')]), day('2027-02-08', [stop('t3')])])
    const r = await regenerateDay(settings, tripOf(p, conditions({ origin: { label: '駅', coord: at(700) } })), p, di, [{ ...area, center: at(700) }], new CostMeter(), none)
    return [r.days[0].lodging?.placeId, r.days[0].lodging?.transitIn]
  }
  assert.deepEqual(await run(1, 'th'), ['th', transitIn])
  assert.deepEqual(await run(1, 'tj'), ['tj', undefined])
  assert.deepEqual(await run(0, 'th'), ['th', undefined])
})
test('1日だけ作り直すとき、玄関口は前の晩の宿ではなく駅と伝え、最終日かどうかも伝える。座標が消えていても取り直さない', async () => {
  for (const [id, km] of [['g1', 800], ['g2', 801], ['g3', 802], ['gh', 800]] as const) place(id, km)
  const ask = async (di: number, origin: ReturnType<typeof conditions>['origin']) => {
    const calls = fakeFetch((u, b) => u.includes('anthropic') ? toolReply('submit_itinerary', { days: [{ date: `2027-02-0${6 + di}`, stops: [] }] }) : { body: u.includes('searchText') ? { places: b.includedType ? [raw('gh', 800)] : [raw('g1', 800)] } : raw('st', 800) })
    const inn = { ...at(800), label: '前の晩の宿' }
    const p = plan([day('2027-02-06', [stop('g1')], { startPoint: { ...at(800), label: '町（範囲の中心）' } }), day('2027-02-07', [stop('g2')], { startPoint: inn }), day('2027-02-08', [stop('g3')], { startPoint: inn })])
    await regenerateDay(settings, tripOf(p, conditions({ origin })), p, di, [{ ...area, center: at(800) }], new CostMeter(), none)
    const i = calls.findIndex(x => x.url.includes('anthropic')), text = String((calls[i].body.messages as { content: string }[])[0].content)
    assert.equal(calls.slice(0, i).filter(x => /places\/st/.test(x.url)).length, 0)
    return [text.match(/^玄関口（初日の到着・最終日の出発）：(.*)$/m)![1], text.match(/だけを作り直します。(.*)$/m)![1], /NaN/.test(text)]
  }
  const mid = '3日間のうちの2日目で、最終日ではない（玄関口には戻らず、宿で終わる）。', end = '3日間のうちの3日目で、最終日（玄関口に戻って終わる）。'
  const st = { label: '中央駅', coord: at(800) }
  assert.deepEqual(await ask(2, st), ['中央駅（47.2000,140.0000）', end, false])
  assert.deepEqual(await ask(1, st), ['中央駅（47.2000,140.0000）', mid, false])
  assert.deepEqual(await ask(2, { label: '中央駅', coord: { lat: NaN, lng: NaN }, source: 'google', placeId: 'st' }), ['中央駅', end, false])
  assert.deepEqual(await ask(2, null), ['町（範囲の中心）（47.2000,140.0000）', end, false]) // 玄関口を決めずに作った旅行
})
