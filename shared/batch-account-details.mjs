import { normalizeAccountCost } from "./account-pricing.mjs";
import { patchAccountTags, readAccountTags, writeAccountTags } from "./account-tags.mjs";

// Entries are already parsed and deduplicated by email before costs are split.
export function prepareBatchAccountDetails(entries, { price, tags } = {}, findExisting = () => null) {
  let costs;
  if (price !== undefined) {
    if (!price || !["average", "total"].includes(price.mode)) throw Error("价格方式请选择均价或总价");
    const amount = normalizeAccountCost(price.amount);
    const totalCents = Math.round(amount * 100);
    const average = Math.floor(totalCents / entries.length), remainder = totalCents % entries.length;
    costs = entries.map((_, index) => price.mode === "average" ? amount : (average + (index < remainder ? 1 : 0)) / 100);
  }
  if (tags !== undefined) patchAccountTags(readAccountTags(), tags);
  return entries.map((entry, index) => {
    const next = { ...entry };
    if (costs) next.accountCostCny = costs[index];
    if (tags !== undefined) {
      const existing = findExisting(entry.email);
      const remark = entry.remark ?? existing?.remark ?? "";
      next.remarkTagsOnly = !Object.hasOwn(entry, "remark");
      next.accountTags = patchAccountTags(readAccountTags(remark, existing?.accountTagsCleared), tags);
      next.remark = writeAccountTags(remark, next.accountTags);
    }
    return next;
  });
}
