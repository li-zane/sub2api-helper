export function smsOrderCost(amount, currency) {
  const text = typeof amount === "number" && Number.isFinite(amount)
    ? amount.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 12 })
    : typeof amount === "string" ? amount.trim() : "";
  if (!/^\d{1,12}(?:\.\d{1,12})?$/.test(text)) return null;
  const currencies = { 840: "USD", 978: "EUR", 643: "RUB", 156: "CNY", 826: "GBP", 392: "JPY" };
  const unit = String(currency ?? "").trim().toUpperCase();
  return { amount: text, currency: currencies[unit] || (/^[A-Z]{3}$|^\d{3}$/.test(unit) ? unit : null) };
}

export function smsOrderLog(provider, order, { maxPrice = "", late = false, invalid = false } = {}) {
  const safe = value => String(value ?? "").replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 120);
  const cost = order.cost && smsOrderCost(order.cost.amount, order.cost.currency);
  return `[sms-order] ${invalid ? "取号响应异常，已保留订单待取消" : late ? "任务结束后取号返回" : "取号成功"}；平台 ${safe(provider)}${order.rank && order.providerId ? `；等级 ${safe(order.rank)}；供应商 ${safe(order.providerId)}` : ""}；订单 ${safe(order.requestId) || "手动号码"}；国家 ${order.country ? `${safe(order.countryName) || "未知"}（ID ${safe(order.country)}）` : "未知（平台未返回）"}；手机号 ${safe(order.number)}；金额 ${cost ? `${cost.amount} ${cost.currency || "（币种未返回，按平台订单计价）"}` : "未知（平台未返回订单金额）"}${maxPrice ? `；价格上限 ${safe(maxPrice)}（非实际金额）` : ""}。\n`;
}

export function smsSelectionLog(event, previous) {
  const safe = value => String(value ?? "未知").replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 120);
  if (event.type === "plan") return `[sms-select] ${event.mode === "global" ? "不限国家候选" : "指定国家候选"}：${event.count} 个供应商报价，${event.countryCount} 个国家；Gold ${event.byRank.gold} / Silver ${event.byRank.silver} / Bronze ${event.byRank.bronze}；本轮失败池后置 ${event.deferredCount || 0} 个；其余按近期验证质量、等级、价格、库存排序。\n`;
  const route = `国家 ${safe(event.countryName)}（ID ${safe(event.country)}）；等级 ${safe(event.rank)}；供应商 ${safe(event.providerId)}`;
  if (event.type === "no_stock") return `[sms-select] ${route}；返回 NO_NUMBERS，继续下一合格候选。\n`;
  const changed = previous ? [previous.country !== event.country ? "国家切换" : "同国家", previous.rank !== event.rank ? "等级切换" : "同等级", previous.providerId !== event.providerId ? "供应商切换" : "同供应商"].join("，") : "首次选择";
  return `[sms-select] 尝试候选 ${event.index}/${event.count}；${route}；报价 ${safe(event.price)} USD；${changed}；${event.deferred ? "未失败候选已尝试或不可用，按失败先后重试" : "优先本轮未失败号池"}。\n`;
}
