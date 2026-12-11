import React from "react";
import { DEFAULT_TAG_OPTIONS } from "../../shared/account-tags.mjs";

export const emptyBatchDetails = () => ({ priceMode: "average", amount: "", merchant: "", trip: "", validity: "", stopAt: "" });

export function batchDetailsPayload(details) {
  const tags = Object.fromEntries(["merchant", "trip", "validity"].filter(key => details[key].trim()).map(key => [key, details[key].trim()]));
  if (details.validity === "轮转") tags.stopAt = details.stopAt;
  return {
    ...(details.amount.trim() ? { price: { mode: details.priceMode, amount: details.amount } } : {}),
    ...(Object.keys(tags).length ? { tags } : {}),
  };
}

export function BatchAccountDetails({ value, onChange, disabled, options }) {
  const edit = (key, next) => onChange(current => ({ ...current, [key]: next, ...(key === "validity" && next !== "轮转" ? { stopAt: "" } : {}) }));
  return <fieldset className="batch-account-details" disabled={disabled}>
    <legend>统一信息 <span>选填</span></legend>
    <p id="batch-details-note">仅将已填写的信息应用到本批账号，不影响账号备注。</p>
    <div className="batch-details-grid" aria-describedby="batch-details-note">
      <label className="settings-field" htmlFor="batch-price-mode">价格方式
        <select id="batch-price-mode" value={value.priceMode} onChange={event => edit("priceMode", event.target.value)}>
          <option value="average">均价（每个账号）</option><option value="total">总价（全部账号均分）</option>
        </select>
      </label>
      <label className="settings-field" htmlFor="batch-price">{value.priceMode === "total" ? "总价（人民币）" : "均价（人民币）"}
        <input id="batch-price" type="number" min="0" max="1000000000" step="0.01" inputMode="decimal" placeholder="留空不设置价格"
          value={value.amount} onChange={event => edit("amount", event.target.value)} aria-describedby={value.priceMode === "total" ? "batch-price-note" : undefined} />
      </label>
      {value.priceMode === "total" && <p className="batch-price-note" id="batch-price-note">按去重后的账号数均分；不足一分的尾差依次补齐，合计保持总价。</p>}
      <label className="settings-field" htmlFor="batch-merchant">商家
        <input id="batch-merchant" type="text" list="batch-merchants" maxLength={64} placeholder="选择或输入商家" value={value.merchant} onChange={event => edit("merchant", event.target.value)} />
        <datalist id="batch-merchants">{(options?.merchants ?? DEFAULT_TAG_OPTIONS.merchants).map(item => <option key={item} value={item} />)}</datalist>
      </label>
      <label className="settings-field" htmlFor="batch-trip">车次
        <input id="batch-trip" type="text" list="batch-trips" maxLength={64} placeholder="选择或输入车次" value={value.trip} onChange={event => edit("trip", event.target.value)} />
        <datalist id="batch-trips">{(options?.trips ?? DEFAULT_TAG_OPTIONS.trips).map(item => <option key={item} value={item} />)}</datalist>
      </label>
      <label className="settings-field" htmlFor="batch-validity">时效
        <select id="batch-validity" value={value.validity} onChange={event => edit("validity", event.target.value)}>
          <option value="">不统一设置</option>{DEFAULT_TAG_OPTIONS.validities.map(item => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      {value.validity === "轮转" && <label className="settings-field" htmlFor="batch-stop-at">停止时间（北京时间，选填）
        <input id="batch-stop-at" type="datetime-local" step="60" value={value.stopAt} onChange={event => edit("stopAt", event.target.value)} />
      </label>}
    </div>
  </fieldset>;
}
