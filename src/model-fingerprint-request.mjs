import { TlsFingerprintTransport } from "./tls-transport.mjs";
import { isIP } from 'node:net';

const FAILURE_MESSAGES = {
  BANNED: "账号已封禁或永久停用", AUTH: "模型凭据失效或无权限，请刷新授权", QUOTA: "账号额度已用尽或受到请求频率限制",
  OVERLOADED: "模型上游过载", UPSTREAM: "模型上游服务异常", HTTP: "模型接口拒绝请求",
  TIMEOUT: "模型请求超时", NETWORK: "代理或网络连接失败", INCOMPLETE: "模型流式响应中断或未完成",
  EMPTY: "模型未返回可评分文本", SHORT_OUTPUT: "模型已结束回答，但有效数字不足，已保留原文", CANDY_UNCLEAR: "糖果测试未能明确提取最终答案", ACCOUNT_PAUSED: "账号已暂停或状态异常，本轮跳过",
  ACCOUNT_MISSING: "账号尚未加入 Sub2API 号池", CREDENTIALS: "账号缺少可用模型凭据",
  PROXY: "账号绑定的代理不可用", REFERENCE: "指纹参考库加载失败或超时", UNKNOWN: "检测未完成，请检查账号配置及网络",
  REGEX_TIMEOUT: "前置正则匹配超时，请简化表达式", REGEX_INVALID: "前置正则匹配失败，请检查表达式",
  REGEX_INPUT_LIMIT: "回答超过前置正则检测的文本上限，本轮未评分",
};
function failure(code, { httpStatus = null, retryable = false, upstreamCode = null } = {}) {
  return Object.assign(new Error(FAILURE_MESSAGES[code]), { fingerprintFailure: true, code, httpStatus, retryable, upstreamCode });
}
export function fingerprintFailure(error) {
  if (error?.fingerprintFailure && Object.hasOwn(FAILURE_MESSAGES, error.code)) return { code: error.code, message: FAILURE_MESSAGES[error.code], httpStatus: error.httpStatus ?? null, retryable: error.retryable === true, upstreamCode: error.upstreamCode ?? null, ...(error.incompleteReason ? { incompleteReason: error.incompleteReason } : {}) };
  const message = String(error?.message || "");
  const code = /timed?\s*out|timeout|超时/i.test(message) ? "TIMEOUT" : /代理/.test(message) ? "PROXY" : /connect|curl|tls|socket|network|fetch failed|econn|enotfound/i.test(message) ? "NETWORK" : /已暂停|状态异常/.test(message) ? "ACCOUNT_PAUSED" : /尚未加入/.test(message) ? "ACCOUNT_MISSING" : /凭据/.test(message) ? "CREDENTIALS" : /参考库/.test(message) ? "REFERENCE" : "UNKNOWN";
  return { code, message: FAILURE_MESSAGES[code], httpStatus: null, retryable: ["TIMEOUT", "NETWORK"].includes(code), upstreamCode: null };
}
export function fingerprintRecovery(detail) {
  if (detail?.code === "BANNED") return "banned";
  if (detail?.code === "AUTH" && (detail.httpStatus === 401
    || ["invalid_api_key", "invalid_token", "token_expired"].includes(detail.upstreamCode))) return "authorization";
  return null;
}
function upstreamFailure(event, httpStatus = null, chat = null) {
  const error = event?.error || event?.response?.error || event?.detail || event || {};
  const raw = `${error.code || ""} ${error.type || ""} ${error.message || ""}`;
  const upstreamCode = ["usage_limit_reached", "rate_limit_exceeded", "insufficient_quota", "server_error", "server_is_overloaded", "overloaded", "service_unavailable_error", "invalid_api_key", "token_expired", "invalid_token", "account_deactivated", "account_suspended", "account_banned", "user_deactivated", "user_deleted", "model_not_found"].find(code => error.code === code || error.type === code) || null;
  const code = /account_(?:deactivated|suspended|banned)|user_(?:deactivated|deleted)|account has been deactivated/i.test(raw) ? "BANNED" : /overload/i.test(raw) ? "OVERLOADED" : /usage.limit|rate.limit|quota|limit.*reached/i.test(raw) || httpStatus === 429 ? "QUOTA" : /expired|invalid.*token|unauthoriz/i.test(raw) || [401, 403].includes(httpStatus) ? "AUTH" : httpStatus >= 500 ? "UPSTREAM" : httpStatus ? "HTTP" : "INCOMPLETE";
  const result = failure(code, { httpStatus, upstreamCode, retryable: ["OVERLOADED", "UPSTREAM", "INCOMPLETE"].includes(code) });
  if (chat) {
    const errorCode = [error.code, error.type].find(value => typeof value === "string" && /^[a-z0-9_.-]{1,80}$/i.test(value) && !value.includes(chat.token));
    const message = typeof error === "string" ? error : error.message;
    result.chatMessage = [httpStatus >= 400 ? `HTTP ${httpStatus}` : "上游错误", errorCode, chat.clean(message) || result.message].filter(Boolean).join(" · ");
  }
  return result;
}

