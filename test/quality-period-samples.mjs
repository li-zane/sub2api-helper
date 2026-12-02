import assert from 'node:assert/strict';
import { qualityPeriods, summarizeQualityPeriods, formatQualityDuration } from '../shared/quality-periods.mjs';
import { OperationsBook } from '../src/operations-book.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const start = Date.parse('2026-11-01T00:00:00Z'), at = hours => new Date(start + hours * 3_600_000).toISOString();
const now = start + 30 * 3_600_000;
const rows = Array.from({ length: 10 }, (_, i) => ({ id: `match-${i}`, at: at(i + 1), status: i === 4 ? 'error' : 'match' }));
rows.push(...Array.from({ length: 5 }, (_, i) => ({ id: `bad-${i}`, at: at(i + 11), status: i === 3 ? 'unknown' : 'mismatch' })));
rows.push(...Array.from({ length: 3 }, (_, i) => ({ id: `recovered-${i}`, at: at(i + 16), status: 'match' })));
const periods = summarizeQualityPeriods(rows, at(0), now);
assert.deepEqual(periods.map(p => p.status), ['unknown', 'match', 'mismatch', 'match']);
assert.deepEqual(periods.map(p => p.records.map(r => r.id)), [[], ['match-0', 'match-1', 'match-8', 'match-9'], ['bad-0', 'bad-1', 'bad-3', 'bad-4'], ['recovered-0', 'recovered-1', 'recovered-2']]);
assert.deepEqual(periods.map(p => p.totalChecks), [0, 10, 5, 3]);
assert.deepEqual(periods.map(p => p.omittedCount), [0, 6, 1, 0]);
assert.deepEqual(periods.map(({ from, to, status }) => ({ from, to, status })), qualityPeriods(rows, at(0), now));
for (const count of [0, 1, 2, 3, 4, 5]) {
  const samples = rows.slice(0, count);
  const p = summarizeQualityPeriods(samples, at(1), now)[0];
  assert.equal(p.records.length, Math.min(count, 4));
  assert.equal(p.omittedCount, Math.max(0, count - 4));
  assert.equal(new Set(p.records.map(r => r.id)).size, p.records.length);
}
const clipped = summarizeQualityPeriods(rows, at(13.5), now);
assert.equal(clipped[0].from, at(13.5)); assert.equal(clipped[0].status, 'mismatch');
assert.deepEqual(clipped[0].records.map(r => r.id), ['bad-3', 'bad-4'], 'inconclusive samples inherit the state before join without inventing a recovery');
const tied = [{ id: 'a', at: at(1), status: 'match' }, { id: 'b', at: at(2), status: 'mismatch' },
  { id: 'c', at: at(2), status: 'match' }, { id: 'd', at: at(2), status: 'error' }];
assert.equal(summarizeQualityPeriods(tied, at(1), now).length, 1);
assert.equal(qualityPeriods(tied, at(1), now).length, 1, 'same-time flips must not fabricate a zero-duration interval');
assert.equal(summarizeQualityPeriods([{ id: 'error', at: at(2), status: 'error' }], at(0), now)[0].status, 'unknown');
assert.deepEqual(summarizeQualityPeriods([...rows, { id: 'future', at: at(50), status: 'mismatch' }], at(0), now), periods);
assert.deepEqual(summarizeQualityPeriods([], null, now), []);
assert.equal(formatQualityDuration(at(0), at(10)), '10 小时');
assert.equal(formatQualityDuration(at(0), at(1.5)), '1 小时 30 分钟');
assert.equal(formatQualityDuration(at(0), at(0.5)), '30 分钟');
assert.equal(formatQualityDuration(at(0), at(0.001)), '不足 1 分钟');
assert.equal(formatQualityDuration(at(20), null, now), '10 小时');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-samples-'));
const file = path.join(folder, 'history.sqlite');
let book = new OperationsBook(file, () => now);
try {
  book.open();
  for (const r of rows) book.recordQuality('sample@example.test', r.at, r.status, { id: r.id, method: 'candy', source: 'scheduled' });
  const read = () => book.qualityPeriods('SAMPLE@example.test', at(0));
  const before = read();
  assert.deepEqual(before.periods.map(p => p.totalChecks), [0, 10, 5, 3]);
  assert.equal(book.quality('sample@example.test', at(0)).joinedAt, at(0));
  book.close(); book = new OperationsBook(file, () => now); book.open();
  assert.deepEqual(read(), before, 'restart changed compact samples');
  book.recordQuality('sample@example.test', at(19), 'match', { id: 'new-tail' });
  assert.equal(read().periods.at(-1).records.at(-1).id, 'new-tail');
  assert.equal(book.qualityPeriods('other@example.test', at(0)).periods[0].totalChecks, 0);
  book.db.exec('BEGIN');
  const insert = book.db.prepare('INSERT INTO quality_observations VALUES(?,?,?,?,?,?)');
  for (let i = 0; i < 10000; i++) insert.run('dense@example.test', String(i), new Date(start + i * 1000).toISOString(), 'match', null, null);
  book.db.exec('COMMIT');
  const dense = book.qualityPeriods('dense@example.test', at(0));
  assert.equal(dense.periods.length, 1); assert.equal(dense.periods[0].totalChecks, 10000);
  assert.deepEqual(dense.periods[0].records.map(r => r.id), ['0', '1', '9998', '9999']);
  assert.equal(dense.periods[0].omittedCount, 9996);
  assert(JSON.stringify(dense).length < 1500, 'dense interval returned the entire observation history');
} finally { book.close(); fs.rmSync(folder, { recursive: true, force: true }); }
console.log('QUALITY_SAMPLES_PASS first/last two; no duplicate short intervals; complete counts; inconclusive retains state; tied timestamps; join clipping; duration; restart; live tail; 10000 samples bounded');
