// Run: node --test tests/*.test.*js
import test from "node:test";
import assert from "node:assert/strict";
import worker, { Usage } from "../server/worker.mjs";

const IMG = "gemini-nano-banana-3", TEXT = "gemini-3.5-flash-lite";

function setup(vars = {}, reply = () => new Response('{"candidates":[]}', { status: 200 })) {
  const data = new Map();
  const usage = new Usage({ storage: { get: async (k) => structuredClone(data.get(k)), put: async (k, v) => void data.set(k, structuredClone(v)) } });
  const env = {
    GEMINI_API_KEY: "SECRET-KEY", ACCESS_CODE: "mã nhà mình", DAILY_IMAGE_LIMIT: "2",
    USAGE: { idFromName: (n) => n, get: () => ({ fetch: (u, i) => usage.fetch(new Request(u, i)) }) }, ...vars,
  };
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init, body: await new Response(init.body).text() }); return reply(); };
  const call = (path, { code, ip = "1.1.1.1", body, length } = {}) => worker.fetch(new Request("https://x" + path, {
    method: body === undefined ? "GET" : "POST", body,
    headers: { "cf-connecting-ip": ip, ...(code !== undefined && { "x-access-code": encodeURIComponent(code) }),
      ...(body !== undefined && { "content-length": String(length ?? body.length) }) },
  }), env);
  return { call, calls, data };
}
const good = { code: "mã nhà mình", body: '{"a":1}' };
const codeOf = async (res) => (await res.json()).error.status;

test("status announces shared mode and checks codes", async () => {
  const { call } = setup();
  assert.deepEqual(await (await call("/api/status")).json(), { shared: true });
  assert.equal((await call("/api/status", { code: "mã nhà mình" })).status, 200);
  assert.equal((await call("/api/status", { code: "sai" })).status, 401);
});

test("valid call is forwarded with the server key, which never reaches the client", async () => {
  const { call, calls } = setup();
  const res = await call(`/api/generate/${IMG}`, good);
  assert.equal(res.status, 200);
  assert.match(calls[0].url, new RegExp(`/${IMG}:generateContent$`));
  assert.equal(calls[0].init.headers["x-goog-api-key"], "SECRET-KEY");
  assert.equal(calls[0].body, '{"a":1}');
  assert.doesNotMatch(JSON.stringify([...res.headers]) + (await res.text()), /SECRET-KEY/);
});

test("missing or wrong code, unknown model and oversized body never reach Google", async () => {
  const { call, calls } = setup();
  assert.equal((await call(`/api/generate/${IMG}`, { body: "{}" })).status, 401);
  assert.equal((await call(`/api/generate/${IMG}`, { body: "{}", code: "sai" })).status, 401);
  assert.equal((await call("/api/generate/gemini-expensive", good)).status, 400);
  assert.equal((await call(`/api/generate/${IMG}`, { ...good, length: 30_000_000 })).status, 413);
  assert.equal(calls.length, 0);
});

test("daily image limit is enforced; analysis is counted separately", async () => {
  const { call, calls } = setup();
  const r = [];
  for (let i = 0; i < 3; i++) r.push(await call(`/api/generate/${IMG}`, good));
  assert.deepEqual(r.map((x) => x.status), [200, 200, 429]);
  assert.equal(await codeOf(r[2]), "APP_LIMIT");
  assert.equal((await call(`/api/generate/${TEXT}`, good)).status, 200);
  assert.equal(calls.length, 3);
});

test("failed Google calls don't use up the quota", async () => {
  const { call, data } = setup({}, () => new Response('{"error":{}}', { status: 503 }));
  for (let i = 0; i < 4; i++) assert.equal((await call(`/api/generate/${IMG}`, good)).status, 503);
  assert.equal(data.get("usage").image, 0);
});

test("too many wrong codes block that address only, even with the right code", async () => {
  const { call } = setup();
  for (let i = 0; i < 20; i++) await call("/api/status", { code: "sai" + i });
  assert.equal(await codeOf(await call("/api/status", { code: "mã nhà mình" })), "APP_BLOCKED");
  assert.equal((await call("/api/status", { code: "mã nhà mình", ip: "2.2.2.2" })).status, 200);
});

test("missing secrets fail closed", async () => {
  for (const v of [{ ACCESS_CODE: "" }, { GEMINI_API_KEY: undefined }]) {
    const { call, calls } = setup(v);
    assert.equal(await codeOf(await call(`/api/generate/${IMG}`, { code: "", body: "{}" })), "APP_NOT_CONFIGURED");
    assert.equal(calls.length, 0);
  }
});
