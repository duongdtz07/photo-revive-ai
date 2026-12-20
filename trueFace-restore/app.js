/* =========================================================
 * Phục Chế Ảnh Cũ — restores old photos with Gemini image models.
 * Two ways to run, detected at startup (see "Connection"):
 *  - own key: static page; the API key is kept only in this browser's localStorage.
 *  - family server (server/worker.mjs): the key stays on the server, visitors enter an access code.
 *
 * prompt.js   → PromptBuilder (modes, options, structured prompt)
 * analyze.js  → PhotoAnalysis (B&W/sepia detection, people/damage analysis)
 * ======================================================= */

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_INPUT_SIDE = 3072;              // downscale bigger uploads before sending
const MAX_INPUT_B64 = 9_000_000;          // keep each inline image well under the 20 MB request cap
const REQUEST_TIMEOUT_MS = 180_000;       // give up after 3 minutes
const ANALYSIS_TIMEOUT_MS = 30_000;
const ANALYSIS_WAIT_MS = 12_000;          // how long "Phục chế" waits for a running analysis
const PREFS_KEY = "pc_prefs";
const KEY_KEY = "gemini_api_key";
const CODE_KEY = "access_code";
const { MODES, INTENSITIES, OPTIONS, MODELS, DEFAULTS } = PromptBuilder;

/* ---------- State ---------- */
const prefs = PromptBuilder.migratePrefs(safeJson(localStorage.getItem(PREFS_KEY)));
const state = {
  gender: null,
  source: null,    // the photo the user uploaded: identity reference for chained edits
  original: null,  // current input image { dataUrl, mime, base64, w, h }
  analysis: null,  // see analyze.js
  analysisPending: null, // Promise while the AI analysis runs
  analysisToken: 0,
  promptEdited: false,
  results: [],     // [{ dataUrl, saved }]
  current: -1,
  busy: false,
  abort: null,
};

const $ = (id) => document.getElementById(id);
function safeJson(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }
function savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); }
const hasUnsaved = () => state.results.some((r) => !r.saved);
const isContinuing = () => !!state.source && !!state.original && state.source !== state.original;

/* =========================================================
 * Connection: own API key, or the family server
 * ======================================================= */
let shared = null; // null = not known yet
/** Cached once certain; a network failure is retried on the next call. */
async function detectServer() {
  if (shared !== null) return;
  if (location.protocol === "file:") { shared = false; return; }
  try {
    const res = await fetch("api/status");
    if (res.ok) shared = (await res.json().catch(() => ({}))).shared === true;
    else if (res.status === 404) shared = false;
  } catch { /* offline: stay unknown */ }
}
const credential = () => localStorage.getItem(shared ? CODE_KEY : KEY_KEY);
function connection(model) {
  return shared
    ? { url: `api/generate/${model}`, headers: { "x-access-code": encodeURIComponent(credential() || "") } }
    : { url: `${API_BASE}/${model}:generateContent`, headers: { "x-goog-api-key": credential() || "" } };
}

/* =========================================================
 * Build UI
 * ======================================================= */
function buildStyles() {
  const box = $("styles");
  MODES.forEach((s) => {
    const b = document.createElement("button");
    b.className = "style-card" + (s.full ? " full" : "");
    b.dataset.id = s.id;
    b.innerHTML =
      `<span class="ic">${s.icon}</span><span><span class="t">${s.title}` +
      (s.badge ? `<span class="badge">${s.badge}</span>` : "") +
      `</span><span class="d">${s.desc}</span></span>`;
    b.onclick = () => { prefs.style = s.id; savePrefs(); syncStyles(); updatePromptPreview(); };
    box.appendChild(b);
  });
  syncStyles();
}
function syncStyles() {
  document.querySelectorAll(".style-card").forEach((b) => {
    const on = b.dataset.id === prefs.style;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on);
  });
}

function buildIntensity() {
  const box = $("intensity");
  INTENSITIES.forEach((it) => {
    const b = document.createElement("button");
    b.className = "seg";
    b.dataset.intensity = it.id;
    b.textContent = it.label;
    b.title = it.desc;
    b.onclick = () => { prefs.intensity = it.id; savePrefs(); syncIntensity(); updatePromptPreview(); };
    box.appendChild(b);
  });
  syncIntensity();
}
function syncIntensity() {
  document.querySelectorAll("[data-intensity]").forEach((b) => {
    const on = b.dataset.intensity === prefs.intensity;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on);
  });
  const it = INTENSITIES.find((x) => x.id === prefs.intensity);
  $("intensityHint").textContent = it ? it.desc : "";
}

function buildOptions() {
  const box = $("options");
  OPTIONS.forEach((o) => {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" value="${o.id}" /> <span>${o.label} <span class="muted">— ${o.hint}</span></span>`;
    const cb = l.querySelector("input");
    cb.checked = prefs.options.includes(o.id);
    cb.onchange = () => {
      prefs.options = [...document.querySelectorAll("#options input:checked")].map((i) => i.value);
      savePrefs(); updatePromptPreview();
    };
    box.appendChild(l);
  });
}

