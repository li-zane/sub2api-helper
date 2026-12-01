export function qualityPeriods(timeline = [], joinedAt, now = Date.now()) {
  const end = Number(now);
  const events = timeline.filter(event => ['match', 'mismatch'].includes(event.status)
    && Number.isFinite(Date.parse(event.at)) && Date.parse(event.at) <= end)
    .map((event, order) => ({ ...event, time: Date.parse(event.at), order }))
    .sort((a, b) => a.time - b.time || a.order - b.order);
  const joined = Date.parse(joinedAt);
  let from = Number.isFinite(joined) ? Math.min(joined, end) : events[0]?.time;
  if (!Number.isFinite(from)) return [];
  let status = 'unknown';
  const periods = [];
  for (const event of events) {
    if (event.time <= from) { status = event.status; continue; }
    if (event.status === status) continue;
    periods.push({ from: new Date(from).toISOString(), to: event.at, status });
    from = event.time;
    status = event.status;
  }
  periods.push({ from: new Date(from).toISOString(), to: null, status });
  return periods;
}
