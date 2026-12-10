import assert from "node:assert/strict";
import { createSmsBowerClient } from "../src/smsbower.mjs";
import { smsBowerModesFixture } from "./smsbower-modes-fixture.mjs";
const { prices, catalog } = smsBowerModesFixture();
const buys = [];
const client = createSmsBowerClient({ apiKey: "fixture-key", fetchImpl: async url => {
  const u = new URL(url), action = u.searchParams.get("action");
  if (u.searchParams.has("serviceId")) return new Response(JSON.stringify(catalog));
  if (action === "getPricesV3") return new Response(JSON.stringify(u.searchParams.has("country") ? { [u.searchParams.get("country")]: prices[u.searchParams.get("country")] } : prices));
  if (action === "getNumberV2") { buys.push(Object.fromEntries(u.searchParams)); return new Response(JSON.stringify({ activationId: "paid-1", phoneNumber: "12025550123", activationCost: u.searchParams.get("maxPrice") })); }
  throw Error("unexpected fixture request");
} });
const excludedPools = ["dr|73|3243", "dr|73|3253", "dr|73|3328"];
await assert.rejects(client.getNumber("dr", "73", "0.04", "country", { excludedPools }), /没有可用/);
assert.equal(buys.length, 0);
const order = await client.getNumber("dr", "73", "0.04", "country", { excludedPools, allowCountryFallback: true });
assert.equal(order.country, "1001"); assert.equal(order.rank, "gold");
assert.equal(buys[0].country, "1001"); assert(Number(buys[0].maxPrice) <= 0.04);
assert(!buys.some(o => o.country === "12"));
console.log("SMS_COUNTRY_FALLBACK_PASS optional cross-country selection; excluded origin pool; same USD cap; Gold priority; nonvirtual; no purchase before explicit fallback");
