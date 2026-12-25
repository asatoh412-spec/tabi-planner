import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dropStaleTransit, homeArrive, legMin, scheduleAndValidate, showsLeg } from '../src/lib/schedule'
import { at, conditions, day, fakeFetch, place, plan, settings, stop } from './helpers'

const texts = (p: { issues: { text: string }[] }) => p.issues.map(x => x.text).join('\n')

test('1日の計算：徒歩の区間・滞在・玄関口に着くまで', async () => {
  fakeFetch(); place('a', 1); place('b', 2)
  const r = await scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('a'), stop('b')])]))
  const d = r.days[0]
  assert.deepEqual(d.stops.map(s => `${s.arrive}-${s.depart}`), ['09:13-10:13', '10:26-11:26'])
  assert.equal(d.returnLeg!.minutes, 25)
  assert.equal(d.walkMeters, 4000)
  assert.equal(d.slackMinutes, 17 * 60 - (11 * 60 + 26 + 25))
})
test('公共交通の推定区間のあとは「推定」になり、調べた時刻を入れると推定でなくなる', async () => {
  fakeFetch(); place('far', 20); place('far2', 21)
  const run = (transitIn?: { depart?: string; arrive: string }) => scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('far', 60, { transitIn }), stop('far2')])]))
  const est = (await run()).days[0]
  assert.equal(est.legs[0].mode, 'train')
  assert.equal(est.stops[1].approx, true)
  const fixed = (await run({ depart: '09:10', arrive: '10:00' })).days[0]
  assert.deepEqual([fixed.stops[0].arrive, fixed.stops[0].approx, fixed.stops[1].approx], ['10:00', false, false])
})
test('調べた便の時刻：移動の合計と「離れすぎ」の指摘も、目安ではなく便の時刻で計算する。発車が無ければ目安のまま', async () => {
  fakeFetch(); place('far', 20); place('air', 100)
  const run = async (transitIn?: { depart?: string; arrive: string }, returnTransit?: { depart?: string; arrive: string }, id = 'far') => scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop(id, 60, { transitIn })], { returnTransit, endTime: '23:50' })]))
  const sum = async (...a: Parameters<typeof run>) => (await run(...a)).days[0].moveMinutes
  assert.equal(await sum(), 62 * 2)
  assert.equal(await sum({ depart: '09:10', arrive: '10:00' }), 50 + 62)
  assert.equal(await sum({ depart: '09:10', arrive: '10:00' }, { depart: '23:50', arrive: '00:20' }), 50 + 30)
  assert.equal(await sum({ arrive: '10:00' }), 62 * 2)
  const air = { depart: '09:30', arrive: '10:40' }
  assert.match(texts(await run(air, undefined, 'air')), /1回の移動が270分/) // 帰りはまだ目安
  assert.doesNotMatch(texts(await run(air, { depart: '15:00', arrive: '16:10' }, 'air')), /1回の移動が/)
  assert.match(texts(await run({ depart: '09:30', arrive: '13:00' }, undefined, 'far')), /1回の移動が210分/)
})
test('家に着く時刻：家を基準にしたときだけ、この案の玄関口を出る時刻から出す', () => {
  const d = day('2027-02-06', [], { endTime: '15:00' }), end = '2027-02-06T21:00'
  assert.equal(homeArrive(conditions({ end, endBasis: 'home', homeTravelMin: 120 }), d), '17:00')
  assert.equal(homeArrive(conditions({ end, endBasis: 'home' }), d), '21:00')
  assert.equal(homeArrive(conditions({ end, endBasis: 'gateway', homeTravelMin: 120 }), d), undefined)
})
test('間に合わない便は破綻にする（発車だけでなく、到着だけを入れたときも）', async () => {
  fakeFetch(); place('n', 1); place('far', 20)
  const run = (transitIn: { depart?: string; arrive: string }) => scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('n'), stop('far', 60, { transitIn })])]))
  assert.match(texts(await run({ depart: '10:00', arrive: '11:00' })), /間に合わない/)
  assert.match(texts(await run({ arrive: '09:30' })), /間に合わない/)
  assert.doesNotMatch(texts(await run({ depart: '10:20', arrive: '11:00' })), /間に合わない/)
})
test('日付をまたぐ便：発車23:50→到着00:20 は翌日の到着として計算する', async () => {
  fakeFetch(); place('n', 1); place('far', 20)
  const run = async (startTime: string, transitIn: { depart?: string; arrive: string }) => scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('n'), stop('far', 60, { transitIn })], { startTime, endTime: '23:30' })]))
  const a = await run('22:00', { depart: '23:50', arrive: '00:20' })
  assert.equal(a.days[0].stops[1].arrive, '24:20')
  assert.ok(a.days[0].slackMinutes < 0)
  // 前の予定が24時を過ぎてから終わり、0時台の便に乗る
  const b = await run('23:10', { depart: '00:40', arrive: '01:10' })
  assert.equal(b.days[0].stops[1].arrive, '25:10')
  assert.doesNotMatch(texts(b), /間に合わない/)
})
test('経路が見つからない区間を、黙って0分にしない', async () => {
  fakeFetch(url => url.includes('routes.googleapis.com') ? { body: {} } : null); place('isl', 33)
  const r = await scheduleAndValidate(settings, conditions({ mode: 'car' }), plan([day('2027-02-06', [stop('isl')])]))
  assert.match(texts(r), /経路が見つからない/)
  assert.equal(r.status, 'conflict')
})
test('公共交通：徒歩も車も経路が無い区間に、根拠のない分数を置かない。調べた便を入れれば指摘は消える', async () => {
  place('a', 1); place('z', 60)
  fakeFetch(u => u.includes('routes') ? { body: {} } : null)
  const c = conditions({ start: '2027-02-06T09:00', end: '2027-02-06T17:00' })
  const p = await scheduleAndValidate(settings, c, plan([day('2027-02-06', [stop('z')])]))
  assert.deepEqual([p.days[0].legs[0].mode, p.days[0].legs[0].minutes], ['train', 0])
  assert.equal(p.issues.filter(x => /経路が見つからない/.test(x.text)).length, 2)
  assert.equal(p.days[0].stops[0].approx, true) // 0分で足した到着時刻を、確かな時刻に見せない
  const p2 = await scheduleAndValidate(settings, c, plan([day('2027-02-06', [stop('z', 60, { transitIn: { depart: '09:10', arrive: '10:00' } })], { returnTransit: { depart: '15:00', arrive: '16:20' } })]))
  assert.equal(p2.days[0].stops[0].arrive, '10:00')
  assert.equal(p2.issues.filter(x => /経路が見つからない/.test(x.text)).length, 0)
})
test('区間の表示：時間が分からない区間を隠さず、調べた便があれば「不明」と並べない', () => {
  const lost = { mode: 'train' as const, minutes: 0 }, t = { depart: '09:10', arrive: '10:00' }
  assert.deepEqual([showsLeg({ mode: 'car', minutes: 0 }), showsLeg({ mode: 'walk', minutes: 0, meters: 0 }), showsLeg({ mode: 'car', minutes: 5, meters: 900 }), showsLeg(lost)], [true, false, true, true])
  assert.deepEqual([legMin(lost), legMin(lost, t), legMin({ mode: 'car', minutes: 0 }, t), legMin({ mode: 'train', minutes: 88, estimated: true }, t), legMin({ mode: 'train', minutes: 88, estimated: true }, { arrive: '10:00' }), legMin(lost, { arrive: '10:00' })], ['時間は不明', '50分', '時間は不明', '50分', '約88分', ''])
})
test('同じ場所が2回入っていたら、計算し直しても破綻として残る', async () => {
  fakeFetch(); place('a', 1); place('h', 1.5)
  const p = plan([day('2027-02-06', [stop('a')], { lodging: stop('h', 0, { kind: 'lodging' }) }), day('2027-02-07', [stop('a')])])
  const r = await scheduleAndValidate(settings, conditions(), p)
  assert.match(texts(r), /1日目と2日目に「場所a」が重複/)
})
test('検証：終了時刻・乗り遅れの余裕・ペース・必須・宿なし・長い移動', async () => {
  fakeFetch(); 'abcdefg'.split('').forEach((x, i) => place(x, 1 + i * 0.1)); place('vfar', 100)
  const c = conditions({ wishes: [{ id: 'w', priority: 'must', text: '城', placeId: 'zz' }, { id: 'v', priority: 'want', text: 'a', placeId: 'a' }] })
  const r = await scheduleAndValidate(settings, c, plan([day('2027-02-06', 'abcdef'.split('').map(x => stop(x, 30))), day('2027-02-07', [stop('g', 445)])]))
  assert.match(texts(r), /1日目：立ち寄り6か所/)
  assert.match(texts(r), /1日目：宿が決まっていない/)
  assert.match(texts(r), /必須「城」が入っていない/)
  assert.match(texts(r), /乗り遅れの余裕がない|分遅い/)
  assert.deepEqual(r.wishHits, { w: false, v: true })
  const long = await scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('vfar')])]))
  assert.match(texts(long), /1回の移動が270分/)
})
test('2日目は前の日の宿から出発する', async () => {
  fakeFetch(); place('a', 1); place('b', 2); place('h', 1.5)
  const r = await scheduleAndValidate(settings, conditions(), plan([day('2027-02-06', [stop('a')], { lodging: stop('h', 0, { kind: 'lodging' }) }), day('2027-02-07', [stop('b')])]))
  assert.equal(r.days[1].startPoint.label, '場所h')
  assert.equal(r.days[1].legs[0].meters, 500)
})
test('調べた便の時刻：前後の場所が変わった区間だけ捨てる', () => {
  const t = { depart: '10:00', arrive: '10:30' }
  const lodging = (id: string) => stop(id, 0, { kind: 'lodging', transitIn: t })
  const s = (id: string) => stop(id, 60, { transitIn: t })
  const before = [day('2027-02-06', [s('a'), s('b'), s('c')], { lodging: lodging('h') }), day('2027-02-07', [s('d'), s('e')], { returnTransit: t })]
  const kept = (after: typeof before) => after.map((_, i) => { const d = dropStaleTransit(before, after, i); return [...d.stops, ...(d.lodging ? [d.lodging] : [])].map(x => (x.transitIn ? x.placeId : '-')).join('') + (d.returnTransit ? '>' : '') })
  assert.deepEqual(kept(before), ['abch', 'de>'])
  assert.deepEqual(kept([{ ...before[0], stops: [s('a'), s('c'), s('b')] }, before[1]]), ['a---', 'de>'])
  assert.deepEqual(kept([{ ...before[0], stops: [s('a'), s('x'), s('c')] }, before[1]]), ['a--h', 'de>'])
  assert.deepEqual(kept([{ ...before[0], lodging: lodging('k') }, before[1]]), ['abc-', '-e>'])
  assert.deepEqual(kept([before[0], { ...before[1], stops: [s('d')] }]), ['abch', 'd'])
})
test('最終日に立ち寄り先が無く、9時に出ると帰りに間に合わないときだけ、宿を早く出る（経路は取り直さない）', async () => {
  const run = async (endTime: string, stops: ReturnType<typeof stop>[], last: object = {}, days = 2) => {
    const calls = fakeFetch(); place('m', 700); place('lh', 720); place('c', 701)
    const c = conditions({ origin: { label: '駅', coord: at(700) } })
    const first = day('2027-02-06', [stop('m')], { lodging: stop('lh', 0, { kind: 'lodging' }) }), end = day('2027-02-07', stops, { endTime, ...last })
    const p = await scheduleAndValidate(settings, c, plan(days === 2 ? [first, end] : [{ ...end, startPoint: { ...at(720), label: '駅' } }]))
    const d = p.days.at(-1)!
    return { r: [d.startTime, d.slackMinutes], p, c, routes: calls.length }
  }
  const usual = await run('17:00', [])
  assert.deepEqual(usual.r, ['09:00', 418]) // 20km＝公共交通の目安62分
  const early = await run('09:40', [])
  assert.deepEqual([early.r, early.routes], [['08:05', 33], 0]) // 同じ区間なので、経路の取得は0
  assert.deepEqual((await run('10:20', [])).r, ['09:00', 18]) // 間に合うなら変えない
  assert.deepEqual((await run('07:40', [])).r, ['06:40', -2]) // 早めるのは、玄関口を出る1時間前か7時まで
  assert.deepEqual((await run('09:40', [stop('c')])).r[0], '09:00') // 立ち寄り先がある日は変えない
  assert.deepEqual((await run('09:40', [], {}, 1)).r[0], '09:00') // 日帰りの始まりは、使う人が決めた時刻
  assert.deepEqual((await run('10:00', [], { returnTransit: { depart: '08:20', arrive: '09:30' } })).r, ['08:20', 30]) // 調べた便に間に合わせる
  assert.deepEqual((await run('10:00', [], { returnTransit: { depart: '06:23', arrive: '07:40' } })).r[0], '06:23') // 7時より前の便でも
  // 帰りの時刻を遅くし直したら、いつもの時刻に戻る
  const again = await scheduleAndValidate(settings, early.c, { ...early.p, days: early.p.days.map((d, i) => (i ? { ...d, endTime: '17:00' } : d)) })
  assert.equal(again.days[1].startTime, '09:00')
})
