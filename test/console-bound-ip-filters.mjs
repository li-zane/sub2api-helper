import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createConsoleApp } from "../src/console-app.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "helper-bound-filter-"));
const nodes = [1, 2, 3].map(id => ({ id, name: `proxy-${id}`, protocol: "http", host: `198.51.100.${id}`, port: 8080,
  status: id === 2 ? "expired" : "active", ...(id === 2 ? { expires_at: Math.floor(Date.now() / 1000) - 100 } : {}) }));
const records = Array.from({ length: 47 }, (_, i) => ({ id: i + 1, name: `bound-${i + 1}@example.test`, platform: "openai", type: "oauth",
  status: "active", schedulable: true, proxy_id: i < 45 ? i % 3 + 1 : i === 45 ? 99 : 0,
  credentials: { email: `bound-${i + 1}@example.test`, plan_type: i % 2 ? "team" : "free" } }));
records.push({ ...records[1], id: 48, proxy_id: 1 });
let inventoryFailed = false, fullReads = 0, activeReads = 0;
const remote = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://fixture");
  res.setHeader("content-type", "application/json");
  let data = [];
  if (pathname.endsWith("/proxies/all")) { activeReads++; data = nodes.filter(p => p.status === "active"); }
  else if (pathname.endsWith("/proxies")) {
    fullReads++; if (inventoryFailed) { res.statusCode = 503; return res.end(JSON.stringify({ error: "fixture inventory offline" })); }
    data = { items: nodes, total: nodes.length };
  } else if (pathname.endsWith("/accounts")) data = { items: records, total: records.length, pages: 1 };
  else if (/\/proxies\/\d+$/.test(pathname)) {
    data = nodes.find(p => String(p.id) === pathname.split("/").at(-1));
    if (req.method === "PUT") { let body = ""; for await (const chunk of req) body += chunk; Object.assign(data, JSON.parse(body)); }
  }
  res.end(JSON.stringify({ data }));
});
await new Promise(resolve => remote.listen(0, "127.0.0.1", resolve));
const iproyalSource = async () => ({ identity: "fixture", inventory: async () => [{ ip: nodes[2].host, order: "fixture-order" }],
  bandwidth: async () => ({ gb_limit: 100, gb_used: 100, gb_balance: 0 }),
  ipUsage: async () => ({ days: {} }), orderDetails: async () => ({ expiresAt: "2099-01-01T00:00:00Z" }) });
await fs.mkdir(path.join(root, "web", "dist"), { recursive: true });
await fs.writeFile(path.join(root, "web", "dist", "index.html"), "<title>fixture</title>");
const app = createConsoleApp({ production: true, port: 0, webRoot: path.join(root, "web"), outputRoot: root, iproyalSource });
try {
  const { urls: [base] } = await app.start(), { token } = await fetch(base + "/api/bootstrap").then(r => r.json());
  const headers = { "x-console-token": token, "content-type": "application/json" };
  const api = async (route, method = "GET", body) => {
    const res = await fetch(base + route, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await res.json(); assert.equal(res.status, 200, JSON.stringify(data)); return data;
  };
  await api("/api/sub2api/settings", "POST", { config: { baseUrl: `http://127.0.0.1:${remote.address().port}`, adminApiKey: "fixture" } });
  await api("/api/iproyal/patrol", "PUT", { enabled: true, autoPause: true });
  for (let i = 0; i < 200 && (await api("/api/iproyal/patrol")).running; i++) await new Promise(r => setTimeout(r, 10));
  const get = filters => api("/api/jobs?" + new URLSearchParams(filters));
  const all = await get({}); assert.equal(all.pagination.total, 47);
  assert.deepEqual(all.filterOptions.boundIps, nodes.map(p => p.host));
  assert(fullReads > 0 && activeReads > 0);
  for (const [status, count] of [["normal", 16], ["expired", 15], ["exhausted", 15]]) {
    const filtered = await get({ boundIpStatus: status }); assert.equal(filtered.selection.length, count, status);
    assert.deepEqual(filtered.stats, all.stats); assert.deepEqual(filtered.filterOptions, all.filterOptions);
    assert.equal(filtered.filter.boundIpStatus, status);
  }
  const secondPage = await get({ boundIp: nodes[0].host, page: 2 });
  assert.equal(secondPage.pagination.total, 16); assert.equal(secondPage.pagination.page, 1, "page clamps after filtering");
  const first = await get({ page: 1 }), last = await get({ page: 3 });
  assert.equal(first.selection.length, 47); assert.equal(last.jobs.length, 7, "global selection spans all pages");
  const combined = await api("/api/jobs/query", "POST", { emails: [records[1].name, records[2].name], boundIp: nodes[1].host, boundIpStatus: "expired", planType: "team" });
  assert.deepEqual(combined.jobs.map(j => j.email), [records[1].name]);
  assert(combined.jobs[0].boundIps.includes(nodes[1].host), "expired binding must also display its IP");
  assert.equal((await get({ boundIp: nodes[0].host, boundIpStatus: "expired" })).pagination.total, 0, "predicates crossed two bindings");
  await api("/api/sub2api/options", "POST", {}); // active-only lookup must not erase expired filter options
  assert.equal((await get({ boundIpStatus: "expired" })).pagination.total, 15);
  assert.equal((await get({ boundIp: "198.51.100.200" })).pagination.total, 0);
  const reads = fullReads; await get({ boundIpStatus: "normal" }); assert.equal(fullReads, reads, "each poll reloaded the inventory");
  inventoryFailed = true;
  await api("/api/sub2api/account-status?refresh=1");
  const failed = await fetch(base + "/api/jobs?boundIpStatus=normal", { headers });
  assert(failed.status >= 400, "filtered inventory outage silently returned a stale selection");
  assert.equal((await get({})).pagination.total, 47, "ordinary list disappeared during inventory failure");
  console.log("BOUND_IP_HTTP_PASS complete inventory; normal/expired/exhausted; global pagination/options/selection; POST intersection; same binding; active-only isolation; cache; outage");
} finally {
  await app.stop(); remote.closeAllConnections(); await new Promise(resolve => remote.close(resolve));
  await fs.rm(root, { recursive: true, force: true });
}
