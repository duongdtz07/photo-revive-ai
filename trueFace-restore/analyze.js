/* =========================================================
 * Photo analysis — what kind of photo is this?
 *  - localStats(): instant, offline pixel statistics (B&W / sepia / color, low-res)
 *  - analyzeWithAI(): one cheap call to a Gemini text model that returns JSON
 *    (people count, damage, era…). Optional: any failure falls back to localStats.
 * Pure helpers are exported for Node tests (window.PhotoAnalysis in the browser).
 * ======================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PhotoAnalysis = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const ANALYSIS_MODEL = "gemini-3.5-flash-lite";
  const LOW_RES_SIDE = 900; // long side below this → treat as low resolution
  const COLORS = ["bw", "sepia", "faded_color", "color"];
  const DAMAGE = ["none", "light", "moderate", "heavy"];
  const BLUR = ["none", "light", "heavy"];
  const KINDS = ["photo", "painting", "drawing"];

  /**
   * @param {Uint8ClampedArray|number[]} rgba  pixel data (ideally a small thumbnail)
   * @param {number} origW  original width  (for low-res detection)
   * @param {number} origH  original height
   */
  function localStats(rgba, origW, origH) {
    let n = 0, chromaSum = 0, satSum = 0, chromatic = 0, warm = 0, hx = 0, hy = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min;
      n++; chromaSum += c; satSum += max ? c / max : 0;
      if (c < 14 || max < 25) continue; // near-grey or near-black: no reliable hue
      chromatic++;
      let h; // hue in degrees
      if (max === r) h = (60 * ((g - b) / c) + 360) % 360;
      else if (max === g) h = 60 * ((b - r) / c) + 120;
      else h = 60 * ((r - g) / c) + 240;
      if (h >= 8 && h <= 60) warm++;
      hx += Math.cos((h * Math.PI) / 180); hy += Math.sin((h * Math.PI) / 180);
    }
    const meanChroma = n ? chromaSum / n : 0;
    const meanSat = n ? satSum / n : 0;
    const chromaticShare = n ? chromatic / n : 0;
    const warmShare = chromatic ? warm / chromatic : 0;
    // Circular spread of hue: ~0° for a toned monochrome print, large for a real colour photo.
    const R = chromatic ? Math.hypot(hx, hy) / chromatic : 0;
    const hueSpread = R > 0 ? (Math.sqrt(-2 * Math.log(Math.min(1, R))) * 180) / Math.PI : 180;
    let color;
    if (meanChroma < 7 || chromaticShare < 0.04) color = "bw";
    else if (warmShare > 0.9 && hueSpread < 12) color = "sepia";
    else if (meanSat < 0.18) color = "faded_color";
    else color = "color";
    const lowRes = Math.max(origW || 0, origH || 0) > 0 && Math.max(origW, origH) < LOW_RES_SIDE;
    return { color, lowRes, width: origW, height: origH, meanChroma: Math.round(meanChroma), source: "local" };
  }

  const notes = (v) => (Array.isArray(v) ? v : [])
    .filter((t) => typeof t === "string").map((t) => t.replace(/\s+/g, " ").trim())
    .filter((t) => t && t.length <= 200).slice(0, 8);
  const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);

  /** Merge an AI JSON reply with the local stats; tolerate missing/garbage fields. */
  function normalizeAnalysis(ai, local) {
    const out = { ...(local || {}) };
    if (!ai || typeof ai !== "object") return out;
    out.source = "ai";
    out.kind = pick(ai.kind, KINDS, "photo");
    // Pixel stats are exact about pure greyscale; the model is better at sepia vs faded colour.
    if (local?.color !== "bw") out.color = pick(ai.color, COLORS, local?.color || "color");
    const pc = Number(ai.peopleCount);
    out.peopleCount = Number.isFinite(pc) ? Math.max(0, Math.min(60, Math.round(pc))) : null;
    out.facesSmall = !!ai.facesSmall && out.peopleCount > 0;
    out.damage = pick(ai.damage, DAMAGE, "none");
    out.damageTypes = Array.isArray(ai.damageTypes)
      ? ai.damageTypes.filter((t) => typeof t === "string" && t.length < 40).slice(0, 6) : [];
    out.blur = pick(ai.blur, BLUR, "none");
    out.era = typeof ai.era === "string" && ai.era.length < 30 ? ai.era.trim() : "";
    out.summary = typeof ai.summary === "string" ? ai.summary.trim().slice(0, 200) : "";
    out.repair = notes(ai.repair);
    out.keep = notes(ai.keep);
    return out;
  }

  /** Short Vietnamese label for the UI chip. */
  function label(a) {
    if (!a) return "";
    const parts = [];
    if (a.kind === "painting") parts.push("tranh vẽ");
    else if (a.kind === "drawing") parts.push("tranh/phác họa");
    parts.push({ bw: "ảnh đen trắng", sepia: "ảnh nâu đỏ (sepia)", faded_color: "ảnh màu bị phai", color: "ảnh màu" }[a.color] || "ảnh");
    if (a.peopleCount === 0) parts.push("không có người");
    else if (a.peopleCount === 1) parts.push("1 người");
    else if (a.peopleCount > 1) parts.push(`${a.peopleCount} người`);
    if (a.damage && a.damage !== "none") parts.push({ light: "hỏng nhẹ", moderate: "hỏng vừa", heavy: "hỏng nặng" }[a.damage]);
    if (a.lowRes) parts.push("độ phân giải thấp");
    return parts.join(" · ");
  }

  const SCHEMA = {
    type: "OBJECT",
    properties: {
      kind: { type: "STRING", enum: KINDS },
      color: { type: "STRING", enum: COLORS, description: "bw = black-and-white/greyscale; sepia = brown/yellow monochrome; faded_color = color photo with faded or shifted colors" },
      peopleCount: { type: "INTEGER", description: "number of people whose faces are visible" },
      facesSmall: { type: "BOOLEAN", description: "true if the faces are small (less than ~1/10 of image height) or very blurry" },
      damage: { type: "STRING", enum: DAMAGE },
      damageTypes: { type: "ARRAY", items: { type: "STRING" }, description: "e.g. scratches, dust, creases, tears, missing corner, stains, water damage, fading, mold" },
      blur: { type: "STRING", enum: BLUR },
      era: { type: "STRING", description: "approximate decade, e.g. 1960s; empty if unsure" },
      summary: { type: "STRING", description: "one short neutral sentence describing the scene, people (approximate age, clothing) and setting; no names, no guesses about identity" },
      repair: { type: "ARRAY", items: { type: "STRING" }, description: "Vietnamese. Up to 8 short notes, each one specific piece of damage and where it is" },
      keep: { type: "ARRAY", items: { type: "STRING" }, description: "Vietnamese. Up to 8 short notes, each one distinctive detail that a restoration must not change" },
    },
    required: ["kind", "color", "peopleCount", "facesSmall", "damage", "blur", "repair", "keep"],
  };

  const ANALYSIS_PROMPT =
    "Analyze this image for a photo-restoration tool. Report only what you can see; be conservative. " +
    "Count people carefully, including partially visible ones whose face is shown.\n" +
    "Then write two lists of notes in Vietnamese for the person restoring it. Say where things are using the sides of the image " +
    "(for example 'bên trái ảnh').\n" +
    "repair: the most visible damage: cracks, scratches, stains, spots, haze, overexposed areas. Look closely at faces: a thin, straight line " +
    "that ignores the shape of the face is a scratch, not a wrinkle, and tiny scattered specks are dust, not moles. " +
    "If you cannot tell whether a mark is damage or part of the person, leave it out of both lists.\n" +
    "keep: what makes these people recognizable and is easily lost: eyelid shape, asymmetry, eye bags, wrinkles, lip shape, ears, hair, " +
    "then headwear, jewelry, collar, buttons. Describe only what is visible. Do not guess colors in a monochrome photo, and do not guess names, ethnicity or relationships.";

  /** Calls the Gemini text model: directly with `key`, or through `url` + `headers` (family server). Throws on any failure; caller falls back to local stats. */
  async function analyzeWithAI({ base64, mime, key, url, headers, signal, fetchImpl }) {
    const f = fetchImpl || fetch;
    const res = await f(url || `https://generativelanguage.googleapis.com/v1beta/models/${ANALYSIS_MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(headers || { "x-goog-api-key": key }) },
      signal,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: base64 } }, { text: ANALYSIS_PROMPT }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: SCHEMA,
          thinkingConfig: { thinkingLevel: "LOW" }, // a little thought makes the notes more precise
        },
      }),
    });
    if (!res.ok) throw new Error(`analysis HTTP ${res.status}`);
    const json = await res.json();
    const text = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    return JSON.parse(text);
  }

  return { localStats, normalizeAnalysis, analyzeWithAI, label, ANALYSIS_MODEL, LOW_RES_SIDE };
});
