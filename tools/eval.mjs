#!/usr/bin/env node
/* A/B quality check: old (v1) prompt vs new prompt on your own test photos.
 *
 *   GEMINI_API_KEY=... node tools/eval.mjs <folder-with-photos> [--runs 2] [--style auto] [--model gemini-nano-banana-3] [--out eval-out]
 *
 * For every photo it runs the v1 prompt and the new prompt `runs` times each,
 * saves the outputs and writes <out>/index.html: original | v1 results | new results.
 * Judge identity first (is it the same person?), then fidelity, then quality.
 * Each image costs one API call — 5 photos × 2 runs × 2 prompts = 20 calls.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const PromptBuilder = require("../trueFace-restore/prompt.js");
const PhotoAnalysis = require("../trueFace-restore/analyze.js");

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : def; };
const dir = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
const key = process.env.GEMINI_API_KEY;
if (!dir || !key) { console.error("Usage: GEMINI_API_KEY=... node tools/eval.mjs <folder> [--runs 2] [--style auto] [--model ...] [--out eval-out]"); process.exit(1); }
const runs = Number(opt("runs", 2));
const style = opt("style", "auto");
const model = opt("model", PromptBuilder.DEFAULTS.model);
const out = opt("out", "eval-out");
mkdirSync(out, { recursive: true });

/** The v1 prompt for the default settings ("Tự động" + all 5 default options), for comparison. */
const V1_PROMPT = [
  "Fully restore this old photograph. Repair all damage (scratches, dust, stains, creases, tears, missing areas), remove noise and blur, and recover sharp, natural detail. If the photo is black-and-white, sepia or faded, colorize it with natural, realistic, period-appropriate colors. Restore faces with realistic detail while keeping each person's exact identity, expression and pose. The result should look like a high-quality modern photograph of the same moment.",
  "Strictly preserve the original facial features, proportions and identity — do not beautify, slim, or change the face shape, eyes, nose or mouth.",
  "The people are Vietnamese / East Asian with black hair and natural Asian skin tone; keep Asian facial features.",
  "Redraw the hair with fine, realistic individual strands and natural volume.",
  "Redraw the clothing clearly with realistic fabric texture, folds and stitching, keeping the same style of garment.",
  "Make the background clean and sharp, restoring its details.",
  "Keep the same composition, framing and pose as the original. Output a single photorealistic restored image with no text, watermark, border or frame.",
].join("\n");

const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

async function generate(base64, mime, prompt) {
  const imageConfig = PromptBuilder.imageConfigFor(model, { size: "2K" });
  const generationConfig = { responseModalities: ["TEXT", "IMAGE"] };
  if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: base64 } }, { text: prompt }] }], generationConfig }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${json.error?.message || ""}`);
  const part = (json.candidates?.[0]?.content?.parts || []).reverse().find((p) => p.inlineData && !p.thought);
  if (!part) throw new Error("no image: " + (json.candidates?.[0]?.finishReason || "unknown"));
  return part.inlineData;
}

const rows = [];
for (const file of readdirSync(dir).filter((f) => MIME[extname(f).toLowerCase()])) {
  const mime = MIME[extname(file).toLowerCase()];
  const buf = readFileSync(join(dir, file));
  const base64 = buf.toString("base64");
  const name = basename(file, extname(file));
  writeFileSync(join(out, `${name}__original${extname(file)}`), buf);

  let analysis = null;
  try { analysis = PhotoAnalysis.normalizeAnalysis(await PhotoAnalysis.analyzeWithAI({ base64, mime, key }), {}); }
  catch (e) { console.warn(`[${name}] analysis failed: ${e.message}`); }
  const newPrompt = PromptBuilder.buildPrompt({ ...PromptBuilder.DEFAULTS, style }, analysis);
  writeFileSync(join(out, `${name}__prompt-new.txt`), newPrompt);

  const row = { name, original: `${name}__original${extname(file)}`, label: PhotoAnalysis.label(analysis), v1: [], v2: [] };
  for (const [variant, prompt] of [["v1", V1_PROMPT], ["v2", newPrompt]]) {
    for (let r = 1; r <= runs; r++) {
      try {
        const img = await generate(base64, mime, prompt);
        const ext = img.mimeType === "image/jpeg" ? "jpg" : "png";
        const f = `${name}__${variant}_${r}.${ext}`;
        writeFileSync(join(out, f), Buffer.from(img.data, "base64"));
        row[variant].push(f);
        console.log(`[${name}] ${variant} run ${r} ✓`);
      } catch (e) {
        row[variant].push(null);
        console.warn(`[${name}] ${variant} run ${r} ✗ ${e.message}`);
      }
    }
  }
  rows.push(row);
}

const cell = (f) => (f ? `<a href="${f}"><img src="${f}"></a>` : `<div class="fail">failed</div>`);
writeFileSync(join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>Restoration A/B</title>
<style>body{font-family:system-ui;margin:20px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px;vertical-align:top}
img{width:260px;display:block}.fail{width:260px;color:#a00}</style>
<h1>Restoration A/B — model ${model}, style ${style}</h1>
<p>Judge in order: 1) same person? 2) same photo (composition, clothes, background)? 3) quality. A pretty result with a changed face is a failure.</p>
<table><tr><th>Original</th><th>v1 prompt</th><th>new prompt</th></tr>
${rows.map((r) => `<tr><td>${cell(r.original)}<small>${r.name}<br>${r.label}</small></td><td>${r.v1.map(cell).join("")}</td><td>${r.v2.map(cell).join("")}</td></tr>`).join("\n")}
</table>`);
console.log(`\nOpen ${join(out, "index.html")}`);