function bindSelects() {
  MODELS.forEach((m) => $("model").add(new Option(m.label, m.id)));
  ["model", "size", "finalSize", "aspect", "count", "people"].forEach((id) => {
    $(id).value = prefs[id];
    if (!$(id).value) $(id).value = DEFAULTS[id];
    $(id).onchange = () => { prefs[id] = $(id).value; savePrefs(); updatePromptPreview(); syncFinalButton(); };
  });
}

document.querySelectorAll("[data-gender]").forEach((b) => {
  b.onclick = () => {
    state.gender = state.gender === b.dataset.gender ? null : b.dataset.gender;
    document.querySelectorAll("[data-gender]").forEach((x) =>
      x.classList.toggle("active", x.dataset.gender === state.gender));
    updatePromptPreview();
  };
});

/* =========================================================
 * Prompt
 * ======================================================= */
function currentConfig() {
  return {
    style: prefs.style,
    intensity: prefs.intensity,
    options: prefs.options,
    people: prefs.people,
    gender: state.gender,
    age: $("age").value,
    notes: $("extraPrompt").value,
    avoid: $("negativePrompt").value,
    repair: $("noteRepair").value,
    keep: $("noteKeep").value,
    continuing: isContinuing(),
  };
}
function buildPrompt(target = "api") {
  return PromptBuilder.buildPrompt(currentConfig(), state.analysis, { target });
}
/** The prompt actually sent: the user's hand-edited text if any, else the generated one. */
function finalPrompt(target = "api") {
  if (state.promptEdited) {
    const t = $("promptEdit").value.trim();
    if (t) return target === "web" && !/^please edit the image/i.test(t)
      ? "Please edit the image I attached and give me back the edited image (an image, not a description).\n\n" + t
      : t;
  }
  return buildPrompt(target);
}
function updatePromptPreview() {
  if (!state.promptEdited) $("promptEdit").value = buildPrompt("api");
  $("promptEditedBadge").hidden = !state.promptEdited;
  $("btnPromptReset").hidden = !state.promptEdited;
}
$("promptEdit").addEventListener("input", () => {
  state.promptEdited = true;
  $("promptEditedBadge").hidden = false;
  $("btnPromptReset").hidden = false;
});
$("btnPromptReset").onclick = () => { state.promptEdited = false; updatePromptPreview(); };
["extraPrompt", "negativePrompt", "age", "noteRepair", "noteKeep"].forEach((id) => $(id).addEventListener("input", updatePromptPreview));

/* =========================================================
 * Loading the original photo
 * ======================================================= */
function pickFile() { $("fileInput").click(); }

function loadFile(file) {
  if (!file) return;
  if (!file.type.startsWith("image/") && !/\.(heic|heif|tiff?)$/i.test(file.name))
    return toast("Tệp này không phải ảnh. Hãy chọn ảnh dạng JPG hoặc PNG.");
  if (hasUnsaved() && !confirm("Ảnh đã phục chế chưa được lưu về máy.\nVẫn muốn đổi sang ảnh khác?")) return;
  const reader = new FileReader();
  reader.onload = () => loadDataUrl(reader.result, { fresh: true, name: file.name });
  reader.readAsDataURL(file);
}

/**
 * Prepare an image for the API with as little loss as possible:
 * JPEG/WebP within limits are sent byte-for-byte (like uploading to Gemini web);
 * PNG is flattened onto white losslessly; anything too big is downscaled to JPEG q0.95.
 */