function cleanChatError(message, token, proxy) {
  if (typeof message !== "string") return "";
  let clean = message;
  const secrets = [token, proxy];
  if (proxy) {
    try {
      const url = new URL(proxy);
      if (url.password) secrets.push(url.password, decodeURIComponent(url.password));
    } catch {}
  }
  for (const secret of secrets) if (secret) clean = clean.split(secret).join("[已隐藏]");
  return clean.replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [已隐藏]")
    .replace(/\b(?:sk-[\w-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, "[已隐藏]")
    .replace(/((?:password|access_token|refresh_token|api_key|authorization)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi, "$1[已隐藏]")
    .replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 1000);
}

const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function imageOutput(item) {
  if (item?.type !== "image_generation_call" || typeof item.result !== "string" || item.result.length > 12 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.result)) return null;
  const bytes = Buffer.from(item.result, "base64");
  if (bytes.length > 8 * 1024 * 1024 || bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(pngHeader)) return { mime: "image/png", bytes };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: "image/jpeg", bytes };
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return { mime: "image/webp", bytes };
  return null;
}

function proxyUrl(proxy) {
  if (!proxy) throw new Error("账号绑定的代理未能导出");
  if (proxy.url || proxy.proxy_url) return proxy.url || proxy.proxy_url;
  const url = new URL(`${proxy.protocol || "http"}://${proxy.host}:${proxy.port}`);
  if (proxy.username) url.username = proxy.username;
  if (proxy.password) url.password = proxy.password;
  return url.toString();
}
// Current Sub2API detail/list DTOs redact secrets. Use the authenticated export
// API with an exact ID filter; never fetch the entire pool's credentials.
export function createFingerprintAccountReader(request) {
  return async (config, id) => {
    const unwrap = payload => payload?.data || payload;
    const account = unwrap(await request(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`));
    if (!account || String(account.id) !== String(id)) throw new Error("账号读取结果不匹配");
    let credentials = account.credentials || {}, fingerprintProxyUrl = null, selectedProxy = null;
    if (!account.parent_account_id && !(account.type === "oauth" ? credentials.access_token : credentials.api_key)) {
      const exported = unwrap(await request(config, `/api/v1/admin/accounts/data?ids=${encodeURIComponent(id)}&include_proxies=true`));
      const entries = exported?.accounts || [];
      if (entries.length !== 1 || entries[0].name !== account.name || entries[0].type !== account.type || entries[0].platform !== account.platform) throw new Error("单账号凭据导出结果不匹配");
      const selected = entries[0];
      for (const key of ["email", "chatgpt_account_id"]) {
        if (credentials[key] && selected.credentials?.[key] !== credentials[key]) throw new Error("导出账号身份不匹配");
      }
      credentials = selected.credentials || {};
      if (account.proxy_id && selected.proxy_key) {
        selectedProxy = (exported.proxies || []).find(p => p.proxy_key === selected.proxy_key);
        fingerprintProxyUrl = proxyUrl(selectedProxy);
      }
    }
    if (account.proxy_id && !fingerprintProxyUrl) {
      const exported = unwrap(await request(config, `/api/v1/admin/proxies/data?ids=${encodeURIComponent(account.proxy_id)}`));
      const proxies = exported?.proxies || [];
      if (proxies.length !== 1) throw new Error("单代理导出结果不匹配");
      selectedProxy = proxies[0];
      fingerprintProxyUrl = proxyUrl(selectedProxy);
    }
    const host = fingerprintProxyUrl ? new URL(fingerprintProxyUrl).hostname.replace(/^\[|\]$/g, '') : '';
    return { ...account, credentials, fingerprintProxyUrl,
      fingerprintProxyAddress: String(selectedProxy?.ip_address || selectedProxy?.ipAddress || selectedProxy?.exit_ip || selectedProxy?.ip || selectedProxy?.host || host).trim(),
      fingerprintRoute: !account.parent_account_id && account.proxy_id && isIP(host)
        ? { proxyId: Number(account.proxy_id), ipAddress: host.toLowerCase() } : null };
  };
}

const replyText = value => value?.output?.flatMap(item => (item.content || []).filter(p => p.type === "output_text").map(p => p.text || "")).join("") || value?.choices?.[0]?.message?.content || "";
const withPartialReply = (error, text) => Object.assign(error, { fingerprintReply: typeof text === "string" ? text : "" });

function sampleUsage(value) {
  if (!value || typeof value !== 'object') return null;
  const n = v => Number.isFinite(v) && v >= 0 ? v : null;
  const inputTokens = n(value.input_tokens ?? value.prompt_tokens), outputTokens = n(value.output_tokens ?? value.completion_tokens);
  if (inputTokens === null && outputTokens === null && n(value.total_tokens) === null) return null;
  return {inputTokens, outputTokens, cachedInputTokens:n(value.input_tokens_details?.cached_tokens ?? value.prompt_tokens_details?.cached_tokens), reasoningTokens:n(value.output_tokens_details?.reasoning_tokens ?? value.completion_tokens_details?.reasoning_tokens), totalTokens:n(value.total_tokens) ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null)};
}
export function extractFingerprintSample(text, { chat = null } = {}) {
  let deltas = '', completed = null, streaming = false;
  let image = null;
  const done = new Map();
  const metadata = response => ({usage:sampleUsage(response?.usage), finishStatus:response?.status || 'completed'});
  const partialError = event => {
    const error = withPartialReply(upstreamFailure(event, null, chat), replyText(event.response || event) || deltas || [...done.values()].join(''));
    const reason = event.response?.incomplete_details?.reason || event.incomplete_details?.reason;
    if (['max_output_tokens','content_filter'].includes(reason)) error.incompleteReason = reason;
    error.fingerprintMetadata = metadata(event.response || event);
    return error;
  };
  // SSE data may span multiple lines. Completion snapshots are authoritative:
  // intermediaries can omit/coalesce delta events without losing the final output.
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(line=>line.startsWith('data:'));
    if (!lines.length) continue;
    streaming = true;
    const data = lines.map(line=>line.slice(5).trimStart()).join('\n');
    if (data.trim() === '[DONE]') continue;
    let event; try { event = JSON.parse(data); } catch { continue; }
    if (event.type === 'response.output_text.delta') deltas += event.delta || '';
    if (event.choices?.[0]?.delta?.content) deltas += event.choices[0].delta.content;
    if (event.type === 'response.output_text.done') done.set(`${event.output_index ?? 0}:${event.content_index ?? 0}`,event.text || '');
    if (chat && event.type === 'response.output_item.done' && !image) image = imageOutput(event.item);
    if (event.type === 'response.completed') completed = event.response || {};
    if (['response.failed','response.incomplete','error'].includes(event.type)) throw partialError(event);
  }
  if (streaming && !completed) throw withPartialReply(failure('INCOMPLETE',{retryable:true}),deltas || [...done.values()].join(''));
  if (!completed) { try { completed = JSON.parse(text); } catch {} }
  if (completed?.error || completed?.status && completed.status !== 'completed') throw partialError(completed);
  if (chat && !image && Array.isArray(completed?.output)) {
    for (const item of completed.output) {
      image = imageOutput(item);
      if (image) break;
    }
  }
  const snapshot = replyText(completed);
  const output = snapshot || [...done.values()].join('') || deltas;
  if ((typeof output !== 'string' || !output.trim()) && !image) throw failure('EMPTY',{retryable:true});
  return {text: typeof output === 'string' ? output : '', ...(image ? { image } : {}), ...metadata(completed),completionSource:snapshot?'completed':done.size?'text_done':'delta'};
}
export const extractFingerprintReply = text => extractFingerprintSample(text).text;

// Direct account-specific sampling avoids the admin /test route's hard-coded "hi".
// Credentials stay on this server; the reference detector only receives local text.
export function createFingerprintSampler({ getAccount, getProxies, transportFactory = () => new TlsFingerprintTransport({ profile: "chrome146", rotateProxySessions: false, sameProxyRiskRetries: 0, cloudflareSolver: false }), testUrl } = {}) {
  return async (config, account, model, prompt, signal, { onMetadata, messages, upstreamModel = false, accountChat = false, generateImage = false } = {}) => {
    let credentialAccount = account;
    if (account.parent_account_id != null) credentialAccount = await getAccount(config, account.parent_account_id);
    const credentials = credentialAccount.credentials || {};
    const oauth = credentialAccount.type === "oauth";
    const token = oauth ? credentials.access_token : credentials.api_key;
    if (!token || !["oauth", "apikey"].includes(credentialAccount.type)) throw new Error("账号缺少可用模型凭据");
    let proxyUrl = null;
    if (account.proxy_id != null && Number(account.proxy_id) !== 0) {
      proxyUrl = account.fingerprintProxyUrl || (await getProxies(config)).find(p => String(p.id) === String(account.proxy_id))?.url;
      if (!proxyUrl) throw new Error("账号绑定的代理不存在，检测已停止");
    }
    const mapped = (account.credentials?.model_mapping || credentials.model_mapping)?.[model];
    const body = { model: !upstreamModel && typeof mapped === "string" ? mapped : model, input: messages || [{ role: "user", content: [{ type: "input_text", text: prompt }] }], stream: true, store: false, instructions: "" };
    if (accountChat && generateImage) {
      body.tools = [{ type: "image_generation" }];
      body.tool_choice = { type: "image_generation" };
    }
    if (!oauth) body.max_output_tokens = 8192;
    const base = String(credentials.base_url || "https://api.openai.com").replace(/\/$/, "");
    const url = testUrl || (oauth ? "https://chatgpt.com/backend-api/codex/responses" : base.endsWith("/v1") ? `${base}/responses` : `${base}/v1/responses`);
    if (!/^https:\/\//i.test(url) && !testUrl) throw new Error("模型服务地址必须使用 HTTPS");
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "text/event-stream" };
    if (oauth) {
      headers.originator = "codex_cli_rs"; headers["openai-beta"] = "responses=experimental";
      const id = credentials.chatgpt_account_id || credentials.account_id;
      if (id) headers["chatgpt-account-id"] = String(id);
    }
    const chat = accountChat ? { token, clean: message => cleanChatError(message, token, proxyUrl) } : null;
    const transport = transportFactory(); const abort = () => { void transport.close(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted(); await transport.configure(proxyUrl, { force: true });
      const response = await transport.request("POST", url, { timeoutMs: 180000, headers, body: JSON.stringify(body) });
      signal.throwIfAborted();
      const text = await response.text();
      if (!response.ok) {
        let event; try { event = JSON.parse(text); } catch {}
        if (!event && chat && response.headers?.get?.("content-type")?.startsWith("text/plain")) event = { error: text };
        throw upstreamFailure(event, response.status, chat);
      }
      try { const sample = extractFingerprintSample(text, { chat }); onMetadata?.({usage:sample.usage,finishStatus:sample.finishStatus,completionSource:sample.completionSource}); return chat ? sample : sample.text; }
      catch (error) {
        if (error.fingerprintMetadata) onMetadata?.(error.fingerprintMetadata);
        if (error.fingerprintFailure && error.httpStatus == null) error.httpStatus = response.status;
        throw error;
      }
    } finally { signal.removeEventListener("abort", abort); await transport.close(); }
  };
}
