import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { checkOpen } from '../src/lib/hours'
import { addDays, daysBetween, dow, fmtDate, fmtNights, fmtSpan, fromMin, heldEnd, heldOf, isPast, jst, nightsOf, today, toMin } from '../src/lib/time'
import { showTime } from '../src/lib/schedule'
import { bookingLinks, transitLinks } from '../src/lib/transit'

test('時刻と分の変換', () => {
  assert.equal(toMin('09:05'), 545)
  assert.equal(fromMin(545), '09:05')
  assert.equal(fromMin(1470), '24:30')
  assert.equal(fromMin(479.6), '08:00') // 端数の丸めで「07:60」にしない
})
test('過ぎた出発日：日本時間の日付で見る。きょう出発は過ぎていない。日付が変わる直前と直後', () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-05-01T14:59:59.999Z') }) // 日本時間 5/1 23:59:59
  try {
    assert.equal(today(), '2027-05-01')
    assert.deepEqual(['2027-04-30T23:59', '2027-05-01T07:00', '2027-05-02T00:00', null].map(s => isPast(s)), [true, false, false, false])
    mock.timers.setTime(Date.parse('2027-05-01T15:00:00Z')) // 5/2 0:00
    assert.deepEqual([today(), isPast('2027-05-01T07:00'), isPast('2027-05-02T07:00')], ['2027-05-02', true, false])
    mock.timers.setTime(Date.parse('2027-05-01T22:00:00Z')) // 5/2 7:00（世界標準時ではまだ 5/1）
    assert.equal(isPast('2027-05-01'), true)
    // 年をまたぐ旅（12/31〜1/2）
    mock.timers.setTime(Date.parse('2026-12-31T14:59:00Z'))
    assert.deepEqual([isPast('2026-12-31T07:00'), fmtSpan('2026-12-31T07:00', '2027-01-02T21:00')], [false, '12/31（木）〜2027/1/2（土）'])
    mock.timers.setTime(Date.parse('2026-12-31T15:00:00Z'))
    assert.deepEqual([isPast('2026-12-31T07:00'), fmtSpan('2026-12-31', '2027-01-02')], [true, '2026/12/31（木）〜2027/1/2（土）'])
  } finally { mock.timers.reset() }
})
test('期間と泊数：年は今年と違うときだけ出す。泊数は年末・うるう日・時刻に左右されない', () => {
  assert.equal(fmtSpan('2027-05-01', '2027-05-05', '2027-02-10'), '5/1（土）〜5/5（水）')
  assert.equal(fmtSpan('2027-05-01', '2027-05-05', '2028-02-10'), '2027/5/1（土）〜5/5（水）')
  assert.equal(fmtSpan('2027-05-01', null, '2027-02-10'), '5/1（土）〜未定')
  assert.deepEqual([nightsOf('2026-12-31T07:00', '2027-01-02T21:00'), nightsOf('2028-02-28T21:00', '2028-03-01T07:00'), nightsOf('2027-05-01', '2027-05-01'), nightsOf('2027-05-02', '2027-05-01'), nightsOf('2027-05-01', null)], [2, 2, 0, null, null])
  assert.deepEqual([fmtNights(0), fmtNights(2)], ['日帰り', '2泊3日'])
})
test('過ぎた日付の選び直し：入ってきた日付の泊数を保つ。過ぎていない日付・打っている途中の年では、帰る日を動かさない', () => {
  const h = heldOf('2027-05-01T07:00', '2027-05-05T21:00')
  assert.deepEqual(h, { from: '2027-05-01', nights: 4 })
  assert.equal(heldEnd(h, '2028-12-30', '2028-02-10'), '2029-01-03')
  assert.equal(heldEnd(h, '2027-05-02', '2027-05-01'), undefined) // きょう出発
  assert.equal(heldEnd(h, '2027-05-03', '2027-05-02'), '2027-05-07')
  assert.deepEqual(['', '0002-05-01', '0202-05-01'].map(v => heldEnd(h, v, '2028-02-10')), [undefined, undefined, undefined])
  assert.deepEqual([heldOf(null, '2027-05-05'), heldOf('2027-05-06', '2027-05-05'), heldOf('0020-05-01', '2027-05-05')], [null, null, null])
  assert.equal(heldEnd(null, '2028-05-01', '2028-02-10'), undefined)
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
