const iso = at => new Date(at).toISOString();
const states = new Set(['match', 'mismatch', 'unknown', 'error']);

// Times are observation boundaries, never inferred from an account's creation
// date. Older pair-only history remains available without invented intervals.
export class ProxyTimeline {
  constructor(db) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS proxy_account_labels(pool TEXT, account TEXT, email TEXT NOT NULL, PRIMARY KEY(pool,account));
      CREATE TABLE IF NOT EXISTS proxy_timeline_coverage(pool TEXT, ip TEXT, since INTEGER NOT NULL, through INTEGER NOT NULL, PRIMARY KEY(pool,ip));
      CREATE TABLE IF NOT EXISTS proxy_binding_periods(
        id INTEGER PRIMARY KEY, pool TEXT NOT NULL, ref TEXT NOT NULL, email TEXT NOT NULL,
        ip TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS proxy_binding_current ON proxy_binding_periods(pool,ref) WHERE end IS NULL;
      CREATE INDEX IF NOT EXISTS proxy_binding_ip ON proxy_binding_periods(pool,ip,start);
      CREATE TABLE IF NOT EXISTS proxy_quality_events(
        pool TEXT, ip TEXT, email TEXT, round TEXT, at INTEGER NOT NULL, status TEXT NOT NULL, method TEXT,
        PRIMARY KEY(pool,ip,email,round)
      );
      CREATE INDEX IF NOT EXISTS proxy_quality_ip ON proxy_quality_events(pool,ip,at);
      CREATE INDEX IF NOT EXISTS proxy_quality_account ON proxy_quality_events(pool,ip,email,at);
    `);
  }

  remember(pool, account, email) {
    if (email) this.db.prepare('INSERT OR REPLACE INTO proxy_account_labels VALUES(?,?,?)').run(pool, account, email.toLowerCase());
  }

  observe(pool, rows, at, localBindings, ips) {
    // An active-only catalog can omit a bound, disabled proxy. It provides no
    // evidence that the account became unbound or that an exit is unused.
    if ([...rows,...localBindings].some(row => row.bindingUnknown)) return;
    const previous = this.db.prepare('SELECT * FROM proxy_binding_periods WHERE pool=? AND end IS NULL').all(pool);
    const old = new Map(previous.map(row => [row.ref, row]));
    const refs = [
      ...rows.filter(row => row.ip).map(row => ({ ref: `remote:${row.id}`, ip: row.ip, email: row.email || `号池账号 #${row.id}` })),
      ...localBindings.filter(row => row.ip && row.ref).map(row => ({ ...row, ref: `local:${row.ref}` })),
    ];
    const close = this.db.prepare('UPDATE proxy_binding_periods SET end=? WHERE id=?');
    const open = this.db.prepare('INSERT INTO proxy_binding_periods(pool,ref,email,ip,start) VALUES(?,?,?,?,?)');
    const coverage = this.db.prepare(`INSERT INTO proxy_timeline_coverage VALUES(?,?,?,?)
      ON CONFLICT(pool,ip) DO UPDATE SET through=MAX(through,excluded.through)`);
    for (const row of refs) {
      const email = row.email.toLowerCase(), before = old.get(row.ref);
      old.delete(row.ref);
      if (before?.ip === row.ip && before.email === email) continue;
      if (before) close.run(at, before.id);
      open.run(pool, row.ref, email, row.ip, at);
    }
    for (const row of old.values()) close.run(at, row.id);
    for (const ip of new Set([...ips, ...previous.map(row => row.ip), ...refs.map(row => row.ip)])) {
      if (ip) coverage.run(pool, ip, at, at);
    }
  }

  recordQuality(email, round) {
    const at = Date.parse(round.checkedAt);
    if (!round.backend || !round.id || !Number.isFinite(at)) return;
    const insert = this.db.prepare('INSERT OR IGNORE INTO proxy_quality_events VALUES(?,?,?,?,?,?,?)');
    for (const route of round.proxyResults || []) {
      if (!route.ipAddress || !states.has(route.status)) continue;
      insert.run(round.backend, route.ipAddress, email.toLowerCase(), `${round.id}:${route.accountId}`, at, route.status, round.method || null);
    }
  }

  history(pool, ip, { from, to, offset = 0, account = '' } = {}) {
    const coverage = this.db.prepare('SELECT since,through FROM proxy_timeline_coverage WHERE pool=? AND ip=?').get(pool, ip);
    const end = Math.min(to ?? Date.now(), coverage?.through ?? Date.now());
    const start = Math.max(from ?? end - 30 * 86400000, coverage?.since ?? end);
    const accounts = this.db.prepare(`SELECT h.account AS key,l.email,h.last_request AS lastRequest,
      EXISTS(SELECT 1 FROM proxy_binding_periods b WHERE b.pool=h.pool AND b.ip=h.ip AND b.email=l.email AND b.end IS NULL) AS current
      FROM proxy_account_history h LEFT JOIN proxy_account_labels l ON l.pool=h.pool AND l.account=h.account
      WHERE h.pool=? AND h.ip=? ORDER BY current DESC,h.last_request DESC,h.account LIMIT 51 OFFSET ?`).all(pool, ip, offset);
    const total = this.db.prepare('SELECT COUNT(*) AS n FROM proxy_account_history WHERE pool=? AND ip=?').get(pool, ip).n;
    const rawBindings = this.db.prepare(`SELECT email,start,end FROM proxy_binding_periods
      WHERE pool=? AND ip=? AND start<=? AND (end IS NULL OR end>=?) ORDER BY start LIMIT 5001`).all(pool, ip, end, start);
    const bindings = [];
    for (const row of rawBindings.sort((a,b) => a.email.localeCompare(b.email) || a.start-b.start)) {
      const last = bindings.at(-1);
      if (last?.email === row.email && (last.end == null || row.start <= last.end)) {
        last.end = last.end == null || row.end == null ? null : Math.max(last.end, row.end);
      } else bindings.push({ ...row });
    }
    const events = [];
    const changes = this.db.prepare(`SELECT email,at,status,round FROM (
      SELECT email,at,status,round,LAG(status) OVER(ORDER BY at,round) AS previous FROM proxy_quality_events
      WHERE pool=? AND ip=? AND email=? AND at>=? AND at<=?
    ) WHERE previous IS NULL OR previous<>status ORDER BY at LIMIT ?`);
    const prior = this.db.prepare(`SELECT email,at,status,round FROM proxy_quality_events
      WHERE pool=? AND ip=? AND email=? AND at>=? AND at<? ORDER BY at DESC,round DESC LIMIT 1`);
    for (const binding of bindings) {
      if (events.length > 5000) break;
      const begin = Math.max(start,binding.start), stop = Math.min(end,binding.end ?? end);
      const before = prior.get(pool,ip,binding.email,binding.start,begin);
      if (before) events.push(before);
      events.push(...changes.all(pool,ip,binding.email,begin,stop,5001-events.length));
    }
    events.sort((a,b)=>b.at-a.at || b.round.localeCompare(a.round));
    const truncated = rawBindings.length > 5000 || events.length > 5000;
    // Refuse to project partial data into apparently unoccupied/healthy periods.
    const periods = [];
    if (coverage && start <= end && !truncated) {
      const lastByEmail = new Map();
      const append = (email,status,from,to) => {
        if (to <= from) return;
        const last = lastByEmail.get(email);
        if (last?.status === status && last.end === from) last.end = to;
        else { const next = {email,status,start:from,end:to}; periods.push(next); lastByEmail.set(email,next); }
      };
      const byEmail = new Map();
      for (const event of [...events].reverse()) {
        if (!byEmail.has(event.email)) byEmail.set(event.email,[]);
        byEmail.get(event.email).push(event);
      }
      for (const binding of bindings) {
        const begin = Math.max(start,binding.start), stop = Math.min(end,binding.end ?? end);
        let cursor = begin, status = 'pending';
        for (const event of byEmail.get(binding.email) || []) {
          if (event.at < binding.start || event.at > stop) continue;
          if (event.at > begin) { append(binding.email,status,cursor,event.at); cursor = event.at; }
          status = event.status;
        }
        append(binding.email,status,cursor,stop);
      }
      let cursor = start;
      for (const binding of [...bindings].sort((a,b)=>a.start-b.start)) {
        append(null,'unused',cursor,Math.min(end,binding.start));
        cursor = Math.max(cursor,Math.min(end,binding.end ?? end));
      }
      append(null,'unused',cursor,end);
    }
    return {
      ipAddress: ip, recordedSince: coverage ? iso(coverage.since) : null, observedThrough: coverage ? iso(coverage.through) : null,
      from: iso(start), to: iso(end), totalAccounts: total, nextOffset: accounts.length > 50 ? offset + 50 : null,
      accounts: accounts.slice(0,50).map(row => ({ key: row.key, email: row.email || null, current: Boolean(row.current), lastRequestAt: row.lastRequest == null ? null : iso(row.lastRequest) })),
      truncated, periods: periods.filter(row => !account || row.email === account).sort((a,b) => b.start-a.start || String(a.email).localeCompare(String(b.email)))
        .map(row => ({ email: row.email, status: row.status, from: iso(row.start), to: iso(row.end) })),
    };
  }
}
