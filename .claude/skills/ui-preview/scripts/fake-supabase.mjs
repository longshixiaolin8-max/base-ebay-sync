// Local stand-in for Supabase auth + storage (preview only; nothing leaves this machine).
import http from "node:http";
const user = { id: "00000000-0000-4000-8000-000000000001", aud: "authenticated", role: "authenticated", email: "demo@example.com",
  app_metadata: { tenant_id: "00000000-0000-4000-8000-0000000000aa", provider: "email" }, user_metadata: {}, factors: [],
  created_at: "2026-12-08T07:49:49Z" };
const objects = new Map(); // "bucket/path" -> Buffer
const H = { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const body = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
http.createServer(async (req, res) => {
  const send = (code, obj, headers = H) => { res.writeHead(code, headers); res.end(Buffer.isBuffer(obj) ? obj : JSON.stringify(obj)); };
  if (req.method === "OPTIONS") return send(204, "");
  const u = new URL(req.url, "http://x");
  const p = decodeURIComponent(u.pathname);
  if (p.startsWith("/auth/v1/user")) return send(200, user);
  if (p.startsWith("/storage/v1/bucket/")) return send(200, { id: p.split("/").pop(), name: p.split("/").pop(), public: false });
  let m;
  if (req.method === "POST" && (m = p.match(/^\/storage\/v1\/object\/upload\/sign\/(.+)$/))) {
    return send(200, { url: `/object/upload/sign/${m[1]}?token=tok-${Date.now()}` });
  }
  if (req.method === "PUT" && (m = p.match(/^\/storage\/v1\/object\/upload\/sign\/(.+)$/))) {
    const raw = await body(req);
    // supabase-js sends a blob as multipart form data; keep the JPEG part.
    const start = raw.indexOf(Buffer.from([0xff, 0xd8]));
    const end = raw.lastIndexOf(Buffer.from([0xff, 0xd9]));
    objects.set(m[1], start >= 0 && end > start ? raw.subarray(start, end + 2) : raw);
    console.log("stored", m[1], objects.get(m[1]).length, "bytes");
    return send(200, { Key: m[1] });
  }
  if (req.method === "POST" && (m = p.match(/^\/storage\/v1\/object\/sign\/([^/]+)$/))) {
    const { paths } = JSON.parse((await body(req)).toString());
    return send(200, paths.map((path) => ({ path, error: objects.has(`${m[1]}/${path}`) ? null : "not found", signedURL: `/object/sign/${m[1]}/${path}?token=t` })));
  }
  if (req.method === "GET" && (m = p.match(/^\/storage\/v1\/object\/sign\/(.+)$/))) {
    const obj = objects.get(m[1]);
    return obj ? send(200, obj, { "content-type": "image/jpeg", "access-control-allow-origin": "*" }) : send(404, { error: "not found" });
  }
  if (req.method === "POST" && (m = p.match(/^\/storage\/v1\/object\/list\/(.+)$/))) {
    const { prefix } = JSON.parse((await body(req)).toString());
    const names = [...objects.keys()].filter((k) => k.startsWith(`${m[1]}/${prefix}/`)).map((k) => ({ name: k.split("/").pop(), id: k }));
    return send(200, names);
  }
  if (req.method === "DELETE" && (m = p.match(/^\/storage\/v1\/object\/([^/]+)$/))) {
    const { prefixes } = JSON.parse((await body(req)).toString());
    for (const x of prefixes) objects.delete(`${m[1]}/${x}`);
    return send(200, prefixes.map((name) => ({ name })));
  }
  console.log("unhandled", req.method, req.url);
  send(200, {});
}).listen(54321, "127.0.0.1", () => console.log("fake supabase on 54321"));
