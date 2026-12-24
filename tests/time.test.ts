import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkOpen } from '../src/lib/hours'
import { addDays, daysBetween, dow, fmtDate, fromMin, jst, toMin } from '../src/lib/time'
import { showTime } from '../src/lib/schedule'
import { bookingLinks, transitLinks } from '../src/lib/transit'

test('時刻と分の変換', () => {
  assert.equal(toMin('09:05'), 545)
  assert.equal(fromMin(545), '09:05')
  assert.equal(fromMin(1470), '24:30')
  assert.equal(fromMin(479.6), '08:00') // 端数の丸めで「07:60」にしない
})
test('日付の足し算と日数（月末・年末・うるう日）', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.deepEqual(daysBetween('2027-02-27', '2027-03-01'), ['2027-02-27', '2027-02-28', '2027-03-01'])
  assert.deepEqual(daysBetween('2027-02-27', '2027-02-27'), ['2027-02-27'])
  assert.equal(dow('2026-12-24'), 4)
  assert.equal(fmtDate('2027-02-06'), '2/6（土）')
})
test('保存してある時点は日本時間で出す（朝は日付も変わる）', () => {
  assert.equal(jst('2026-12-23T22:05:09.000Z'), '2026-12-24 07:05')
  assert.equal(jst('2026-12-31T15:00:00Z'), '2027-01-01 00:00')
})
test('時刻の表示：推定は15分に丸めて「頃」、24時以降は「翌」', () => {
  assert.equal(showTime('09:07', true), '09:00頃')
  assert.equal(showTime('23:53', true), '翌00:00頃')
  assert.equal(showTime('24:20'), '翌00:20')
  assert.equal(showTime('09:07'), '09:07')
  assert.equal(showTime(undefined), '')
})
const p = (d: number, o: number, d2: number, c: number) => ({ open: { day: d, hour: o, minute: 0 }, close: { day: d2, hour: c, minute: 0 } })
test('営業時間：日またぎ・週またぎ・昼休み・定休日・24時間', () => {
  const bar = [p(6, 18, 0, 2)] // 土曜18時〜日曜2時
  assert.equal(checkOpen(bar, 6, toMin('23:30'), toMin('25:00')).ok, true)
  assert.equal(checkOpen(bar, 0, toMin('00:30'), toMin('01:30')).ok, true)
  assert.equal(checkOpen(bar, 6, toMin('23:30'), toMin('26:30')).ok, false)
  const lunch = [p(1, 11, 1, 14), p(1, 17, 1, 21)]
  assert.equal(checkOpen(lunch, 1, toMin('13:30'), toMin('14:30')).reason, '休憩時間にかかる')
  assert.match(checkOpen(lunch, 1, toMin('10:00'), toMin('11:30')).reason!, /開店前/)
  assert.match(checkOpen(lunch, 1, toMin('20:30'), toMin('21:30')).reason!, /21:00まで/)
  assert.equal(checkOpen(lunch, 2, toMin('12:00'), toMin('13:00')).reason, '定休日')
  assert.equal(checkOpen([{ open: { day: 0, hour: 0, minute: 0 } }], 3, 0, 1440).ok, true)
  assert.deepEqual(checkOpen(undefined, 3, 0, 60), { ok: true, unknown: true })
})
test('乗換案内のリンク：24時以降は翌日の日付にする', () => {
  const u = new URL(transitLinks('A', 'B', { lat: 1, lng: 2 }, { lat: 3, lng: 4 }, '2026-12-31', '24:35')[0].url).searchParams
  assert.equal(['y', 'm', 'd', 'hh', 'm1', 'm2', 'type'].map(k => u.get(k)).join(' '), '2027 01 01 00 3 5 1')
})
test('予約サイトのリンク：月をまたぐ泊数', () => {
  assert.match(bookingLinks('宿', '2027-01-31', '2027-02-02', 2)[1].url, /stayYear=2027&stayMonth=1&stayDay=31&stayCount=2&adultNum=2/)
})
