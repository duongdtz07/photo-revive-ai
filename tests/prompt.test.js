// Run: node --test tests/*.test.*js
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../trueFace-restore/prompt.js");

const bwPortrait = { kind: "photo", color: "bw", peopleCount: 1, damage: "moderate", damageTypes: ["scratches", "fading"], blur: "light", lowRes: false, era: "1960s", summary: "Studio portrait of an older man." };
const colorGroup = { kind: "photo", color: "color", peopleCount: 5, facesSmall: true, damage: "light", damageTypes: [], blur: "none", lowRes: false };
const landscape = { kind: "photo", color: "faded_color", peopleCount: 0, damage: "light", blur: "none", lowRes: true };
const painting = { kind: "painting", color: "color", peopleCount: 1, damage: "moderate", blur: "none" };

const base = { style: "auto", intensity: "balanced", options: [], people: "auto" };
const build = (cfg, a, o) => P.buildPrompt({ ...base, ...cfg }, a, o);
const IDENTITY = /Preserve each person's identity exactly/;

test("never asks the model to regenerate or modernise", () => {
  const banned = /\b(redraw|rebuild|re-?imagine|studio[- ]quality|modern (studio|photograph|color photo)|professional)\b/i;
  for (const m of P.MODES)
    for (const it of P.INTENSITIES)
      for (const a of [null, bwPortrait, colorGroup, landscape, painting])
        for (const target of ["api", "web"]) {
          const p = build({ style: m.id, intensity: it.id, options: P.OPTIONS.map((o) => o.id), gender: "female", age: "40" }, a, { target });
          assert.doesNotMatch(p, banned, `${m.id}/${it.id}/${target}`);
        }
});

test("identity rules present whenever people may be in the photo, absent when none", () => {
  assert.match(build({}, bwPortrait), IDENTITY);
  assert.match(build({}, colorGroup), IDENTITY);
  assert.match(build({}, null), /If there are people in the image: Use the uploaded photograph/);
  assert.doesNotMatch(build({}, landscape), IDENTITY);
  assert.doesNotMatch(build({ people: "none" }, bwPortrait), IDENTITY);
  assert.match(build({ people: "one" }, landscape), IDENTITY);
});

test("identity rules are identical at every intensity", () => {
  for (const it of ["subtle", "balanced", "strong"]) assert.match(build({ intensity: it }, bwPortrait), IDENTITY);
  assert.notEqual(build({ intensity: "subtle" }, bwPortrait), build({ intensity: "strong" }, bwPortrait));
  assert.match(build({ intensity: "subtle" }, bwPortrait), /Intensity: SUBTLE/);
  assert.match(build({ intensity: "bogus" }, bwPortrait), /Intensity: BALANCED/);
});

test("group photos get per-face instructions; single portraits do not", () => {
  const g = build({}, colorGroup);
  assert.match(g, /This is a group photo/);
  assert.match(g, /do not make faces look alike/);
  assert.match(g, /Faces are small/);
  assert.doesNotMatch(build({}, bwPortrait), /group photo/);
  assert.match(build({ people: "group" }, null), /This is a group photo/);
});

test("context sentence reflects the analysis", () => {
  const p = build({}, bwPortrait);
  assert.match(p, /About this image: A black-and-white photograph of one person, likely from the 1960s; condition: moderate damage \(scratches, fading\), light blur\./);
  assert.match(build({}, colorGroup), /a group of about 5 people/);
  assert.doesNotMatch(build({}, null), /About this image/);
});

test("colour policy per mode", () => {
  assert.match(build({ style: "auto" }, bwPortrait), /^Colorize the photograph/m);
  assert.match(build({ style: "auto" }, colorGroup), /already in color: correct faded/);
  assert.match(build({ style: "auto" }, null), /If the photo is black-and-white, sepia or faded, colorize/);
  assert.match(build({ style: "hq" }, bwPortrait), /must stay monochrome/);
  assert.doesNotMatch(build({ style: "hq" }, bwPortrait), /Colorize/);
  assert.match(build({ style: "heavy" }, bwPortrait), /must stay monochrome/);
  assert.match(build({ style: "colorize" }, bwPortrait), /Colorize the photograph/);
  assert.match(build({ style: "yellow" }, bwPortrait), /neutral black-and-white/);
  assert.match(build({ style: "painting" }, painting), /original palette/);
});

