const confirmed = status => status === 'match' || status === 'mismatch';
const iso = time => new Date(time).toISOString();

export function qualityPeriods(timeline = [], joinedAt, now = Date.now()) {
  const end = Number(now);
  const events = timeline.filter(event => confirmed(event.status)
    && Number.isFinite(Date.parse(event.at)) && Date.parse(event.at) <= end)
    .map((event, order) => ({ ...event, time: Date.parse(event.at), order }))
    .sort((a, b) => a.time - b.time || a.order - b.order);
  // A timestamp has one final observed state, including tied observations.
  const boundaries = [];
  for (const event of events) {
    if (boundaries.at(-1)?.time === event.time) boundaries[boundaries.length - 1] = event;
    else boundaries.push(event);
  }
  const joined = Date.parse(joinedAt);
  let from = Number.isFinite(joined) ? Math.min(joined, end) : boundaries[0]?.time;
  if (!Number.isFinite(from)) return [];
  let status = 'unknown';
  const periods = [];
  for (const event of boundaries) {
    if (event.time <= from) { status = event.status; continue; }
    if (event.status === status) continue;
    periods.push({ from: iso(from), to: iso(event.time), status });
    from = event.time;
    status = event.status;
  }
  periods.push({ from: iso(from), to: null, status });
  return periods;
}

// Input is ordered by observation time and durable insertion order. Retain
// only the first/last two samples per interval, even for very large histories.
export function summarizeQualityPeriods(observations, joinedAt, now = Date.now()) {
  const end = Number(now), joined = Date.parse(joinedAt), periods = [];
  const start = Number.isFinite(joined) ? Math.min(joined, end) : null;
  const group = (from, status = 'unknown') => ({ from, status, count: 0, head: [], tail: [] });
  let current = start === null ? null : group(start), bucket = null;
  const append = (target, source) => {
    target.head = [...target.head, ...source.head].slice(0, 2);
    target.tail = [...target.tail, ...source.tail].slice(-2);
    target.count += source.count;
  };
  const finish = to => {
    const records = [...new Map([...current.head, ...current.tail].map(record => [record.id, record])).values()];
    periods.push({ from: iso(current.from), to: to === null ? null : iso(to), status: current.status,
      records, totalChecks: current.count, omittedCount: Math.max(0, current.count - records.length) });
  };
  const flush = () => {
    if (!bucket) return;
    current ??= group(bucket.from);
    if (bucket.from < current.from) {
      if (confirmed(bucket.status)) current.status = bucket.status;
      return;
    }
    if (confirmed(bucket.status) && bucket.status !== current.status) {
      if (bucket.from > current.from) { finish(bucket.from); current = group(bucket.from, bucket.status); }
      else current.status = bucket.status;
    }
    append(current, bucket);
  };
  for (const observation of observations) {
    const time = Date.parse(observation.at);
    if (!Number.isFinite(time) || time > end) continue;
    if (bucket?.from !== time) { flush(); bucket = group(time); }
    if (confirmed(observation.status)) bucket.status = observation.status;
    if (bucket.head.length < 2) bucket.head.push(observation);
    bucket.tail = [...bucket.tail, observation].slice(-2);
    bucket.count++;
  }
  flush();
  if (current) finish(null);
  return periods;
}

export function formatQualityDuration(from, to, now = Date.now()) {
  const elapsed = (to ? Date.parse(to) : Number(now)) - Date.parse(from);
  if (!Number.isFinite(elapsed)) return '时长未知';
  const minutes = Math.max(0, Math.floor(elapsed / 60_000));
  if (!minutes) return '不足 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60), remainder = minutes % 60;
  return `${hours} 小时${remainder ? ` ${remainder} 分钟` : ''}`;
}
