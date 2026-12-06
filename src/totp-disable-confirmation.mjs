import { setTimeout as sleep } from "node:timers/promises";

// HTTP 200/204 acknowledges a request, not the factor's resulting state.
const CONFIRM_DELAYS_MS = Object.freeze([500, 1000, 2000, 3000]);
export function confirmedTotpState(info) {
  const flags = [info?.mfa_enabled_v2, info?.mfa_enabled].filter(v => typeof v === "boolean");
  const factor = Boolean(info?.native_default_factor_id) || Array.isArray(info?.factors?.totp) && info.factors.totp.some(f => f?.id || f?.factor_type === "totp");
  if (flags.length && flags.every(v => v === false) && !factor) return false;
  if (flags.length && flags.every(v => v === true) && factor) return true;
  return null;
}

export async function confirmTotpDisable({ disable, readInfo, persist, signal,
  wait = ms => sleep(ms, undefined, { signal }), onRetry = () => {} }) {
  const uncertain = () => persist({ stage: "disable_unconfirmed", remote_disabled: false, disable_uncertain: true });
  signal?.throwIfAborted();
  let reply;
  try { reply = await disable(); }
  catch (error) {
    await uncertain();
    // Preserve explicit HTTP/auth failures for the existing reauthentication
    // workflow. Only an uncertain transport response needs reconciliation.
    if (Number.isInteger(error?.status) || error?.name === 'AbortError') throw error;
  }
  let state = null;
  for (let attempt = 0; attempt <= CONFIRM_DELAYS_MS.length; attempt++) {
    signal?.throwIfAborted();
    try { state = confirmedTotpState(await readInfo()); }
    catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') { await uncertain(); throw error; }
      state = null;
    }
    if (state === false) {
      await persist({ stage: "disabled", remote_disabled: true, disable_uncertain: false, disabled_at: new Date().toISOString() });
      return;
    }
    if (attempt < CONFIRM_DELAYS_MS.length) {
      // Persist uncertainty before waiting: a restart can resume from actual
      // MFA state without issuing a second disable. Never retry the write here.
      await uncertain();
      onRetry({ attempt: attempt + 1, total: CONFIRM_DELAYS_MS.length + 1, delayMs: CONFIRM_DELAYS_MS[attempt], state });
      await wait(CONFIRM_DELAYS_MS[attempt]);
    }
  }
  if (state === true && reply?.rejected) {
    await persist({ stage: "disable_rejected", remote_disabled: false, disable_uncertain: false });
    throw new Error("TOTP_REPLACE_DISABLE_REJECTED: MFA status still confirms an enabled TOTP factor");
  }
  await uncertain();
  throw new Error("TOTP_REPLACE_DISABLE_UNCONFIRMED: MFA status did not confirm that TOTP was disabled after 5 checks; do not enroll yet");
}
