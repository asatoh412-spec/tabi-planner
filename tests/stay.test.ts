import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseLodging, nextNight, stayOf, stayOn } from '../src/lib/generate'
import { learnWords, wordOf } from '../src/lib/live'
import { nameOf, scheduleAndValidate } from '../src/lib/schedule'
import { conditions, day, fakeFetch, place, plan, settings, stop } from './helpers'

const inn = (id: string, pinned = false) => stop(id, 0, { id: `l-${id}`, kind: 'lodging', pinned })

test('宿：予約した宿を入れ、次の夜も続けて同じにできる。自分で決めた別の宿と、最後の日は変えない', async () => {
  fakeFetch()
  place('ya', 1); place('yb', 2); place('yc', 3); place('yd', 4); place('h1', 1); place('h2', 2)
  const mine = place('hm', 5)
  const p0 = plan([
    day('2027-05-01', [stop('ya')], { lodging: inn('h1') }), day('2027-05-02', [stop('yb')], { lodging: inn('h1') }),
    day('2027-05-03', [stop('yc')], { lodging: inn('h2') }), day('2027-05-04', [stop('yd')]),
  ])
  assert.deepEqual([stayOf(p0, 0), stayOf(p0, 1), stayOf(p0, 2)], [{ from: 0, to: 1 }, { from: 0, to: 1 }, { from: 2, to: 2 }])
  assert.equal(nextNight(p0, 0), 2) // もう続いている夜は飛ばす
  assert.equal(nextNight(p0, 2), undefined) // 帰る日は泊まらない
  assert.equal(nextNight(plan([day('2027-05-01', [stop('ya')]), day('2027-05-02', [stop('yb')]), day('2027-05-03', [])]), 0), undefined) // 宿の無い日

  const was = JSON.stringify(p0)
  const p1 = chooseLodging(p0, 0, mine)
  assert.equal(nextNight(p1, 0), 1)
  const p2 = stayOn(p1, 0, 1), p3 = stayOn(p2, 0, nextNight(p2, 0)!)
  assert.deepEqual(p3.days.map(d => d.lodging?.placeId), ['hm', 'hm', 'hm', undefined])
  assert.ok(p3.days.slice(0, 3).every(d => d.lodging!.pinned)) // 探し直し・作り直しで変わらない
  assert.equal(new Set(p3.days.slice(0, 3).map(d => d.lodging!.id)).size, 3) // 日ごとに別の行
  assert.deepEqual([stayOf(p3, 1), nextNight(p3, 0)], [{ from: 0, to: 2 }, undefined])
  assert.equal(JSON.stringify(p0), was)
  // 自動で同じ宿が2泊続いている所から延ばしたら、間の夜も固定する
  assert.deepEqual(stayOn(p0, 0, 2).days.map(d => d.lodging && `${d.lodging.placeId}${d.lodging.pinned}`), ['h1true', 'h1true', 'h1true', undefined])
  // 別の宿を自分で決めてある夜には、勧めない
  assert.equal(nextNight(plan(p1.days.map((d, i) => (i === 1 ? { ...d, lodging: inn('h2', true) } : d))), 0), undefined)
  // 次の日は、その宿から出る
  const done = await scheduleAndValidate(settings, conditions(), p3)
  assert.deepEqual(done.days.map(d => d.startPoint.label), ['駅', '場所hm', '場所hm', '場所hm'])
})

test('名前：Google の名前が無いときは、希望に書いた言葉を出す。取れれば Google、公式の控えがあればそれを出す', () => {
  learnWords([{ text: ' 兼六園 ', placeId: 'wa' }, { text: '寿司' }, { text: ' ', placeId: 'wb' }])
  assert.equal(nameOf(stop('wa')), '兼六園')
  assert.equal(nameOf(stop('wb')), '（名称を取得中）')
  assert.equal(wordOf('wb'), undefined)
  assert.equal(nameOf(stop('wa', 60, { official: { name: '特別名勝 兼六園', checkedAt: '', needsCheck: false } })), '特別名勝 兼六園')
  place('wa', 1)
  assert.equal(nameOf(stop('wa')), '場所wa')
})
