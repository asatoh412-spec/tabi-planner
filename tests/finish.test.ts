import assert from 'node:assert/strict'
import { test } from 'node:test'
import { saveFirst } from '../src/lib/finish'
import type { EventInfo, Trip } from '../src/types'
import { conditions, plan } from './helpers'

const ev: EventInfo[] = [{ title: '雪まつり', sourceUrl: 'https://e', checkedAt: '' }]
const tick = () => new Promise(r => setImmediate(r))
/** 保存・検索・「止める」を、試験から好きな順に終わらせる。log は起きた順 */
function setup(o: { saves?: boolean[]; events?: boolean; addFails?: boolean } = {}) {
  const log: string[] = [], saves = [...(o.saves ?? [true])]
  let answer: (x: EventInfo[]) => void = () => {}, fail: (e: Error) => void = () => {}, stop: () => void = () => {}
  const trip: Trip = { id: 't', name: '', conditions: conditions(), plans: [plan([])], adoptedPlanId: null, events: [], createdAt: '' }
  const done = saveFirst(trip, {
    events: o.events === false ? undefined : () => { log.push('検索'); return new Promise((ok, ng) => { answer = ok; fail = ng }) },
    stopped: new Promise<void>(ok => { stop = ok }),
    save: async t => { const ok = saves.shift(); log.push(`保存${ok ? '' : '失敗'} 見頃${t.events.length}`); if (!ok) throw new Error('空き容量') },
    add: async (id, e) => { log.push(`足す ${id} ${e.length}`); if (o.addFails) throw new Error('空き容量') },
    onSaved: () => log.push('済み'), progress: () => {},
  }).then(() => log.push('終わり'), e => { log.push(`例外 ${e.message}`) })
  return { log, trip, done, answer: (x: EventInfo[]) => answer(x), fail: () => fail(new Error('つながりません')), stop: () => stop() }
}
test('できた案は、見頃の返事を待たずに1回だけ保存し、見頃は後から足す', async () => {
  const x = setup()
  await tick()
  assert.deepEqual(x.log, ['保存 見頃0', '済み', '検索'])
  x.answer(ev); await x.done
  assert.deepEqual(x.log, ['保存 見頃0', '済み', '検索', '足す t 1', '終わり'])
})
test('見頃を待っている間に止めたら、すぐ終わる。もう頼んだ検索の返事は、来たときに足す', async () => {
  const x = setup()
  await tick(); x.stop(); await x.done
  assert.deepEqual(x.log, ['保存 見頃0', '済み', '検索', '終わり'])
  x.answer(ev); await tick()
  assert.deepEqual(x.log.slice(4), ['足す t 1'])
})
test('見頃の検索・後からの保存に失敗しても、見頃が無くても、保存した案で終わる', async () => {
  const a = setup(); await tick(); a.fail(); await a.done
  const b = setup({ addFails: true }); await tick(); b.answer(ev); await b.done
  const c = setup(); await tick(); c.answer([]); await c.done
  const d = setup({ events: false }); await d.done
  assert.deepEqual([a, b, c, d].map(x => x.log.slice(1).join()), ['済み,検索,終わり', '済み,検索,足す t 1,終わり', '済み,検索,終わり', '済み,終わり'])
})
test('先の保存に失敗したら、見頃を入れてもう一度保存する。それも失敗したら、保存し直せるように見頃ごと残す', async () => {
  const a = setup({ saves: [false, true] }); await tick(); a.answer(ev); await a.done
  assert.deepEqual(a.log, ['保存失敗 見頃0', '検索', '保存 見頃1', '済み', '終わり'])
  const c = setup({ saves: [false, true] }); await tick(); c.stop(); await c.done; c.answer(ev); await tick() // 待つのをやめて保存できたあとに、返事が来る
  assert.deepEqual(c.log, ['保存失敗 見頃0', '検索', '保存 見頃0', '済み', '終わり', '足す t 1'])
  const b = setup({ saves: [false, false] }); await tick(); b.answer(ev); await b.done
  assert.deepEqual([b.log.at(-1), b.log.includes('済み'), b.trip.events.length], ['例外 空き容量', false, 1])
})
