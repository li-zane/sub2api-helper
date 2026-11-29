// Only proven request/route observations count as use. A new binding alone does
// not move the clock. Overlapping bindings form one continuous IP use episode.
export class ProxyReuseActivity {
  constructor(db) {
    this.last = db.prepare(`SELECT MAX(at) AS at FROM (
      SELECT MAX(last_request) AS at FROM proxy_account_history WHERE pool=? AND ip=?
      UNION ALL SELECT MAX(at) FROM proxy_quality_events WHERE pool=? AND ip=?
    )`);
    this.periods = db.prepare(`SELECT start,end FROM proxy_binding_periods WHERE pool=? AND ip=? AND start<=? ORDER BY start DESC`);
    this.bad = db.prepare(`SELECT 1 FROM proxy_quality_events WHERE pool=? AND ip=? AND status='mismatch' AND at>=? AND at<=? LIMIT 1`);
  }

  read(pool, ip) {
    const at = this.last.get(pool, ip, pool, ip)?.at;
    if (at == null) return { lastUsedAt: null, degraded: false };
    // Walk backwards only through the episode containing the latest request.
    // An old degraded episode must never penalize a later healthy one.
    let start = at;
    for (const period of this.periods.iterate(pool, ip, at)) {
      if (period.end != null && period.end < start) continue;
      start = Math.min(start, period.start);
    }
    return { lastUsedAt: new Date(at).toISOString(), degraded: Boolean(this.bad.get(pool, ip, start, at)) };
  }
}