function prepareImage(img, src) {
  const mime = (src.match(/^data:([^;,]+)/) || [])[1] || "";
  const b64 = src.split(",")[1] || "";
  const fits = Math.max(img.width, img.height) <= MAX_INPUT_SIDE;
  if (fits && /^image\/(jpeg|webp)$/.test(mime) && b64.length <= MAX_INPUT_B64)
    return { dataUrl: src, mime, base64: b64, w: img.width, h: img.height };

  const scale = Math.min(1, MAX_INPUT_SIDE / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // transparent PNG → white, not black
  ctx.drawImage(img, 0, 0, w, h);
  let dataUrl = fits && mime === "image/png" ? c.toDataURL("image/png") : "";
  if (!dataUrl || dataUrl.length > MAX_INPUT_B64) dataUrl = c.toDataURL("image/jpeg", 0.95);
  const outMime = dataUrl.slice(5, dataUrl.indexOf(";"));
  return { dataUrl, mime: outMime, base64: dataUrl.split(",")[1], w, h };
}

/** Small thumbnail: pixel stats for local analysis + a light JPEG for the AI analysis call. */
function thumbnail(img, side) {
  const scale = Math.min(1, side / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { canvas: c, ctx, w, h };
}

/** fresh=true: a new photo (clears old results). fresh=false: continue editing a result. */
function loadDataUrl(src, { fresh, name = "" }) {
  const img = new Image();
  img.onload = () => {
    state.original = prepareImage(img, src);
    if (fresh) { state.source = state.original; state.promptEdited = false; }

    $("originalImg").src = state.original.dataUrl;
    $("originalImg").hidden = false;
    $("originalBox").classList.remove("empty");
    $("btnChange").hidden = false;
    $("btnPick").textContent = "✅ Đã chọn ảnh — bấm để đổi ảnh";
    $("btnPick").classList.add("done");

    runAnalysis(img, fresh);
    if (fresh) clearResults();
    else showResultEmpty();
  };
  img.onerror = () => toast(/\.(heic|heif|tiff?)$/i.test(name)
    ? "Trình duyệt này không mở được ảnh HEIC/TIFF. Hãy mở bằng Safari, hoặc chuyển ảnh sang JPG trước."
    : "Không mở được ảnh này. Hãy thử ảnh khác (JPG hoặc PNG).");
  img.src = src;
}

$("btnPick").onclick = pickFile;
$("btnChange").onclick = pickFile;
$("originalBox").onclick = () => { if (!state.original) pickFile(); };
$("fileInput").onchange = (e) => { loadFile(e.target.files[0]); e.target.value = ""; };

// Drag & drop anywhere, paste from clipboard
const ob = $("originalBox");
document.addEventListener("dragover", (e) => { e.preventDefault(); ob.classList.add("drag"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) ob.classList.remove("drag"); });
document.addEventListener("drop", (e) => {
  e.preventDefault(); ob.classList.remove("drag");
  if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
});
document.addEventListener("paste", (e) => {
  if (e.target.closest?.("textarea, input")) return; // pasting text into a field
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) loadFile(item.getAsFile());
});

/* =========================================================
 * Photo analysis (B&W? how many people? how damaged?)
 * ======================================================= */
function runAnalysis(img, fresh) {
  const token = ++state.analysisToken;
  const t = thumbnail(img, 256);
  const local = PhotoAnalysis.localStats(t.ctx.getImageData(0, 0, t.w, t.h).data, img.width, img.height);

  if (!fresh && state.analysis) {
    // Continuing an edit: people/damage info still applies, but colour and size may have changed.
    state.analysis = { ...state.analysis, color: local.color, lowRes: local.lowRes, width: local.width, height: local.height,
      damage: "light", damageTypes: [], blur: "none" };
    state.analysisPending = null;
    showAnalysis();
    return;
  }
  state.analysis = local;
  fillNotes(local);
  state.analysisPending = null;
  showAnalysis();

  if (!credential() && shared !== null) return;
  const small = thumbnail(img, 1536).canvas.toDataURL("image/jpeg", 0.9);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ANALYSIS_TIMEOUT_MS);
  $("analysis").classList.add("pending");
  state.analysisPending = detectServer()
    .then(() => credential() && PhotoAnalysis.analyzeWithAI({
      base64: small.split(",")[1], mime: "image/jpeg", signal: ctl.signal, ...connection(PhotoAnalysis.ANALYSIS_MODEL) }))
    .then((ai) => {
      if (!ai || token !== state.analysisToken) return;
      state.analysis = PhotoAnalysis.normalizeAnalysis(ai, local);
      fillNotes(state.analysis);
    })
    .catch((e) => console.warn("Photo analysis skipped:", e))
    .finally(() => {
      clearTimeout(timer);
      if (token !== state.analysisToken) return;
      state.analysisPending = null;
      $("analysis").classList.remove("pending");
      showAnalysis();
    });
}

/** Put the AI's notes for this photo into the editable boxes (hidden when there are none). */
function fillNotes({ repair = [], keep = [] }) {
  $("noteRepair").value = repair.join("\n");
  $("noteKeep").value = keep.join("\n");
  $("notesBox").hidden = !repair.length && !keep.length;
}

function showAnalysis() {
  const a = state.analysis;
  $("analysis").hidden = !a;
  $("analysisText").textContent = a ? PhotoAnalysis.label(a) : "";
  updatePromptPreview();
}

/* =========================================================
 * Gemini API
 * ======================================================= */
class ApiError extends Error {
  constructor(message, retryable = false) { super(message); this.retryable = retryable; }
}

const MAX_IMAGES_B64 = 18_000_000; // two inline images together, under the 20 MB request cap
const SIZE_RANK = { "1K": 1, "2K": 2, "4K": 4 };
const supportsSizes = (model) => !!MODELS.find((m) => m.id === model)?.sizes;
/** The size a request with these settings comes back at (models without sizes make only 1K). */
const outputSize = (model, size) => (supportsSizes(model) ? size : "1K");

