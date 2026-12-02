import assert from 'node:assert/strict';
import './quality-period-samples.mjs';
import { qualityPeriods } from '../web/src/quality-periods.mjs';
const joined = '2026-01-01T00:00:00.000Z';
const events = Array.from({ length: 12 }, (_, i) => ({
  at: new Date(Date.UTC(2026, 0, i + 2)).toISOString(), status: i % 2 ? 'mismatch' : 'match',
}));
const now = Date.UTC(2026, 1, 1);
const periods = qualityPeriods(events, joined, now);
assert.equal(periods.length, 13);
assert.deepEqual(periods[0], { from: joined, to: events[0].at, status: 'unknown' });
assert.equal(periods.at(-1).status, 'mismatch');
assert.equal(periods.at(-1).to, null);
assert.deepEqual(qualityPeriods([...events, { at: '2026-01-20', status: 'error' }], joined, now), periods);
assert.deepEqual(qualityPeriods([], joined, now), [{ from: joined, to: null, status: 'unknown' }]);
assert.deepEqual(qualityPeriods([], null, now), []);
assert.deepEqual(qualityPeriods([...events].reverse(), joined, now), periods);
assert.equal(qualityPeriods([{ at: joined, status: 'match' }, { at: joined, status: 'mismatch' }], joined, now).length, 1);
assert.equal(qualityPeriods(events, events[3].at, now)[0].status, 'mismatch');
console.log('QUALITY_PERIODS_PASS complete history; unknown before first observation; errors preserve state; ordered intervals; same-time transition');