test("Vietnamese option is a colour hint, never a facial-feature instruction", () => {
  const p = build({ options: ["vn"] }, bwPortrait);
  assert.match(p, /black or dark-brown hair/);
  assert.match(p, /color only — do not alter facial features/);
  assert.doesNotMatch(p, /keep Asian facial features/i);
  assert.doesNotMatch(build({ options: [] }, bwPortrait), /Vietnamese/);
});

test("gender/age are reference only", () => {
  const p = build({ gender: "male", age: "70" }, bwPortrait);
  assert.match(p, /For reference only: the person is a man of about 70 years old/);
  assert.match(p, /do not use this hint to alter the face/);
  assert.doesNotMatch(p, /depict them accordingly/);
  assert.match(build({ gender: "female" }, colorGroup), /main subject is a woman.*do not change anyone's apparent age/s);
  assert.doesNotMatch(build({}, bwPortrait), /For reference/);
});

test("damage, low-res and optional sections only when relevant", () => {
  assert.match(build({ style: "heavy" }, null), /Fill torn, missing or water-damaged areas/);
  assert.match(build({}, { ...bwPortrait, damage: "light" }), /Fill only small damaged areas/);
  assert.match(build({}, landscape), /source is low resolution/);
  assert.doesNotMatch(build({}, colorGroup), /source is low resolution/);
  assert.match(build({ options: ["background"] }, colorGroup), /Clean up the background/);
  assert.match(build({ options: [] }, colorGroup), /Keep the background as it is/);
  assert.match(build({ options: ["detail"] }, colorGroup), /keeping exactly the same hairstyle, garments/);
});

test("user notes are included and subordinate to identity", () => {
  const p = build({ notes: "áo màu xanh", avoid: "không làm da trắng" }, bwPortrait);
  assert.match(p, /Additional requests from the user .*unless they conflict with identity preservation\): áo màu xanh/);
  assert.match(p, /does NOT want .*: không làm da trắng/);
  assert.doesNotMatch(build({ notes: "   " }, bwPortrait), /Additional requests/);
});

test("web target asks for an image back; continuing edit references the original", () => {
  const w = build({}, bwPortrait, { target: "web" });
  assert.match(w, /^Please edit the image I attached and give me back the edited image/);
  assert.doesNotMatch(build({}, bwPortrait), /^Please edit/);
  const c = build({ continuing: true }, bwPortrait);
  assert.match(c, /IMAGE 2 is the untouched original photograph/);
  assert.doesNotMatch(build({ continuing: true }, bwPortrait, { target: "web" }), /IMAGE 2/);
});

test("output keeps framing", () => {
  assert.match(build({}, bwPortrait), /exactly the same framing, aspect ratio and composition/);
  assert.match(build({ style: "painting" }, painting), /same artistic medium/);
});

test("migratePrefs converts v1 prefs and validates values", () => {
  const v1 = { style: "portrait", options: ["face", "asian", "hair", "clothes", "background"], model: "gemini-2.5-flash-image", size: "4K", aspect: "auto", count: "2" };
  const p = P.migratePrefs(v1);
  assert.equal(p.style, "portrait");
  assert.deepEqual(p.options, ["vn", "detail"]);
  assert.equal(p.model, "gemini-2.5-flash-image");
  assert.equal(p.count, "2");
  assert.equal(p.intensity, "balanced");
  assert.equal(p.v, 4);
  assert.deepEqual(P.migratePrefs({ v: 2, options: ["background", "nope"] }).options, ["background"]);
  assert.equal(P.migratePrefs({ style: "gone" }).style, "auto");
  assert.deepEqual(P.migratePrefs(null), P.DEFAULTS);
  assert.deepEqual(P.migratePrefs({}).options, P.DEFAULTS.options);
});

