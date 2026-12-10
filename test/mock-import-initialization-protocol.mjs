import fs from "node:fs/promises";
import path from "node:path";
import { getAccountBrowserIdentity } from "../src/account-browser-identity.mjs";
import { writeAccountWebSession } from "../src/account-web-session.mjs";

const arg = flag => process.argv[process.argv.indexOf(flag) + 1];
const email = arg("--email"), web = process.argv.includes("--web-only");
await fs.appendFile(process.env.IMPORT_INIT_TRACE, JSON.stringify({ email, mode: web ? "web" : "oauth" }) + "\n");
if (email === "trigger@example.test") {
  while (!(await fs.stat(process.env.IMPORT_INIT_RELEASE).catch(() => null))) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const identity = await getAccountBrowserIdentity(email);
const accessToken = `web.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.fixture`;
await writeAccountWebSession(process.env.TOSUB2_WEB_SESSION_PATH, { email, identity, accessToken,
  validation: { status: "valid", verifiedAt: new Date().toISOString() }, web: { planType: "team" },
  cookies: [{ name: "fixture", value: "initialization", domain: "127.0.0.1", path: "/", hostOnly: true }] });
console.log(`[ok] Saved web session: ${process.env.TOSUB2_WEB_SESSION_PATH}`);
if (!web) {
  const file = arg("--sub2api-out");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ type: "sub2api-data", accounts: [{ platform: "openai", type: "oauth",
    credentials: { email, access_token: "fixture", refresh_token: "fixture", plan_type: "team" } }] }));
  console.log(`[ok] Saved sub2api import: ${file}`);
}