/**
 * One generateContent call. images: [{ mime, base64 }], the image to edit first.
 * imageConfig: see PromptBuilder.imageConfigFor; without aspectRatio the model keeps the input's framing.
 */
async function callGemini({ prompt, images, model, imageConfig, signal }) {
  const { url, headers } = connection(model);
  const parts = images.map((im) => ({ inline_data: { mime_type: im.mime, data: im.base64 } }));
  parts.push({ text: prompt });

  const generationConfig = { responseModalities: ["TEXT", "IMAGE"] };
  if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig }),
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Không kết nối được Internet. Hãy kiểm tra mạng rồi bấm thử lại.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(friendlyApiError(res.status, json?.error, model), res.status >= 500 && json?.error?.status !== "APP_NOT_CONFIGURED");
  return extractImage(json);
}

/** Pull the image out of a response, or explain why there is none. */
function extractImage(json) {
  const cand = json.candidates?.[0];
  const parts = cand?.content?.parts || [];
  const imgPart = [...parts].reverse().find((p) => (p.inlineData || p.inline_data) && !p.thought);
  if (imgPart) {
    const d = imgPart.inlineData || imgPart.inline_data;
    return `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`;
  }
  const reason = cand?.finishReason || json.promptFeedback?.blockReason || "";
  if (/SAFETY|PROHIBITED|BLOCK|RECITATION|SPII/i.test(reason))
    throw new ApiError("AI từ chối xử lý ảnh này. Hãy thử chọn kiểu phục chế khác, hoặc cắt ảnh chỉ còn phần người.");
  const said = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(" ").trim();
  if (said)
    throw new ApiError(`AI trả lời bằng chữ thay vì ảnh: “${said.slice(0, 300)}”. Hãy bấm thử lại, hoặc ghi rõ yêu cầu trong "Yêu cầu thêm".`, true);
  throw new ApiError("AI chưa trả về ảnh. Hãy bấm thử lại.", true);
}

/** One automatic retry for transient failures (server busy, empty reply). */
async function callGeminiWithRetry(req) {
  try {
    return await callGemini(req);
  } catch (e) {
    if (!e.retryable || req.signal.aborted) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return callGemini(req);
  }
}

/* Translate Gemini API errors into plain Vietnamese with a concrete fix. */
function friendlyApiError(status, err = {}, model) {
  const msg = err.message || "";
  const st = err.status || "";
  if (st.startsWith("APP_")) return msg; // our own server already explains it in Vietnamese
  if (shared && (status === 403 || /api[ _]key|billing|limit:\s*0\b/i.test(msg)))
    return "Máy chủ đang gặp sự cố với tài khoản Google. Hãy báo người quản lý công cụ.";
  if (status === 429 || st === "RESOURCE_EXHAUSTED") {
    if (/limit:\s*0\b/.test(msg))
      return "API key chưa bật thanh toán nên không tạo được ảnh. Người cài đặt cần bật billing tại aistudio.google.com/apikey → \"Set up billing\".";
    const m = msg.match(/retry in ([\dhms.]+)/i);
    const when = m ? ` Thử lại sau khoảng ${formatRetry(m[1])}.` : " Đợi 1–2 phút rồi thử lại.";
    if (/per day|PerDay/i.test(msg)) return "Hôm nay đã dùng hết số lượt cho phép." + when;
    return "Bấm hơi nhanh, hệ thống cần nghỉ một chút." + when;
  }
  if (/API key not valid|API_KEY_INVALID/i.test(msg) || (status === 400 && /api key/i.test(msg)))
    return "API key không đúng. Bấm \"⚙ Cài đặt\" ở góc trên bên phải để nhập lại.";
  if (/expired/i.test(msg) && /key/i.test(msg))
    return "API key đã hết hạn. Tạo key mới tại aistudio.google.com/apikey rồi nhập lại trong \"⚙ Cài đặt\".";
  if (/location is not supported|not available in your country/i.test(msg))
    return "Google chưa hỗ trợ dịch vụ này ở khu vực mạng hiện tại.";
  if (/billing/i.test(msg))
    return "API key chưa bật thanh toán. Bật tại aistudio.google.com/apikey → \"Set up billing\".";
  if (status === 403 || st === "PERMISSION_DENIED")
    return "API key không có quyền dùng dịch vụ này. Hãy tạo key mới tại aistudio.google.com/apikey.";
  if (status === 404 || st === "NOT_FOUND")
    return `Mô hình "${model}" hiện không dùng được. Mở "Tùy chỉnh nâng cao" và chọn mô hình khác.`;
  if (status === 413 || (status === 400 && /too large|size/i.test(msg)))
    return "Ảnh quá lớn để gửi. Hãy thử ảnh nhỏ hơn, hoặc bấm \"Làm ảnh khác\" để bắt đầu lại từ ảnh gốc.";
  if (status === 400 && /image|inline_data|mime/i.test(msg))
    return "Ảnh này không gửi được. Hãy thử ảnh khác (JPG hoặc PNG).";
  if (status >= 500)
    return "Máy chủ Google đang bận. Đợi một chút rồi bấm thử lại.";
  return `Có lỗi xảy ra (${status}). ${msg}`;
}
function formatRetry(s) {
  if (/[hm]/.test(s)) return s.replace(/\.\d+s$/, "s").replace("h", " giờ ").replace("m", " phút ").replace(/(\d+)s$/, "$1 giây");
  const sec = Math.ceil(parseFloat(s));
  if (sec < 60) return `${sec} giây`;
  if (sec < 3600) return `${Math.ceil(sec / 60)} phút`;
  return `${Math.floor(sec / 3600)} giờ ${Math.ceil((sec % 3600) / 60)} phút`;
}