test("retired or unknown saved models fall back to the default; current ones are kept", () => {
  for (const model of ["gemini-3-pro-image-preview", "nope"])
    assert.equal(P.migratePrefs({ v: 2, model }).model, "gemini-nano-banana-3");
  assert.equal(P.migratePrefs({ v: 3, model: "gemini-3-pro-image", options: ["background"] }).model, "gemini-3-pro-image");
  assert.deepEqual(P.migratePrefs({ v: 3, options: ["background"] }).options, ["background"]);
});

test("drafts default to 1K; a pre-v4 size moves to the final export", () => {
  assert.equal(P.DEFAULTS.size, "1K");
  assert.equal(P.DEFAULTS.finalSize, "2K");
  for (const [size, finalSize] of [["2K", "2K"], ["4K", "4K"], ["1K", "2K"], [undefined, "2K"]]) {
    const p = P.migratePrefs({ v: 3, size });
    assert.equal(p.size, "1K", `v3 size ${size}`);
    assert.equal(p.finalSize, finalSize, `v3 size ${size}`);
  }
  assert.deepEqual([P.migratePrefs({ v: 4, size: "2K", finalSize: "4K" })].map((p) => [p.size, p.finalSize]), [["2K", "4K"]]);
  assert.equal(P.migratePrefs({ v: 4, finalSize: "8K" }).finalSize, "2K");
  assert.equal(P.migratePrefs({ v: 4, finalSize: "1K" }).finalSize, "2K");
});

test("final prompt enlarges the chosen draft without editing it", () => {
  const banned = /\b(redraw|rebuild|re-?imagine|restore|colorize|professional)\b/i;
  for (const reference of [true, false])
    for (const artwork of [true, false]) {
      const p = P.buildFinalPrompt({ reference, artwork });
      assert.doesNotMatch(p, banned, `reference=${reference} artwork=${artwork}`);
      assert.match(p, /upscaling, not editing/);
      assert.match(p, /recolor/);
      assert.match(p, /framing and aspect ratio/);
      assert.equal(/IMAGE 2/.test(p), reference);
      assert.equal(/brush strokes/.test(p), artwork);
    }
  assert.match(P.buildFinalPrompt({ reference: true }), /Do not copy colors, damage, blur or tone from IMAGE 2/);
  assert.match(P.buildFinalPrompt({ reference: true }), /same people as in IMAGE 2/);
});

test("imageConfig: auto aspect omitted, size only where supported", () => {
  assert.deepEqual(P.imageConfigFor("gemini-nano-banana-3", { size: "2K", aspect: "auto" }), { imageSize: "2K" });
  assert.deepEqual(P.imageConfigFor("gemini-3-pro-image", { size: "4K", aspect: "3:4" }), { aspectRatio: "3:4", imageSize: "4K" });
  assert.deepEqual(P.imageConfigFor("gemini-2.5-flash-image", { size: "2K", aspect: "auto" }), {});
});

test("modern mode asks for a new-looking photo without the old-photo wording, identity rules intact", () => {
  const p = build({ style: "modern", intensity: "strong" }, bwPortrait);
  assert.match(p, /photographed today/);
  assert.match(p, IDENTITY);
  assert.match(p, /make lips fuller/);
  assert.match(p, /dust or small dark specks into freckles/);
  assert.match(p, /Colorize the photograph/);
  assert.doesNotMatch(p, /conservative restoration|Restore only what is necessary|well[- ]preserved|film grain may remain|Keep the original lighting/);
  assert.doesNotMatch(build({ style: "auto" }, bwPortrait), /photographed today|make lips fuller/);
});

test("photo notes: analysis by default, the user's edit wins, cleared means none", () => {
  const a = { ...bwPortrait, repair: ["Vết xước trên má"], keep: ["Mí mắt sụp"] };
  assert.match(build({}, a), /remove it where still present:\n- Vết xước trên má/);
  assert.match(build({}, a), /must stay exactly as they are .*:\n- Mí mắt sụp/);
  const edited = build({ repair: "- một\n\n  hai ", keep: "" }, a);
  assert.match(edited, /:\n- một\n- hai\n\n/);
  assert.doesNotMatch(edited, /Vết xước|Mí mắt|must stay exactly as they are/);
});
