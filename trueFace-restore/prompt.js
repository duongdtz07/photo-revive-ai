/* =========================================================
 * Prompt builder — turns the user's choices + what we know about the photo
 * into one structured, prioritised instruction for Gemini.
 *
 * Pure (no DOM): loaded in the browser as window.PromptBuilder and in Node
 * tests via require(). UI text is Vietnamese, prompts are English.
 *
 * Design rules (why results stay faithful to the original):
 *  - Ask for RESTORATION of a real photo, never "a modern/studio photo",
 *    never "redraw/rebuild" faces, hair or clothing.
 *  - Identity rules come first and are never weakened by intensity.
 *  - Hints from the user (gender, age, ethnicity) are reference only and
 *    must not be used to change how a person looks.
 *  - Sections are only included when they apply to this photo.
 * ======================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PromptBuilder = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------- Modes (ids kept from v1 so saved prefs still work) ----------
   * color: "auto"   → colourize if the photo is monochrome, else restore its colours
   *        "keep"   → keep the existing colour scheme (monochrome stays monochrome)
   *        "neutral"→ remove colour cast; monochrome becomes neutral B&W
   */
  const MODES = [
    {
      id: "auto", icon: "⭐", title: "Tự động", badge: "Khuyên dùng", full: true,
      desc: "Sửa vết hỏng, làm rõ, tô màu tự nhiên — giữ đúng người trong ảnh",
      color: "auto",
      goal: "Restore this photograph: repair physical damage, reduce noise and blur, and recover the detail that is genuinely present in the original.",
    },
    {
      id: "modern", icon: "📸", title: "Như ảnh chụp mới", full: true,
      desc: "Nét, màu tự nhiên như vừa chụp hôm nay — AI tự thêm chi tiết da, tóc, vải",
      color: "auto", modern: true,
      goal: "Turn this old photograph into a sharp, natural color photograph, as if the same people, in the same moment, had been photographed today with a high-quality camera and a portrait lens.",
      extra: [
        "Light: soft and even, recovering overexposed and underexposed areas with believable texture.",
        "Texture: realistic skin with fine lines that follow the ones already visible, individual hairs, and clearly woven fabric.",
        "If plain scanner borders surround the photo, continue the background and clothing naturally into them.",
      ],
      dont: [
        "make lips fuller, widen eyes, or make a face more symmetrical",
        "turn dust or small dark specks into freckles, moles or age spots",
        "add gray hair, jewelry or other details that the original does not show",
      ],
    },
    {
      id: "portrait", icon: "👤", title: "Chân dung",
      desc: "Ảnh 1 người, ảnh thẻ — rõ mặt nhưng vẫn đúng người",
      color: "auto",
      goal: "Restore this portrait so the face is clear and natural while remaining unmistakably the same person.",
      extra: [
        "Clarify the eyes, eyebrows, lips and skin only as far as the original supports; keep natural skin texture, pores, wrinkles, moles and scars.",
        "Keep the original lighting direction and the original background.",
      ],
    },
    {
      id: "colorize", icon: "🎨", title: "Tô màu",
      desc: "Ảnh đen trắng thành ảnh màu tự nhiên",
      color: "auto", forceColorize: true,
      goal: "Colorize this photograph realistically and repair its damage, keeping everything else as in the original.",
    },
    {
      id: "heavy", icon: "🩹", title: "Ảnh rách, hỏng nặng",
      desc: "Vá chỗ rách, mất góc, nhòe nước",
      color: "keep", heavyRepair: true,
      goal: "This photograph is heavily damaged. Repair tears, creases, missing corners, water damage and heavy fading, then clean up the whole image.",
    },
    {
      id: "yellow", icon: "🟨", title: "Ảnh ố vàng, phai",
      desc: "Khử ố, cân bằng lại màu",
      color: "neutral",
      goal: "Remove the yellow/sepia cast, stains and fading from this photograph and restore a correct white balance and full tonal range.",
    },
    {
      id: "hq", icon: "🔍", title: "Chỉ làm rõ",
      desc: "Giữ nguyên màu như ảnh gốc",
      color: "keep",
      goal: "Clean and sharpen this photograph without changing its colors: remove scratches, dust and grain, reduce blur, and correct exposure and contrast.",
    },
    {
      id: "painting", icon: "🖼️", title: "Tranh vẽ",
      desc: "Phục hồi tranh, giữ nét vẽ gốc",
      color: "keep", artwork: true,
      goal: "This is an old painting or drawing. Remove cracks (craquelure), flaking, stains, yellowed varnish and fading while keeping the artist's original brushwork, linework, composition and palette.",
    },
  ];

  const INTENSITIES = [
    { id: "subtle", label: "Nhẹ", desc: "Chỉ sửa vết hỏng, giữ gần như nguyên bản" },
    { id: "balanced", label: "Vừa", desc: "Cân bằng giữa rõ nét và giống gốc" },
    { id: "strong", label: "Mạnh", desc: "Làm rõ nhiều hơn — vẫn giữ đúng người" },
  ];

  const INTENSITY_TEXT = {
    subtle:
      "Intensity: SUBTLE. Make the minimum change needed: remove damage, dust and color cast, and gently correct tone. " +
      "Do not sharpen aggressively and do not add detail that is not visible in the original. Some softness and film grain may remain.",
    balanced:
      "Intensity: BALANCED. Repair all damage and noticeably improve clarity and tone, but stop before the image starts to look retouched or artificial.",
    strong:
      "Intensity: STRONG. Recover as much clarity as the original can support and fully clean the image. " +
      "Even at this level, sharpen only what is already there: identity, expression and features must not change.",
  };

  /* "modern" wants a crisp new-looking photo, so the softer wording above would fight it. */
  const MODERN_INTENSITY_TEXT = {
    subtle: "Intensity: SUBTLE. Clean and natural, with gentle sharpness; add as little new texture as possible.",
    balanced: "Intensity: BALANCED. Clearly sharp with realistic texture, eyes in crisp focus, no over-sharpened or artificial look.",
    strong: "Intensity: STRONG. Very crisp, high-resolution detail throughout, eyes in crisp focus. Identity, expression and features must not change.",
  };

  /* Optional checkboxes. None of them asks the model to redraw anything. */
  const OPTIONS = [
    { id: "vn", label: "Người Việt / Châu Á (tóc đen)", hint: "Chỉ dùng để tô màu tóc, da cho đúng" },
    { id: "detail", label: "Làm rõ tóc & quần áo", hint: "Rõ hơn nhưng giữ nguyên kiểu" },
    { id: "background", label: "Làm rõ phông nền", hint: "Không thay phông" },
  ];

  /* Image models (all called through generateContent). sizes=false → the model only makes 1K images
   * and rejects imageSize. Check aistudio.google.com/docs/deprecations when one stops working. */
  const MODELS = [
    { id: "gemini-nano-banana-3", label: "Nano Banana 3 (mới nhất)", sizes: true },
    { id: "gemini-3-pro-image", label: "Nano Banana Pro (đắt hơn)", sizes: true },
    { id: "gemini-2.5-flash-image", label: "Nano Banana 2.5 Flash (đời cũ, chỉ 1K)", sizes: false },
  ];

  /* size = drafts (every "Phục chế" click: cheap, for choosing a look).
   * finalSize = "Xuất bản chốt": enlarges one chosen draft, see buildFinalPrompt(). */
  const FINAL_SIZES = ["2K", "4K"];
  const DEFAULTS = {
    style: "auto",
    intensity: "balanced",
    options: ["vn", "detail"],
    people: "auto",
    model: MODELS[0].id,
    size: "1K",
    finalSize: "2K",
    aspect: "auto",
    count: "1",
  };

  const IDENTITY_RULES =
    "Use the uploaded photograph as the primary and authoritative visual reference. Preserve each person's identity exactly: " +
    "facial geometry and proportions, eye shape and spacing, nose, mouth, jawline, ears, eyebrows, expression, apparent age, " +
    "hairstyle and hairline, and distinctive marks (moles, scars, wrinkles, glasses). Restore only what is necessary to improve image quality. " +
    "Do not reinterpret, redesign, beautify or replace any face; the result must not be a similar-looking different person.";

  const DONT_LIST = [
    "beautify, smooth or whiten skin, or add makeup",
    "slim or reshape faces or bodies, or change the shape or size of eyes, nose, mouth or jaw",
    "make anyone look younger or older, or change their expression or gaze",
    "change hairstyles, clothing, accessories or poses",
    "add or remove people or objects",
    "crop, zoom, rotate or re-frame the picture",
    "add text, signatures, watermarks, borders or frames",
  ];

  /* ---------- helpers ---------- */
  const findMode = (id) => MODES.find((m) => m.id === id) || MODES[0];

  /** People count from the user override, else from analysis. null = unknown. */
  function resolvePeople(config, analysis) {
    switch (config.people) {
      case "none": return 0;
      case "one": return 1;
      case "group": return Math.max(2, analysis?.peopleCount || 2);
    }
    const n = analysis?.peopleCount;
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  /** Notes as "- item" lines, from an array or from text with one note per line. */
  const noteLines = (v) => (Array.isArray(v) ? v : String(v || "").split("\n"))
    .map((s) => s.trim().replace(/^[-•*]\s*/, "")).filter(Boolean).map((s) => "- " + s);

  const isMono = (a) => a?.color === "bw" || a?.color === "sepia";

  function describeContext(analysis, people) {
    if (!analysis) return "";
    const bits = [];
    const kind = analysis.kind === "painting" ? "painting" : analysis.kind === "drawing" ? "drawing" : "photograph";
    const color = { bw: "black-and-white", sepia: "sepia-toned", faded_color: "faded color", color: "color" }[analysis.color];
    let subject = "";
    if (people === 0) subject = "with no people";
    else if (people === 1) subject = "of one person";
    else if (people > 1) subject = `of a group of about ${people} people`;
    bits.push(["A", color, kind, subject].filter(Boolean).join(" "));
    if (analysis.era) bits.push(`likely from the ${analysis.era}`);
    const cond = [];
    const types = (analysis.damageTypes || []).slice(0, 5).join(", ");
    if (analysis.damage && analysis.damage !== "none") cond.push(`${analysis.damage} damage${types ? ` (${types})` : ""}`);
    else if (types) cond.push(types);
    if (analysis.blur && analysis.blur !== "none") cond.push(`${analysis.blur} blur`);
    if (analysis.lowRes) cond.push("low resolution");
    if (analysis.facesSmall && people) cond.push("small faces");
    let s = bits.join(", ");
    if (cond.length) s += `; condition: ${cond.join(", ")}`;
    s += ".";
    if (analysis.summary) s += ` ${String(analysis.summary).trim().replace(/\.?$/, ".")}`;
    return "About this image: " + s.replace(/^A ([aeiou])/i, "An $1");
  }

  function colorSection(mode, analysis, opts) {
    const vn = opts.includes("vn");
    const vnHint = vn
      ? " The people are Vietnamese: use natural black or dark-brown hair and natural East/Southeast Asian skin tones (color only — do not alter facial features)."
      : "";
    const colorizeText =
      "Colorize the photograph with natural, realistic, period-appropriate colors: true-to-life skin tones that vary naturally between people, " +
      "plausible clothing and background colors, no oversaturation." +
      (mode.modern ? "" : " Keep the original lighting and tonal structure.") + vnHint;

    if (mode.forceColorize) {
      return isMono(analysis) || !analysis
        ? colorizeText
        : "The photo already has some color: restore faded colors to a natural, balanced look rather than recoloring it." + vnHint;
    }
    if (mode.color === "keep") {
      if (mode.artwork) return "Keep the artwork's original palette; only remove yellowing and fading.";
      return "Keep the original color scheme: if the photo is black-and-white or monochrome, it must stay monochrome; if it is in color, keep the same colors.";
    }
    if (mode.color === "neutral") {
      return "If the photo was originally black-and-white, return a clean neutral black-and-white image; if it is a color photo, restore its faded colors accurately." + vnHint;
    }
    // auto
    if (analysis && !isMono(analysis))
      return "The photo is already in color: correct faded or shifted colors to natural, accurate tones without recoloring." + vnHint;
    if (analysis && isMono(analysis)) return colorizeText;
    return "If the photo is black-and-white, sepia or faded, " + colorizeText[0].toLowerCase() + colorizeText.slice(1);
  }

  function fixList(mode, intensity, analysis, opts) {
    const fixes = [];
    fixes.push("Remove scratches, dust, spots, stains, creases and paper texture.");
    if (mode.heavyRepair || analysis?.damage === "heavy" || analysis?.damage === "moderate") {
      fixes.push(
        "Fill torn, missing or water-damaged areas by continuing the surrounding content (background, clothing, edges). " +
        "Do not invent new objects. If part of a face is missing, reconstruct it conservatively from the visible parts of the same face and keep it consistent with the rest of that person."
      );
    } else {
      fixes.push("Fill only small damaged areas from their immediate surroundings; do not invent new content.");
    }
    if (mode.modern) {
      fixes.push("Remove grain, haze and blur completely.");
    } else if (!mode.artwork) {
      fixes.push(intensity === "subtle"
        ? "Lightly reduce noise; keep fine film grain if removing it would smear detail."
        : "Reduce noise and blur so edges and textures look crisp but natural, like a well-preserved photo of that time.");
    }
    if (analysis?.lowRes || analysis?.blur === "heavy") {
      fixes.push(
        "The source is low resolution or blurry: increase clarity carefully. Where detail truly cannot be recovered, " +
        "prefer a slightly soft but faithful result over sharp invented detail — especially on faces."
      );
    }
    if (opts.includes("detail"))
      fixes.push("Make hair and clothing clearer (strands, fabric texture, folds) while keeping exactly the same hairstyle, garments and patterns.");
    if (opts.includes("background"))
      fixes.push("Clean up the background and clarify its details without replacing, blurring or simplifying it.");
    else
      fixes.push("Keep the background as it is apart from damage repair.");
    for (const e of mode.extra || []) fixes.push(e);
    return fixes;
  }

  function subjectHints(config, people) {
    const age = String(config.age || "").trim();
    const gender = config.gender === "male" ? "a man" : config.gender === "female" ? "a woman" : "";
    if (!age && !gender) return "";
    if (people !== null && people > 1) {
      return `For reference, the main subject is ${gender || "a person"}${age ? ` of about ${age}` : ""}. ` +
        "Use this only to identify them; do not change anyone's apparent age or appearance.";
    }
    return `For reference only: the person is ${gender || "a person"}${age ? ` of about ${age} years old` : ""}. ` +
      "Keep their apparent age and appearance exactly as in the photo — do not use this hint to alter the face.";
  }

  /**
   * @param {object} config  { style, intensity, options[], people, gender, age, notes, avoid, continuing,
   *                            repair, keep } (repair/keep: text, one note per line; default to the analysis notes)
   * @param {object|null} analysis  { kind, color, peopleCount, facesSmall, damage, damageTypes[], blur, lowRes, era, summary, repair[], keep[] }
   * @param {object} [o]  { target: "api" | "web" }
   */
  function buildPrompt(config = {}, analysis = null, o = {}) {
    const target = o.target || "api";
    const mode = findMode(config.style);
    const intensity = INTENSITY_TEXT[config.intensity] ? config.intensity : "balanced";
    const opts = Array.isArray(config.options) ? config.options : [];
    const people = resolvePeople(config, analysis);
    const continuing = !!config.continuing && target === "api";
    const out = [];

    // 1. Task framing
    if (target === "web")
      out.push("Please edit the image I attached and give me back the edited image (an image, not a description).");
    if (continuing) {
      out.push(
        "You are given two images. IMAGE 1 is the current version to edit. IMAGE 2 is the untouched original photograph: " +
        "treat it as the authoritative reference for every person's identity and for the composition. If IMAGE 1 has drifted from IMAGE 2 in any face, correct it back toward IMAGE 2."
      );
    }
    out.push(mode.modern
      ? "Task: make a real old photograph look newly taken. New texture is welcome, new facts are not: same people, faces, pose, clothing and objects."
      : mode.artwork
      ? "Task: conservative restoration of a real artwork. This is restoration, not a re-creation or a new painting."
      : "Task: conservative restoration of a real photograph. This is restoration, not a re-creation: the result must look like the same photo, well preserved.");

    // 2. Context
    const ctx = describeContext(analysis, people);
    if (ctx) out.push(ctx);

    // 3. Goal + intensity
    out.push(mode.goal);
    out.push((mode.modern ? MODERN_INTENSITY_TEXT : INTENSITY_TEXT)[intensity]);

    // 4. Priorities
    const pr = [];
    if (people !== 0) pr.push("the identity of every person");
    pr.push("faithfulness to the original composition, content and details");
    pr.push("image quality");
    out.push("Priorities, in order: " + pr.map((p, i) => `${i + 1}) ${p}`).join("; ") + ". Never trade a higher priority for a lower one.");

    // 5. Identity
    if (people !== 0) {
      let id = (people === null ? "If there are people in the image: " : "") + IDENTITY_RULES;
      if (mode.modern) id = id.replace("Restore only what is necessary to improve image quality. ", "");
      if (mode.artwork) id = "Keep every depicted face exactly as the artist painted it. " + id;
      out.push(id);
      if (people === null || people > 1) {
        out.push(
          (people === null ? "If there are several people: " : "This is a group photo: ") +
          "restore each face individually from its own pixels, keep the number of people and their positions, and do not make faces look alike or copy features between people."
        );
      }
      if (analysis?.facesSmall) {
        out.push("Faces are small: do not invent detailed eyes, teeth or skin pores that are not visible; a slightly soft face that is the right person is better than a sharp face that is not.");
      }
    }

    // 6. Fixes
    out.push("What to fix:\n" + fixList(mode, intensity, analysis, opts).map((f) => "- " + f).join("\n"));

    // Photo-specific notes (written by the analysis, editable by the user, usually Vietnamese)
    const repair = noteLines(config.repair ?? analysis?.repair);
    if (repair.length) out.push("Damage noticed in this particular photo (notes may be in Vietnamese); remove it where still present:\n" + repair.join("\n"));
    const keep = noteLines(config.keep ?? analysis?.keep);
    if (keep.length) out.push("Details of this particular photo that must stay exactly as they are (notes may be in Vietnamese):\n" + keep.join("\n"));

    // 7. Colour
    out.push(colorSection(mode, analysis, opts));

    // 8. Do not
    out.push("Do NOT:\n" + [...DONT_LIST, ...(mode.dont || [])].map((d) => "- " + d).join("\n"));

    // 9. Subject hints
    const hint = subjectHints(config, people);
    if (hint) out.push(hint);

    // 10. User notes
    const notes = String(config.notes || "").trim();
    if (notes) out.push(`Additional requests from the user (may be in Vietnamese; follow them unless they conflict with identity preservation): ${notes}`);
    const avoid = String(config.avoid || "").trim();
    if (avoid) out.push(`The user explicitly does NOT want (may be in Vietnamese): ${avoid}`);

    // 11. Output
    out.push(
      "Output: one restored image with exactly the same framing, aspect ratio and composition as the original" +
      (mode.artwork ? ", in the same artistic medium." : ", looking like a real photograph (not a painting, illustration or CGI).")
    );
    return out.join("\n\n");
  }

  /**
   * Prompt for "Xuất bản chốt": IMAGE 1 is the draft the user picked, enlarged as is.
   * A generative model never repeats a result, so the final must start from the draft itself
   * rather than re-run the restoration prompt at a higher size.
   * @param {object} o  { reference: IMAGE 2 is the untouched original, artwork: painting/drawing mode }
   */
  function buildFinalPrompt({ reference = false, artwork = false } = {}) {
    const it = reference ? "IMAGE 1" : "the attached image";
    const what = artwork ? "artwork" : "photograph";
    const out = [];
    out.push(reference
      ? `You are given two images. IMAGE 1 is a restored ${what} that the user has approved. ` +
        "IMAGE 2 is the untouched original, given only as a reference for each person's identity. " +
        "Do not copy colors, damage, blur or tone from IMAGE 2."
      : `The attached image is a restored ${what} that the user has approved.`);
    out.push(`Task: produce the same image at a higher resolution. This is upscaling, not editing: the result must be ${it}, only sharper and more detailed.`);
    out.push(
      "Keep exactly as they are: every face, expression and gaze, apparent age, hairstyle, clothing, accessories, " +
      "colors and white balance, lighting, contrast, background, composition, framing and aspect ratio."
    );
    out.push(
      (artwork
        ? "Add only fine detail that continues what is already there (brush strokes, lines, paper or canvas texture)."
        : "Add only fine, natural detail that continues what is already there (skin texture, individual hairs, fabric weave, edges).") +
      " Where detail is unclear, keep it slightly soft rather than inventing it." +
      (reference ? " Faces must stay the same people as in IMAGE 2; if a face is unclear, do not guess new features." : "")
    );
    out.push("Do NOT:\n" + [
      "change, recolor or re-grade any color",
      "beautify, smooth or whiten skin, or change the shape of any face, eye, nose or mouth",
      "add or remove people, objects, marks, freckles or moles",
      "crop, zoom, rotate or re-frame the picture",
      "add text, signatures, watermarks, borders or frames",
    ].map((d) => "- " + d).join("\n"));
    out.push(`Output: one image, identical in content to ${it}, at higher resolution.`);
    return out.join("\n\n");
  }

  /** imageConfig for generateContent. Without aspectRatio the model follows the input photo. */
  function imageConfigFor(model, { size, aspect } = {}) {
    const c = {};
    if (aspect && aspect !== "auto") c.aspectRatio = aspect;
    if (size && MODELS.find((m) => m.id === model)?.sizes) c.imageSize = size;
    return c;
  }

  /** Migrate saved prefs: v1 had redraw-style options; v1/v2 had model ids that are now retired. */
  function migratePrefs(saved) {
    const p = { ...DEFAULTS };
    if (!saved || typeof saved !== "object") return p;
    for (const k of ["style", "intensity", "people", "model", "size", "aspect", "count"])
      if (typeof saved[k] === "string" && saved[k]) p[k] = saved[k];
    if (!MODES.some((m) => m.id === p.style)) p.style = DEFAULTS.style;
    if (!INTENSITY_TEXT[p.intensity]) p.intensity = DEFAULTS.intensity;
    if (!MODELS.some((m) => m.id === p.model)) p.model = DEFAULTS.model;
    if (!(saved.v >= 4)) {
      // Before v4 "size" was the size of every result. It now means drafts, which are kept cheap;
      // a saved 4K choice moves to the final export instead.
      p.finalSize = saved.size === "4K" ? "4K" : DEFAULTS.finalSize;
      p.size = DEFAULTS.size;
    } else if (FINAL_SIZES.includes(saved.finalSize)) {
      p.finalSize = saved.finalSize;
    }
    if (saved.v >= 2 && Array.isArray(saved.options)) {
      p.options = saved.options.filter((id) => OPTIONS.some((o) => o.id === id));
    } else if (Array.isArray(saved.options)) {
      // v1 ids: face, asian, hair, clothes, background
      p.options = [];
      if (saved.options.includes("asian")) p.options.push("vn");
      if (saved.options.includes("hair") || saved.options.includes("clothes")) p.options.push("detail");
      // v1 "background" was on by default and meant "make the background clean" → don't carry it over.
    }
    p.v = 4;
    return p;
  }

  return { MODES, INTENSITIES, OPTIONS, MODELS, DEFAULTS, FINAL_SIZES, imageConfigFor, buildPrompt, buildFinalPrompt, migratePrefs, resolvePeople, describeContext };
});