/* =========================================================
 * Restore flow
 * ======================================================= */
/** Checks the connection and credentials; opens the right dialog and returns false when not ready. */
async function ready() {
  await detectServer();
  if (state.busy) return false; // a second click arrived while detecting
  if (shared && !credential()) { openAccess(); return false; }
  if (!credential()) {
    toast("Chưa cài đặt API key. Hãy nhờ người cài đặt bấm \"⚙ Cài đặt\" để nhập.");
    openSettings();
    return false;
  }
  return true;
}

const aborted = () => [{ status: "rejected", reason: Object.assign(new Error("aborted"), { name: "AbortError" }) }];

/** Runs API work behind the loading screen, with the Cancel button and the 3-minute limit. */
async function withBusy(label, work) {
  const controller = new AbortController();
  let timedOut = false;
  const killer = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
  state.abort = controller;
  setBusy(true, label);
  try {
    const settled = await work(controller.signal);
    return { settled, timedOut };
  } finally {
    clearTimeout(killer);
    state.abort = null;
    setBusy(false);
  }
}

/** Adds the successful results; returns them, or shows why there are none. */
function addResults(settled, timedOut, meta) {
  const ok = settled.filter((r) => r.status === "fulfilled").map((r) => r.value);
  if (ok.length) {
    const first = state.results.length;
    ok.forEach((url) => state.results.push({ dataUrl: url, saved: false, ...meta }));
    selectResult(first);
    if (window.innerWidth <= 1000) $("resultPane").scrollIntoView({ behavior: "smooth" });
    return ok;
  }
  const err = settled.find((r) => r.status === "rejected")?.reason;
  if (err?.name === "AbortError")
    toast(timedOut ? "Chờ quá lâu mà chưa có kết quả. Hãy bấm lại." : "Đã hủy.", !timedOut);
  else toast(err?.message || "Có lỗi xảy ra. Hãy thử lại.");
  return ok;
}

/** "Phục chế": makes drafts at the draft size, to choose a look. */
async function runRestore() {
  if (state.busy) return;
  if (!state.original) {
    toast("Hãy chọn ảnh cũ trước (Bước 1).");
    const s1 = $("step1");
    s1.scrollIntoView({ behavior: "smooth", block: "center" });
    s1.classList.remove("flash"); void s1.offsetWidth; s1.classList.add("flash");
    return;
  }
  if (!(await ready())) return;

  const model = prefs.model;
  const size = outputSize(model, prefs.size);
  const n = Number(prefs.count) || 1;
  const { settled, timedOut } = await withBusy("Đang phục chế…", async (signal) => {
    // Let a running photo analysis finish briefly so the prompt knows about the photo.
    if (state.analysisPending)
      await Promise.race([state.analysisPending, new Promise((r) => setTimeout(r, ANALYSIS_WAIT_MS))]);
    if (signal.aborted) return aborted();
    const images = [state.original];
    if (isContinuing() && state.source.base64.length + state.original.base64.length < MAX_IMAGES_B64) images.push(state.source);
    const req = { prompt: finalPrompt("api"), images, model, imageConfig: PromptBuilder.imageConfigFor(model, prefs), signal };
    return Promise.allSettled(Array.from({ length: n }, () => callGeminiWithRetry(req)));
  });

  const ok = addResults(settled, timedOut, { size, style: prefs.style });
  if (!ok.length) return;
  if (ok.length < n) toast(`Đã xong ${ok.length}/${n} bản. Xem các bản ở dưới ảnh.`, true);
  else if (ok.length > 1) toast(`Đã xong ${ok.length} bản nháp — bấm vào ảnh nhỏ bên dưới để chọn bản giống người thật nhất, rồi bấm "⭐ Xuất bản chốt".`, true);
  else if (canFinalize(state.results[state.current]))
    toast(`Bản nháp ${size} đã xong. Ưng thì bấm "⭐ Xuất bản chốt" để có ảnh ${prefs.finalSize} nét hơn.`, true);
}

/** A result can be enlarged when it is not a final already and is smaller than the final size. */
const canFinalize = (r) => !!r && !r.final && (SIZE_RANK[r.size] || 0) < SIZE_RANK[prefs.finalSize];

