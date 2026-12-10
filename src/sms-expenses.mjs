import { smsOrderCost } from "./sms-order-cost.mjs";

export const DEFAULT_SMS_USD_CNY_RATE = 7.2;
export function normalizeSmsExchangeRate(value = DEFAULT_SMS_USD_CNY_RATE) {
  if (!["number", "string"].includes(typeof value) || !/^\d+(?:\.\d{1,6})?$/.test(String(value)) || !Number.isFinite(Number(value)) || Number(value) <= 0 || Number(value) > 1000) throw Error("接码美元兑人民币汇率必须大于 0、不超过 1000，最多 6 位小数");
  return Number(value);
}
function decimal(value) {
  const [whole, fraction = ""] = String(value).split(".");
  return { units: BigInt(whole + fraction), scale: 10n ** BigInt(fraction.length) };
}
export function smsCostCents(amount, rate) {
  const a = decimal(amount), r = decimal(rate), denominator = a.scale * r.scale;
  const cents = (a.units * r.units * 100n + denominator / 2n) / denominator;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("接码成本超出可记录范围");
  return Number(cents);
}
export class SmsExpenses {
  constructor(book, changed) { this.book = book; this.changed = changed; }
  open() {
    this.book.db.exec(`CREATE TABLE IF NOT EXISTS sms_expenses(provider TEXT NOT NULL,order_id TEXT NOT NULL,account TEXT NOT NULL,job_id TEXT,amount TEXT,currency TEXT,rate TEXT,status TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(provider,order_id)); CREATE INDEX IF NOT EXISTS sms_expenses_account_status ON sms_expenses(account,status);`);
  }
  track(job, provider, order, usdRate, at = new Date().toISOString()) {
    if (!order?.requestId) return;
    const cost = order.cost && smsOrderCost(order.cost.amount, order.cost.currency);
    this.book.db.prepare("INSERT OR IGNORE INTO sms_expenses VALUES(?,?,?,?,?,?,?,?,?)").run(provider, String(order.requestId), job.email.toLowerCase(), job.id, cost?.amount || null, cost?.currency || null, String(normalizeSmsExchangeRate(usdRate)), "pending", at);
  }
  settle(provider, orderId, status, settledAt = new Date(this.book.now()).toISOString()) {
    if (!["charged", "refunded"].includes(status)) return;
    const row = this.book.db.prepare("SELECT * FROM sms_expenses WHERE provider=? AND order_id=?").get(provider, String(orderId));
    if (!row || row.status === status || row.status === "refunded") return;
    this.book.db.exec("BEGIN");
    try {
      this.book.db.prepare("UPDATE sms_expenses SET status=? WHERE provider=? AND order_id=?").run(status, provider, String(orderId));
      const key = provider + ":" + orderId;
      if (status === "charged" && row.amount && ["USD", "CNY"].includes(row.currency)) this.book.expense("sms", key, settledAt, smsCostCents(row.amount, row.currency === "USD" ? row.rate : 1));
      if (status === "refunded") {
        const paid = this.book.db.prepare("SELECT day,cents FROM expenses WHERE kind='sms' AND entity=?").get(key);
        if (paid?.day === this.book.today()) this.book.db.prepare("DELETE FROM expenses WHERE kind='sms' AND entity=?").run(key);
        else if (paid) this.book.expense("sms-refund", key, new Date(this.book.now()).toISOString(), -paid.cents);
      }
      this.book.db.exec("COMMIT");
    } catch (error) { this.book.db.exec("ROLLBACK"); throw error; }
    this.changed?.(row.account);
  }
  rows(email) { return this.book.db.prepare("SELECT * FROM sms_expenses WHERE account=? AND status='charged' ORDER BY at,provider,order_id").all(email.toLowerCase()); }
  total(email) { return this.rows(email).reduce((sum, r) => sum + (r.amount && ["USD", "CNY"].includes(r.currency) ? smsCostCents(r.amount, r.currency === "USD" ? r.rate : 1) : 0), 0) / 100; }
  remark(email, value = "") {
    const original = value.replace(/\n?\[接码固定成本\][\s\S]*?\[\/接码固定成本\]/g, "");
    const rows = this.rows(email);
    if (!rows.length) return original;
    const items = rows.slice(-10).map(r => `${r.provider} 订单 ${r.order_id}：${r.amount || "金额待核对"} ${r.currency || "币种待核对"}${r.currency === "USD" && r.amount ? ` × ${r.rate} = ¥${(smsCostCents(r.amount, r.rate) / 100).toFixed(2)}` : ""}`);
    if (rows.length > 10) items.unshift(`共 ${rows.length} 笔已扣费订单，以下为最近 10 笔；完整明细保存在接码日志与账本。`);
    return `${original}${original ? "\n" : ""}[接码固定成本] 合计 ¥${this.total(email).toFixed(2)}（平台已扣费，不可手动扣除）\n${items.join("\n")}\n[/接码固定成本]`;
  }
}
