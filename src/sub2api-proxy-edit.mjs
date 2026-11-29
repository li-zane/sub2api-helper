import crypto from 'node:crypto';
import { normalizeProxyInput } from '../web/src/proxy-input.mjs';

const error = (status, message) => Object.assign(new Error(message), { status });
export const proxyExpiryTime = value => typeof value === 'number' && Number.isFinite(value)
  ? value * 1000 : typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const connection = proxy => ({
  name: String(proxy.name ?? ''), protocol: String(proxy.protocol || 'http'), host: String(proxy.host ?? ''),
  port: Number(proxy.port), username: String(proxy.username ?? ''), password: String(proxy.password ?? ''),
});
const backendKey = config => digest([config.baseUrl, config.adminApiKey]);
const revision = (config, proxy) => digest([backendKey(config), Number(proxy.id), connection(proxy), proxy.status ?? null]);
const publicEdit = (config, proxy) => {
  const { password, ...fields } = connection(proxy);
  return {
    proxy: { id: Number(proxy.id), ...fields, status: String(proxy.status ?? ''), hasPassword: Boolean(password) },
    revision: revision(config, proxy),
  };
};

export function createProxyEditor({ request }) {
  const locks = new Map();
  function validate(config, id) {
    if (!config?.baseUrl || !config.adminApiKey) throw error(409, '请先保存 Sub2API 后端和管理员 API Key');
    if (!Number.isSafeInteger(id) || id <= 0) throw error(400, '代理 ID 无效');
  }
  async function read(config, id) {
    validate(config, id);
    let payload;
    try { payload = await request(config, `/api/v1/admin/proxies/${id}`, { timeoutMs: 30_000 }); }
    catch (e) {
      if (e.remoteStatus === 404) throw error(404, '该代理已不存在，请刷新代理列表');
      throw error(502, '读取代理配置失败，请稍后重试');
    }
    const proxy = payload?.data ?? payload;
    if (Number(proxy?.id) !== id) throw error(502, '号池代理配置格式异常');
    return proxy;
  }
  async function mutate(config, id, body, action, write) {
    validate(config, id);
    if (typeof body?.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) throw error(400, '缺少配置版本，请重新读取代理');
    const key = `${backendKey(config)}:${id}`;
    const previous = locks.get(key) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      const current = await read(config, id);
      if (body.revision !== revision(config, current)) throw error(409, `代理配置已变化，请重新读取后再${action}`);
      return write(current);
    });
    locks.set(key, operation);
    try { return await operation; }
    finally { if (locks.get(key) === operation) locks.delete(key); }
  }

  return {
    async get(config, id) { return publicEdit(config, await read(config, id)); },
    async syncExpiryForInventory(config, node, expiresAt, addressOf) {
      const time = proxyExpiryTime(expiresAt), id = Number(node.id);
      if (!Number.isFinite(time) || time <= 0) throw error(400, '供应商有效期无效');
      const expires_at = Math.floor(time / 1000);
      const observed = await read(config, id);
      if (!addressOf(node) || addressOf(observed) !== addressOf(node)) throw error(409, '代理已变化，下一轮重新匹配');
      return mutate(config, id, { revision: revision(config, observed) }, '同步有效期', async current => {
        if (Math.floor(proxyExpiryTime(current.expires_at) / 1000) === expires_at) return;
        let saved;
        try {
          const payload = await request(config, `/api/v1/admin/proxies/${id}`, {
            method: 'PUT', timeoutMs: 30_000, body: JSON.stringify({ expires_at }),
          });
          saved = payload?.data ?? payload;
        } catch (e) {
          if (e.remoteStatus >= 400 && e.remoteStatus < 500) throw error(502, '号池拒绝同步有效期');
        }
        if (Number(saved?.id) === id && Math.floor(proxyExpiryTime(saved.expires_at) / 1000) === expires_at) return;
        const actual = await read(config, id).catch(() => null);
        if (actual && addressOf(actual) === addressOf(node) && Math.floor(proxyExpiryTime(actual.expires_at) / 1000) === expires_at) return;
        throw error(502, '代理有效期待重新核对');
      });
    },
    async renameForInventory(config, node, name, addressOf) {
      const id = Number(node.id);
      const observed = await read(config, id);
      if (addressOf(observed) !== addressOf(node) || observed.name !== node.name)
        throw error(409, '代理已变化，下一轮重新匹配');
      if (observed.name === name) return;
      await mutate(config, id, { revision: revision(config, observed) }, '改名', async () => {
        const payload = await request(config, `/api/v1/admin/proxies/${id}`, {
          method: 'PUT', timeoutMs: 30_000, body: JSON.stringify({ name }),
        });
        const saved = payload?.data ?? payload;
        if (Number(saved?.id) !== id || saved.name !== name) throw error(502, '代理改名待重新核对');
      });
    },
    async update(config, id, body) {
      return mutate(config, id, body, '修改', async current => {
        const merged = { ...connection(current), ...Object.fromEntries(
          ['name', 'protocol', 'host', 'port', 'username', 'password'].filter(field => Object.hasOwn(body, field)).map(field => [field, body[field]]),
        ) };
        let normalized;
        try { normalized = normalizeProxyInput(merged); }
        catch (e) { throw error(400, e.message); }
        // Expiry, status and failover settings belong to the existing node.
        const { expires_at, ...fields } = normalized;
        let payload;
        try { payload = await request(config, `/api/v1/admin/proxies/${id}`, { method: 'PUT', timeoutMs: 30_000, body: JSON.stringify(fields) }); }
        catch (e) {
          throw error(502, e.remoteStatus >= 400 && e.remoteStatus < 500
            ? `号池拒绝修改（HTTP ${e.remoteStatus}）`
            : '保存结果待确认，请重新读取代理配置后确认');
        }
        const saved = payload?.data ?? payload;
        if (Number(saved?.id) !== id) throw error(502, '保存结果待确认，请重新读取代理配置后确认');
        return publicEdit(config, { ...current, ...fields, ...saved });
      });
    },
    async setStatus(config, id, body) {
      const status = body?.status;
      if (status !== 'active' && status !== 'inactive') throw error(400, '请选择启用或停用');
      return mutate(config, id, body, '切换状态', async current => {
        if (status === 'active' && current.status === 'expired' && !(proxyExpiryTime(current.expires_at) > Date.now())) {
          throw error(409, '代理已过期，请续期并同步有效期后再启用');
        }
        if (current.status === status) return publicEdit(config, current);
        let saved;
        try {
          const payload = await request(config, `/api/v1/admin/proxies/${id}`, {
            method: 'PUT', timeoutMs: 30_000, body: JSON.stringify({ status }),
          });
          saved = payload?.data ?? payload;
        } catch (e) {
          if (e.remoteStatus >= 400 && e.remoteStatus < 500) {
            throw error(502, `号池拒绝切换状态（HTTP ${e.remoteStatus}）`);
          }
        }
        if (Number(saved?.id) === id && saved.status === status) {
          return publicEdit(config, { ...current, ...saved });
        }
        // A timeout or incomplete response may follow a committed write. Verify by reading, never by replaying it.
        const actual = await read(config, id).catch(() => null);
        if (actual?.status === status) return publicEdit(config, actual);
        throw error(502, '代理状态待确认，请重新读取后再试');
      });
    },
    async remove(config, id, body, assertUnused) {
      return mutate(config, id, body, '删除', async () => {
        await assertUnused(config, id);
        let payload;
        try { payload = await request(config, `/api/v1/admin/proxies/${id}`, { method: 'DELETE', timeoutMs: 30_000 }); }
        catch (e) {
          if (e.remoteCode === 'PROXY_IN_USE' || e.remoteStatus === 409) {
            throw error(409, '号池仍有账号使用此代理，请先更换绑定');
          }
          if (e.remoteStatus === 404) throw error(404, '该代理已不存在，请刷新代理列表');
          throw error(502, '删除结果待确认，请刷新代理列表后确认');
        }
        if (payload?.code === 'PROXY_IN_USE') throw error(409, '号池仍有账号使用此代理，请先更换绑定');
        if (![0, '0'].includes(payload?.code)) throw error(502, '删除结果待确认，请刷新代理列表后确认');
        return { deleted: true, id };
      });
    },
  };
}