/** Decodes a data URL into the { mime, base64 } form the API takes (re-encoded if too big). */
function loadPrepared(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(prepareImage(img, src));
    img.onerror = () => reject(new Error("image"));
    img.src = src;
  });
}

/**
 * "Xuất bản chốt": enlarges the draft being viewed to the final size. A generative model never
 * repeats a result, so re-running the restoration at 2K would give a different picture; the final
 * starts from the draft itself, with the uploaded photo as identity reference. One call, no auto-retry:
 * it is the most expensive request, so the user decides whether to pay for another try.
 */
async function runFinal() {
  if (state.busy) return;
  const from = state.current;
  const r = state.results[from];
  if (!r || r.final) return;
  const model = prefs.model;
  if (!supportsSizes(model))
    return toast("Mô hình đang chọn chỉ tạo được ảnh 1K. Mở \"⚙ Tùy chỉnh nâng cao\" và chọn mô hình khác để xuất bản chốt.");
  if (!canFinalize(r))
    return toast(`Bản này đã ở ${r.size}, không cần xuất bản chốt ${prefs.finalSize}. Chọn bản chốt 4K trong "⚙ Tùy chỉnh nâng cao" nếu cần in lớn.`);
  if (!(await ready())) return;

  let draft;
  try { draft = await loadPrepared(r.dataUrl); }
  catch { return toast("Không đọc được bản này. Hãy chọn bản khác."); }
  const ref = state.source && state.source.base64.length + draft.base64.length < MAX_IMAGES_B64 ? state.source : null;
  const artwork = !!MODES.find((m) => m.id === r.style)?.artwork;
  const size = prefs.finalSize;

  const { settled, timedOut } = await withBusy(`Đang xuất bản chốt ${size}…`, async (signal) => {
    const req = {
      prompt: PromptBuilder.buildFinalPrompt({ reference: !!ref, artwork }),
      images: ref ? [draft, ref] : [draft],
      model,
      imageConfig: PromptBuilder.imageConfigFor(model, { size }),
      signal,
    };
    return Promise.allSettled([callGemini(req)]);
  });

  if (addResults(settled, timedOut, { size, style: r.style, final: true, from }).length)
    toast(`Đã xong bản chốt ${size}. Bấm "💾 Lưu ảnh về máy" để lưu.`, true);
}

let tick;
function setBusy(b, label = "Đang phục chế…") {
  state.busy = b;
  $("loading").hidden = !b;
  $("loadingText").textContent = label;
  $("btnRestore").disabled = b;
  $("btnAgain").disabled = b;
  $("btnFinal").disabled = b;
  $("btnRestore").textContent = b ? "⏳ " + label : "✨ PHỤC CHẾ ẢNH";
  clearInterval(tick);
  if (b) {
    $("resultBox").classList.remove("empty");
    const t0 = Date.now();
    $("loadingTime").textContent = "0 giây";
    tick = setInterval(() => { $("loadingTime").textContent = `${Math.round((Date.now() - t0) / 1000)} giây`; }, 1000);
  } else if (state.current < 0) {
    $("resultBox").classList.add("empty");
  }
}

$("btnRestore").onclick = runRestore;
$("btnAgain").onclick = runRestore;
$("btnFinal").onclick = runFinal;
$("btnCancel").onclick = () => state.abort?.abort();

/* =========================================================
 * Results
 * ======================================================= */
function selectResult(i) {
  state.current = i;
  const r = state.results[i];
  $("resultImg").src = r.dataUrl;
  $("cmpAfter").src = r.dataUrl;
  $("resultBox").classList.remove("empty");
  $("resultActions").hidden = false;
  $("btnCompare").hidden = false;
  showCompare($("btnCompare").classList.contains("active"));
  syncSaveButton();
  syncFinalButton();
  renderHistory();
}

/** Shown for a draft that can still be enlarged; the label says the size it will make. */
function syncFinalButton() {
  const b = $("btnFinal");
  b.hidden = !canFinalize(state.results[state.current]);
  b.textContent = `⭐ Xuất bản chốt ${prefs.finalSize}`;
  b.title = `Phóng to đúng bản đang xem lên ${prefs.finalSize}, giữ nguyên nội dung. Tốn thêm 1 lượt tạo ảnh.`;
}

function showResultEmpty() {
  state.current = -1;
  $("resultImg").hidden = true;
  showCompare(false);
  $("btnCompare").hidden = true;
  $("resultActions").hidden = true;
  $("resultBox").classList.add("empty");
  renderHistory();
}

function clearResults() {
  state.results = [];
  showResultEmpty();
}

