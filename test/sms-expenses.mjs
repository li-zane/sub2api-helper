import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OperationsBook } from "../src/operations-book.mjs";
import { SmsExpenses, smsCostCents, normalizeSmsExchangeRate } from "../src/sms-expenses.mjs";
import { SmsCancellations } from "../src/sms-cancellations.mjs";
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sms-expenses-"));
const book = new OperationsBook(path.join(dir, "book.sqlite")); book.open();
const expenses = new SmsExpenses(book); expenses.open();
const job = { id: "fixture", email: "cost@example.test" };
try {
  assert.equal(smsCostCents("0.004", "7.2"), 3);
  assert.equal(smsCostCents("0.065", "7"), 46);
  for (const value of [0, -1, null, false, "", Infinity, "NaN", "1.0000001"]) assert.throws(() => normalizeSmsExchangeRate(value));
  expenses.track(job, "smsbower", { requestId: "1", cost: { amount: "0.1", currency: "USD" } }, 7.2);
  assert.equal(expenses.total(job.email), 0, "reserved funds are not yet a settled charge");
  expenses.settle("smsbower", "1", "charged");
  expenses.settle("smsbower", "1", "charged");
  expenses.track(job, "smsbower", { requestId: "1", cost: { amount: "100", currency: "USD" } }, 100);
  assert.equal(expenses.total(job.email), 0.72, "same order is immutable and counted once at original rate");
  assert.match(expenses.remark(job.email, "user note"), /0\.1 USD × 7\.2 = ¥0\.72/);
  assert.equal(expenses.remark(job.email, expenses.remark(job.email, "user note")), expenses.remark(job.email, "user note"));
  expenses.track(job, "smsbower", { requestId: "2", cost: { amount: "0.1", currency: "USD" } }, 8);
  expenses.settle("smsbower", "2", "charged"); assert.equal(expenses.total(job.email), 1.52);
  expenses.settle("smsbower", "1", "refunded"); assert.equal(expenses.total(job.email), 0.8);
  expenses.settle("smsbower", "1", "charged"); assert.equal(expenses.total(job.email), 0.8, "late duplicate delivery cannot undo confirmed refund");
  assert.equal(book.db.prepare("SELECT SUM(cents) AS cost FROM expenses WHERE kind='sms'").get().cost, 80);
  assert.equal(book.ledger().costCents, 80, "SMS costs must appear in the financial total");
  assert.equal(book.ledger().accountCostCents, 80);
  book.close(); book.open(); expenses.open(); assert.equal(expenses.total(job.email), 0.8);
  expenses.track(job, "luban", { requestId: "3", cost: { amount: "1.25", currency: "CNY" } }, 8);
  expenses.settle("luban", "3", "charged"); assert.equal(expenses.total(job.email), 2.05);
  expenses.track(job, "custom", { requestId: "unknown" }, 8); expenses.settle("custom", "unknown", "charged");
  assert.match(expenses.remark(job.email), /金额待核对/);
  const oldDay = book.today(), beforeRefund = book.daySummary(oldDay).costCents;
  book.now = () => Date.now() + 24 * 60 * 60_000;
  expenses.settle("smsbower", "2", "refunded");
  assert.equal(book.daySummary(oldDay).costCents, beforeRefund, "later refund preserves historical daily accounting");
  assert.equal(book.ledger().costCents, -80, "later refund is a current-day credit");
  expenses.track(job, "smsbower", { requestId: "received-rejected", cost: { amount: "0.1", currency: "USD" } }, 7.2);
  const cancellations = new SmsCancellations({ filePath: path.join(dir, "cancel.json"), getClient: () => null,
    onEvent: (record, success, receipt) => { if (success && receipt?.charged) expenses.settle(record.providerId, record.requestId, "charged"); } });
  await cancellations.cancel({ jobId: job.id, providerId: "smsbower", requestId: "received-rejected" }, {
    release: async () => { throw Object.assign(Error("platform cannot cancel a received SMS"), { code: "CANT_CANCEL" }); },
    getSms: async () => ({ status: "received", code: "123456" }),
  });
  assert.equal(cancellations.count(job.id), 0, "already received order must leave the futile cancellation loop");
  assert.equal(expenses.rows(job.email).filter(r => r.order_id === "received-rejected").length, 1);
  await cancellations.stop();
  console.log("SMS_EXPENSES_PASS decimal cents; only settled charges; refund reversal; immutable rate; order dedupe; restart; CNY; unknown amounts; managed notes");
} finally { book.close(); await fs.rm(dir, { recursive: true, force: true }); }
