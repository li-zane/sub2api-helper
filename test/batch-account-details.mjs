import assert from "node:assert/strict";
import { prepareBatchAccountDetails } from "../shared/batch-account-details.mjs";

const entries = [
  { email: "first@example.test", remark: "每号备注" },
  { email: "second@example.test" },
  { email: "third@example.test" },
];
const split = prepareBatchAccountDetails(entries, { price: { mode: "total", amount: "10.01" } });
assert.deepEqual(split.map(entry => entry.accountCostCny), [3.34, 3.34, 3.33]);
assert.equal(split.reduce((total, entry) => total + Math.round(entry.accountCostCny * 100), 0), 1001);
assert.deepEqual(prepareBatchAccountDetails(entries, { price: { mode: "average", amount: "8.25" } }).map(entry => entry.accountCostCny), [8.25, 8.25, 8.25]);

const tags = { merchant: "批量商家", trip: "晚班车", validity: "轮转", stopAt: "2026-12-11T09:30" };
const existing = { remark: "已有备注 [商家] 旧商家。" };
const applied = prepareBatchAccountDetails(entries, { tags }, email => email === entries[0].email ? existing : null);
assert.equal(applied[0].remark, "每号备注 [商家] 批量商家, [车次] 晚班车, [时效] 轮转, [停止时间] 2026-12-11 09:30。");
assert.equal(applied[1].remark, "[商家] 批量商家, [车次] 晚班车, [时效] 轮转, [停止时间] 2026-12-11 09:30。");
assert.equal(applied[2].accountCostCny, undefined, "omitted prices leave account costs unchanged");

for (const [price, message] of [
  [{ mode: "mystery", amount: 1 }, /均价或总价/],
  [{ mode: "total", amount: "0.001" }, /最多 2 位小数/],
  [{ mode: "average", amount: -1 }, /非负数字/],
]) assert.throws(() => prepareBatchAccountDetails(entries, { price }), message);
assert.throws(() => prepareBatchAccountDetails(entries, { tags: { validity: "invalid" } }), /长效或轮转/);
assert.throws(() => prepareBatchAccountDetails(entries, { tags: { merchant: "[invalid]" } }), /避开方括号/);
console.log("BATCH_ACCOUNT_DETAILS_PASS duplicate-resolved inputs; exact-cent total allocation; average per account; optional costs; preserved notes; canonical tags; invalid inputs rejected");