function renderHistory() {
  const box = $("history");
  box.innerHTML = "";
  $("historyWrap").hidden = state.results.length < 2;
  state.results.forEach((r, i) => {
    const im = document.createElement("img");
    im.src = r.dataUrl;
    im.alt = im.title = r.final ? `Bản ${i + 1} — bản chốt ${r.size} (từ bản ${r.from + 1})`
      : `Bản ${i + 1}${r.size ? ` — nháp ${r.size}` : ""}`;
    im.className = (i === state.current ? "active " : "") + (r.final ? "final" : "");
    im.onclick = () => selectResult(i);
    box.appendChild(im);
  });
}

function showCompare(on) {
  on = on && state.current >= 0;
  if (on) {
    $("cmpBefore").src = state.original.dataUrl;
    $("cmpRange").value = 50; setSlider(50);
  }
  $("btnCompare").classList.toggle("active", on);
  $("btnCompare").textContent = on ? "✕ Tắt so sánh" : "↔ So sánh";
  $("compare").hidden = !on;
  $("resultImg").hidden = on || state.current < 0;
}
function setSlider(v) {
  $("cmpAfter").style.clipPath = `inset(0 0 0 ${v}%)`;
  $("cmpHandle").style.left = `${v}%`;
}
$("btnCompare").onclick = () => showCompare(!$("btnCompare").classList.contains("active"));
$("cmpRange").oninput = (e) => setSlider(e.target.value);

function syncSaveButton() {
  const r = state.results[state.current];
  $("btnDownload").textContent = r?.saved ? "✅ Đã lưu — lưu lại lần nữa" : "💾 Lưu ảnh về máy";
}

$("btnDownload").onclick = async () => {
  const r = state.results[state.current];
  if (!r) return;
  const blob = await (await fetch(r.dataUrl)).blob();
  const ext = blob.type.includes("jpeg") ? "jpg" : "png";
  const d = new Date(), p = (x) => String(x).padStart(2, "0");
  const tag = r.final ? `-ban-chot-${r.size}` : r.size ? `-nhap-${r.size}` : "";
  const name = `anh-phuc-che-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${tag}.${ext}`;
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  r.saved = true;
  syncSaveButton();
  toast(`Đã lưu ảnh vào thư mục "Tải về" (Downloads): ${name}`, true);
};

$("btnNew").onclick = () => {
  if (hasUnsaved() && !confirm("Ảnh đã phục chế chưa được lưu về máy.\nVẫn muốn làm ảnh khác?")) return;
  state.results.forEach((r) => (r.saved = true)); // user confirmed: don't ask again
  pickFile();
};

$("btnUseAsInput").onclick = () => {
  const r = state.results[state.current];
  if (!r) return;
  loadDataUrl(r.dataUrl, { fresh: false });
  toast("Ảnh này đã thành ảnh gốc. Chọn kiểu phục chế (vd: Tô màu) rồi bấm Phục chế.", true);
};

window.addEventListener("beforeunload", (e) => {
  if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; }
});

/* =========================================================
 * Manual mode: free Gemini web app (gemini.google.com)
 * The consumer web app has no API and can't be scripted from another site
 * (cross-origin), so this is a guided copy → paste flow.
 * ======================================================= */
$("btnOpenGemini").onclick = () => window.open("https://gemini.google.com/app", "_blank", "noopener");

$("btnCopyPrompt").onclick = async () => {
  try {
    await copyText(finalPrompt("web"));
    toast("Đã sao chép yêu cầu. Dán (⌘V / Ctrl+V) vào ô chat của Gemini.", true);
  } catch {
    $("advanced").open = true; $("promptEdit").closest("details").open = true;
    toast("Không sao chép tự động được. Hãy bôi đen phần \"Xem / sửa yêu cầu gửi tới AI\" và copy.");
  }
};

$("btnCopyImage").onclick = async () => {
  if (!state.original) return toast("Hãy chọn ảnh trước.");
  try {
    // Full-resolution PNG of the current input (no extra JPEG loss). The blob is passed as a
    // promise so Safari still treats the write as part of the click.
    const blob = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob"))), "image/png");
      };
      img.onerror = reject;
      img.src = state.original.dataUrl;
    });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Đã sao chép ảnh. Dán (⌘V / Ctrl+V) vào ô chat của Gemini.", true);
  } catch {
    toast("Trình duyệt không cho sao chép ảnh. Hãy tải ảnh lên Gemini bằng nút ＋ trong ô chat.");
  }
};

$("btnImportResult").onclick = () => {
  if (!state.original) return toast("Hãy chọn ảnh gốc trước để có thể so sánh.");
  $("resultInput").click();
};
$("resultInput").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || !f.type.startsWith("image/")) return;
  const r = new FileReader();
  r.onload = () => {
    state.results.push({ dataUrl: r.result, saved: true, style: prefs.style }); // already on disk; size unknown
    selectResult(state.results.length - 1);
    showCompare(true);
  };
  r.readAsDataURL(f);
};

async function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("copy failed");
}

/* =========================================================
 * Settings
 * ======================================================= */
