import assert from 'node:assert/strict'
import { test } from 'node:test'
import { land } from '../src/lib/nav'

test('戻る・進むで出す画面：出せない画面は飛ばし、無ければ最初の画面（戻る）か今の画面（進む）', () => {
  const s = ['一覧', '条件1', '条件2', '作成', '予定'], ok = (...ng: string[]) => (v: string) => !ng.includes(v)
  assert.equal(land(s, 4, 3, ok()), 3)
  assert.equal(land(s, 4, 3, ok('作成', '条件1', '条件2')), 0)
  assert.equal(land(s, 4, 3, () => false), 0) // 最初の画面は、いつでも出せる
  assert.equal(land(s, 0, 1, ok('作成', '条件1', '条件2')), 4)
  assert.equal(land(s, 2, 3, ok('作成', '予定')), 2)
  assert.equal(land(s.slice(0, 1), 0, 2, ok()), 0) // 読み込み直したあとの「進む」（中身はもう無い）
  assert.equal(land(s, 3, 2, (v, back) => (back ? v === '一覧' : true)), 0)
})
