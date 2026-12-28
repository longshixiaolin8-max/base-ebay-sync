// Opens one admin screen as a signed-in demo shop, on a phone and a desktop size, with every
// /admin call answered here. Nothing reaches a real server: writes are only recorded.
const fs = require("node:fs");
const { chromium } = require("playwright");

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function demoSession() {
  const now = Math.floor(Date.now() / 1000);
  const id = "00000000-0000-4000-8000-000000000001";
  const app_metadata = { tenant_id: "00000000-0000-4000-8000-0000000000aa" };
  const claims = { sub: id, email: "demo@example.com", aud: "authenticated", role: "authenticated", aal: "aal1", exp: now + 86400, iat: now, app_metadata };
  const user = { id, aud: "authenticated", role: "authenticated", email: claims.email, app_metadata, user_metadata: {}, factors: [] };
  return { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.sig`, refresh_token: "r", token_type: "bearer", expires_in: 86400, expires_at: now + 86400, user };
}

/** Read by the frame around every screen; answered 404 without a warning unless the script answers them. */
const FRAME = /\/admin\/(sync\/state|usage|billing\/status|today|oauth\/status)$/;
const SIZES = { phone: { width: Number(process.env.PHONE_WIDTH) || 390, height: 844 }, desktop: { width: 1280, height: 800 } };

/** Words broken into a column of one or two letters, and tables to be pushed sideways: what a screenshot shows but nothing measures. */
function squeezedHere() {
  const found = [];
  const say = (text) => found.includes(text) || found.push(text);
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const text = node.data.trim(), box = node.parentElement;
    if (text.length < 4 || !box.checkVisibility() || box.closest("script,style,svg,option,pre,nextjs-portal")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
    if (lines >= 3 && text.length / lines < 3) say(`squeezed into ${lines} lines: ${text.slice(0, 30)}`);
  }
  for (const table of document.querySelectorAll("table")) {
    const el = table.parentElement;
    const side = getComputedStyle(el).overflowX;
    if ((side === "auto" || side === "scroll") && el.checkVisibility() && el.scrollWidth > el.clientWidth + 8) say(`moves sideways by ${el.scrollWidth - el.clientWidth}px: ${el.className || el.tagName}`);
  }
  return found;
}

/** @param {{path:string,out:string,get?:Record<string,any>,run?:Function,sizes?:string[],waitFor?:string}} o */
async function preview({ path, out, get = {}, run, sizes = ["phone", "desktop"], waitFor }) {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  let warnings = 0;
  try {
    for (const size of sizes) {
      const warn = (text) => { warnings++; console.log(`warn ${size}: ${text}`); };
      const ctx = await browser.newContext({ viewport: SIZES[size], hasTouch: true });
      await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), ["sb-127-auth-token", JSON.stringify(demoSession())]);
      const page = await ctx.newPage(); page.setDefaultTimeout(30_000);
      page.on("pageerror", (e) => warn(`page error: ${e.message}`));
      page.on("console", (m) => /same key|Hydration/.test(m.text()) && warn(m.text().slice(0, 200)));
      // Only this machine is reachable, whatever address a screen holds.
      await ctx.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http"), (r) => r.abort());
      const sent = [], missing = new Set();
      await page.route("**/admin/**", async (route) => {
        const req = route.request(), p = new URL(req.url()).pathname.replace(/\/$/, "");
        if (!["fetch", "xhr"].includes(req.resourceType())) return route.continue();
        if (req.method() !== "GET") { sent.push({ method: req.method(), path: p, body: req.postData() }); return route.fulfill({ status: 202, json: { status: "ok" } }); }
        const key = Object.keys(get).filter((k) => p.endsWith(k)).sort((a, b) => b.length - a.length)[0];
        if (!key) { if (!FRAME.test(p) && !missing.has(p)) { missing.add(p); warn(`no answer given for GET ${p}`); } return route.fulfill({ status: 404, json: { error: "not_found" } }); }
        return route.fulfill({ json: typeof get[key] === "function" ? await get[key](req) : get[key] });
      });
      await page.goto(`http://localhost:3000${path}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
      if (waitFor) await page.locator(waitFor).first().waitFor({ timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => warn("still loading after 30 s"));
      await page.waitForTimeout(500);
      const told = new Set();
      const look = async () => { for (const text of await page.evaluate(squeezedHere)) if (!told.has(text)) { told.add(text); warn(text); } };
      const shot = async (name) => { await look(); const file = `${out}/${size}-${name}.png`; await page.screenshot({ path: file, fullPage: true }); console.log(file); };
      await shot("open");
      if (run) await run({ page, shot, sent, size });
      await look();
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) warn("wider than the screen");
      await ctx.close();
    }
  } finally { await browser.close(); }
  console.log(warnings ? `${warnings} warning(s)` : "no warnings");
}
module.exports = { preview };
