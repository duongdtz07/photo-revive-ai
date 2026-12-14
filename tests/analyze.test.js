// Run: node --test tests/*.test.*js
const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../trueFace-restore/analyze.js");

/** Build RGBA pixels from a generator (i → [r,g,b]). */
function pixels(n, fn) {
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { const [r, g, b] = fn(i); out.set([r, g, b, 255], i * 4); }
  return out;
}

test("greyscale photo → bw", () => {
  const px = pixels(4000, (i) => { const v = (i * 7) % 256; return [v, v, v]; });
  assert.equal(A.localStats(px, 1200, 900).color, "bw");
});

test("near-grey with slight scanner noise → bw", () => {
  const px = pixels(4000, (i) => { const v = 40 + (i % 180); return [v + (i % 3), v, v + ((i >> 1) % 3)]; });
  assert.equal(A.localStats(px, 1200, 900).color, "bw");
});

test("sepia monochrome → sepia", () => {
  // brown/yellow tones of varying brightness
  const px = pixels(4000, (i) => { const t = 0.3 + (i % 70) / 100; return [Math.round(200 * t), Math.round(160 * t), Math.round(110 * t)]; });
  assert.equal(A.localStats(px, 1200, 900).color, "sepia");
});

test("varied saturated colours → color", () => {
  const palette = [[220, 40, 40], [40, 180, 60], [40, 70, 220], [230, 200, 50], [120, 60, 160]];
  const px = pixels(5000, (i) => palette[i % palette.length]);
  assert.equal(A.localStats(px, 1200, 900).color, "color");
});

test("washed-out colours → faded_color", () => {
  const palette = [[170, 150, 150], [150, 170, 155], [150, 155, 175], [175, 170, 150]];
  const px = pixels(5000, (i) => palette[i % palette.length]);
  assert.equal(A.localStats(px, 1200, 900).color, "faded_color");
});

test("low resolution detection", () => {
  const px = pixels(10, () => [128, 128, 128]);
  assert.equal(A.localStats(px, 640, 480).lowRes, true);
  assert.equal(A.localStats(px, 1600, 1200).lowRes, false);
});

test("normalizeAnalysis keeps local bw, clamps and sanitises AI fields", () => {
  const local = { color: "bw", lowRes: true, width: 600, height: 400, source: "local" };
  const a = A.normalizeAnalysis({ kind: "photo", color: "sepia", peopleCount: 3.4, facesSmall: true, damage: "heavy", damageTypes: ["tears", 5, "x".repeat(80)], blur: "weird", era: "1950s", summary: " A family. " }, local);
  assert.equal(a.color, "bw");          // pixel stats win for pure greyscale
  assert.equal(a.peopleCount, 3);
  assert.equal(a.facesSmall, true);
  assert.equal(a.damage, "heavy");
  assert.deepEqual(a.damageTypes, ["tears"]);
  assert.equal(a.blur, "none");
  assert.equal(a.lowRes, true);
  assert.equal(a.summary, "A family.");
  assert.equal(a.source, "ai");
});

test("normalizeAnalysis uses AI colour when local is not bw; tolerates garbage", () => {
  assert.equal(A.normalizeAnalysis({ color: "sepia" }, { color: "faded_color" }).color, "sepia");
  assert.equal(A.normalizeAnalysis({ color: "purple" }, { color: "color" }).color, "color");
  assert.equal(A.normalizeAnalysis({ peopleCount: "many" }, {}).peopleCount, null);
  assert.equal(A.normalizeAnalysis({ peopleCount: 0, facesSmall: true }, {}).facesSmall, false);
  assert.deepEqual(A.normalizeAnalysis(null, { color: "bw" }), { color: "bw" });
});

test("Vietnamese label", () => {
  assert.equal(A.label({ color: "bw", peopleCount: 3, damage: "moderate", lowRes: true }), "ảnh đen trắng · 3 người · hỏng vừa · độ phân giải thấp");
  assert.equal(A.label({ kind: "painting", color: "color", peopleCount: 0 }), "tranh vẽ · ảnh màu · không có người");
  assert.equal(A.label(null), "");
});

test("analyzeWithAI sends a JSON-schema request and parses the reply", async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: JSON.parse(init.body), headers: init.headers };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"kind":"photo","color":"bw","peopleCount":2,"facesSmall":false,"damage":"light","blur":"none"}' }] } }] }) };
  };
  const r = await A.analyzeWithAI({ base64: "AAAA", mime: "image/jpeg", key: "k", fetchImpl });
  assert.equal(r.peopleCount, 2);
  assert.match(sent.url, new RegExp(`${A.ANALYSIS_MODEL}:generateContent$`));
  assert.equal(sent.headers["x-goog-api-key"], "k");
  assert.equal(sent.body.generationConfig.responseMimeType, "application/json");
  assert.ok(sent.body.generationConfig.responseSchema.properties.peopleCount);
  assert.equal(sent.body.contents[0].parts[0].inline_data.data, "AAAA");
});

test("analyzeWithAI throws on HTTP error (caller falls back)", async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, json: async () => ({}) });
  await assert.rejects(A.analyzeWithAI({ base64: "A", mime: "image/jpeg", key: "k", fetchImpl }), /HTTP 400/);
});

test("warm but multi-hued colour portrait is not mistaken for sepia", () => {
  const palette = [[210, 160, 130], [200, 150, 120], [60, 60, 140], [40, 120, 60], [230, 220, 210]];
  const px = pixels(5000, (i) => palette[i % palette.length]);
  assert.notEqual(A.localStats(px, 1200, 900).color, "sepia");
});

test("photo notes are trimmed, limited and tolerate garbage", () => {
  const a = A.normalizeAnalysis({ repair: ["  Vết nứt\n bên trái ", 5, "", "x".repeat(300)], keep: Array(12).fill("Tai") }, {});
  assert.deepEqual(a.repair, ["Vết nứt bên trái"]);
  assert.equal(a.keep.length, 8);
  assert.deepEqual(A.normalizeAnalysis({ keep: "nope" }, {}).keep, []);
});
