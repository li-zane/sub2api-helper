import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
const requests = channel('sub2api-helper.proxy-request-used');

// IPC identifies the route without sending proxy credentials or request data.
export function proxyRouteKey(value) {
  try { return createHash('sha256').update(new URL(value).href).digest('hex'); } catch { return null; }
}

export function reportProxyRequest(proxy, ipc = process) {
  if (!proxy) return;
  const route = proxyRouteKey(proxy);
  if (!route) return;
  requests.publish({route});
  if (ipc.connected && typeof ipc.send === 'function') {
    try { ipc.send({ type: 'proxy-request-used', route }, () => {}); } catch { /* Telemetry must not interrupt login. */ }
  }
}

export function onProxyRequestUsed(listener) {
  requests.subscribe(listener);
  return () => requests.unsubscribe(listener);
}
