/* Cloudflare Worker for family sharing: serves trueFace-restore/ and forwards AI calls to Gemini.
 *  - The Gemini key lives only here (secret GEMINI_API_KEY); browsers never receive it.
 *  - Visitors prove themselves with a shared access code (secret ACCESS_CODE).
 *  - A Durable Object counts images per day (Vietnam time), so spending has a ceiling.
 * Request bodies are streamed, never parsed: photos are large and the free plan allows little CPU time.
 */
import PromptBuilder from "../trueFace-restore/prompt.js";
import PhotoAnalysis from "../trueFace-restore/analyze.js";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_BODY = 25_000_000;
const MAX_WRONG_CODES = 20;   // per IP per day
const ANALYSES_PER_IMAGE = 3; // photo analysis is far cheaper than an image, so its cap is looser
const IMAGE_MODELS = new Set(PromptBuilder.MODELS.map((m) => m.id));

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
/** Same shape as Gemini errors; the APP_ prefix tells app.js to show the message as is. */
const fail = (status, code, message) => json(status, { error: { status: "APP_" + code, message } });

const DENIED = {
  blocked: () => fail(429, "BLOCKED", "Nhập sai mã truy cập quá nhiều lần. Hãy thử lại vào ngày mai."),
  denied: () => fail(401, "DENIED", "Mã truy cập không đúng. Hãy hỏi lại người quản lý."),
  limit: () => fail(429, "LIMIT", "Hôm nay cả nhà đã dùng hết số ảnh cho phép. Hãy quay lại vào ngày mai."),
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/status" && request.method === "GET") return status(request, env);
    const m = pathname.match(/^\/api\/generate\/([\w.-]+)$/);
    if (m && request.method === "POST") return generate(request, env, m[1]);
    return fail(404, "NOT_FOUND", "Không tìm thấy.");
  },
};

/** Tells the page it runs in shared mode and, when a code is sent, whether that code is right. */
async function status(request, env) {
  if (!request.headers.get("x-access-code")) return json(200, { shared: true });
  if (!configured(env)) return notConfigured();
  const r = await authorize(request, env, null);
  return r.result === "ok" ? json(200, { shared: true, ok: true }) : DENIED[r.result]();
}

async function generate(request, env, model) {
  if (!configured(env)) return notConfigured();
  const kind = IMAGE_MODELS.has(model) ? "image" : model === PhotoAnalysis.ANALYSIS_MODEL ? "analysis" : null;
  if (!kind) return fail(400, "MODEL", "Mô hình này không được phép dùng.");
  const length = Number(request.headers.get("content-length"));
  if (!length) return fail(411, "LENGTH", "Yêu cầu không hợp lệ.");
  if (length > MAX_BODY) return fail(413, "TOO_LARGE", "Ảnh quá lớn để gửi. Hãy thử ảnh nhỏ hơn.");

  const auth = await authorize(request, env, kind);
  if (auth.result !== "ok") return DENIED[auth.result]();

  let upstream;
  try {
    upstream = await fetch(`${env.GEMINI_BASE || GEMINI}/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: request.body,
      duplex: "half", // required by Node (tests); Workers ignores it
    });
  } catch {
    await usage(env, { op: "refund", kind, day: auth.day });
    return fail(502, "UPSTREAM", "Không kết nối được tới Google. Hãy thử lại.");
  }
  if (!upstream.ok) await usage(env, { op: "refund", kind, day: auth.day }); // failed calls aren't billed
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("content-type") || "application/json", "Cache-Control": "no-store" },
  });
}

const configured = (env) => !!env.GEMINI_API_KEY && !!env.ACCESS_CODE;
const notConfigured = () => fail(503, "NOT_CONFIGURED", "Máy chủ chưa được cài đặt xong. Hãy báo người quản lý.");

async function authorize(request, env, kind) {
  let code = "";
  try { code = decodeURIComponent(request.headers.get("x-access-code") || ""); } catch { /* malformed → wrong code */ }
  const valid = await sameText(code.trim(), env.ACCESS_CODE.trim());
  const images = Number(env.DAILY_IMAGE_LIMIT) || 50;
  return usage(env, {
    op: "take", kind, valid,
    ip: request.headers.get("cf-connecting-ip") || "unknown",
    limit: kind === "analysis" ? images * ANALYSES_PER_IMAGE : images,
  });
}

/** Compare digests so timing doesn't reveal how much of the code was right. */
async function sameText(a, b) {
  const digest = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function usage(env, msg) {
  const stub = env.USAGE.get(env.USAGE.idFromName("family"));
  return (await stub.fetch("https://usage/", { method: "POST", body: JSON.stringify(msg) })).json();
}

/** One instance for the whole family; Durable Objects keep read-then-write safe under parallel requests. */
export class Usage {
  constructor(state) { this.storage = state.storage; }

  async fetch(request) {
    const { op, kind, valid, ip, limit, day } = await request.json();
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    let u = await this.storage.get("usage");
    if (u?.day !== today) u = { day: today, image: 0, analysis: 0, wrong: {} };

    let result = "ok";
    if (op === "refund") {
      if (day === today) u[kind] = Math.max(0, u[kind] - 1);
    } else if ((u.wrong[ip] || 0) >= MAX_WRONG_CODES) {
      return Response.json({ result: "blocked" });
    } else if (!valid) {
      if (ip in u.wrong || Object.keys(u.wrong).length < 1000) u.wrong[ip] = (u.wrong[ip] || 0) + 1;
      result = "denied";
    } else if (!kind) {
      return Response.json({ result });
    } else if (u[kind] >= limit) {
      return Response.json({ result: "limit" });
    } else {
      u[kind]++;
    }
    await this.storage.put("usage", u);
    return Response.json({ result, day: today });
  }
}