/* Settings are behind a password. Only its SHA-256 hash is stored here.
 * This keeps casual users out; it is not real security (the page runs in the browser).
 * To change the password: printf '%s' 'NEW_PASS' | shasum -a 256  → paste the hash below. */
const SETTINGS_PASS_SHA256 = "17dfadc428caeb13c1cf51685c521fe1aece69bb0835ff9c0b7bfdce54d9af81";

function openSettings() {
  $("lockPass").value = "";
  $("lockError").hidden = true;
  $("lock").showModal();
  $("lockPass").focus();
}
$("btnSettings").onclick = async () => { await detectServer(); if (shared) openAccess(); else openSettings(); };

/* Family server: ask for the access code and check it before saving. */
function openAccess() {
  $("accessCode").value = localStorage.getItem(CODE_KEY) || "";
  $("accessError").hidden = true;
  $("access").showModal();
}
$("btnAccessCancel").onclick = () => $("access").close();
$("accessForm").onsubmit = async (e) => {
  e.preventDefault();
  const error = await checkAccessCode($("accessCode").value.trim());
  $("accessError").textContent = error;
  $("accessError").hidden = !error;
  if (error) return $("accessCode").select();
  $("access").close();
  toast("Mã đúng. Bây giờ bạn có thể phục chế ảnh.", true);
};
/** Saves the code when the server accepts it; returns an error message otherwise. */
async function checkAccessCode(code) {
  if (!code) return "Hãy nhập mã truy cập.";
  try {
    const res = await fetch("api/status", { headers: { "x-access-code": encodeURIComponent(code) } });
    if (res.ok) { localStorage.setItem(CODE_KEY, code); return ""; }
    return (await res.json()).error.message;
  } catch { return "Không kết nối được máy chủ. Hãy kiểm tra mạng rồi thử lại."; }
}
/** A link ending in #ma=CODE signs the visitor in, so nobody has to type anything. */
async function startConnection() {
  const code = new URLSearchParams(location.hash.slice(1)).get("ma");
  if (code) history.replaceState(null, "", location.pathname + location.search);
  await detectServer();
  if (!shared) return;
  $("btnSettings").textContent = "🔑 Mã truy cập";
  if (code) {
    const error = await checkAccessCode(code.trim());
    if (error) toast(error);
  } else if (!credential()) openAccess();
}
$("btnLockCancel").onclick = () => $("lock").close();
$("lockForm").onsubmit = async (e) => {
  e.preventDefault();
  if ((await sha256Hex($("lockPass").value)) !== SETTINGS_PASS_SHA256) {
    $("lockError").hidden = false;
    $("lockPass").select();
    return;
  }
  $("lock").close();
  showSettingsDialog();
};

function showSettingsDialog() {
  $("apiKey").value = localStorage.getItem(KEY_KEY) || "";
  $("apiKey").type = "password";
  $("btnShowKey").textContent = "Hiện";
  $("settings").showModal();
}

/* SHA-256 as hex. Uses Web Crypto when available (https / localhost),
 * otherwise a small pure-JS fallback so it also works when opened as a file. */
async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  if (window.crypto?.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return sha256Fallback(bytes);
}
function sha256Fallback(bytes) {
  const K = [];
  for (let n = 2, c = 0; c < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (prime) K[c++] = (Math.cbrt(n) % 1) * 2 ** 32 | 0;
  }
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const len = bytes.length, total = ((len + 9 + 63) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(bytes); m[len] = 0x80;
  new DataView(m.buffer).setUint32(total - 4, len * 8);
  const W = new Int32Array(64), rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = new DataView(m.buffer).getInt32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rot(W[i - 15], 7) ^ rot(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rot(W[i - 2], 17) ^ rot(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i] + v) | 0));
  }
  return H.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
$("btnShowKey").onclick = () => {
  const show = $("apiKey").type === "password";
  $("apiKey").type = show ? "text" : "password";
  $("btnShowKey").textContent = show ? "Ẩn" : "Hiện";
};
$("settings").addEventListener("close", () => {
  if ($("settings").returnValue !== "save") return;
  const k = $("apiKey").value.trim();
  if (k) localStorage.setItem(KEY_KEY, k); else localStorage.removeItem(KEY_KEY);
  toast(k ? "Đã lưu cài đặt." : "Đã xóa API key.", true);
});

/* =========================================================
 * Toast: errors stay until closed, success auto-hides
 * ======================================================= */
let toastTimer;
function toast(msg, ok = false) {
  $("toastText").textContent = msg;
  $("toast").className = "toast" + (ok ? " ok" : "");
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  if (ok) toastTimer = setTimeout(() => ($("toast").hidden = true), 5000);
}
$("toastClose").onclick = () => ($("toast").hidden = true);

/* ---------- Init ---------- */
buildStyles();
buildIntensity();
buildOptions();
bindSelects();
updatePromptPreview();
startConnection();
