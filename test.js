/* Smoke tests for app.js without a browser: a minimal DOM shim implementing
   exactly the APIs the app uses, then full drives of every runner. */
"use strict";
const fs = require("fs");
const vm = require("vm");

let failures = 0;
function ok(cond, msg) {
  if (cond) { console.log("  ok  " + msg); }
  else { failures++; console.log("FAIL  " + msg); }
}

// ---- DOM shim --------------------------------------------------------------

const liveEls = new Set();
const scrolledTo = [];

class El {
  constructor(id, attrs) {
    this.id = id || "";
    this._html = "";
    this.textContent = "";
    this.dataset = Object.assign({}, attrs || {});
    this.disabled = false;
    this._classes = new Set();
    this._listeners = {};
    this._children = null; // parsed from innerHTML, lazily
    this.classList = {
      add: (c) => this._classes.add(c),
      contains: (c) => this._classes.has(c),
    };
    liveEls.add(this);
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    // children built from the old html are gone
    if (this._children) { this._children.forEach((c) => liveEls.delete(c)); }
    this._children = null;
    this._html = v;
  }
  _parse() {
    if (this._children) return this._children;
    this._children = [];
    // buttons and anything carrying an id, non-nested parse is enough here
    const re = /<(button|div|a|span)\b([^>]*)>/g;
    let m;
    while ((m = re.exec(this._html))) {
      const attrs = m[2];
      const idm = attrs.match(/id="([^"]+)"/);
      const clsm = attrs.match(/class="([^"]+)"/);
      const el = new El(idm ? idm[1] : "");
      if (clsm) clsm[1].split(/\s+/).forEach((c) => el._classes.add(c));
      const dre = /data-([a-z]+)="([^"]*)"/g;
      let dm;
      while ((dm = dre.exec(attrs))) el.dataset[dm[1]] = dm[2];
      this._children.push(el);
    }
    return this._children;
  }
  querySelectorAll(sel) {
    const cls = sel.replace(/^\./, "");
    return this._parse().filter((c) => c._classes.has(cls));
  }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  click() { (this._listeners.click || []).forEach((fn) => fn({ preventDefault() {} })); }
  focus() {}
  // An explanation left under the fold is as good as no explanation, so where
  // the page scrolls is behaviour worth asserting on.
  scrollIntoView() { scrolledTo.push(this.id || ""); }
}

const roots = {
  app: new El("app"),
  headnote: new El("headnote"),
  resetAll: new El("resetAll"),
};

const documentShim = {
  getElementById(id) {
    if (roots[id]) return roots[id];
    for (const el of Array.from(liveEls)) {
      for (const c of el._parse ? el._parse() : []) if (c.id === id) return c;
    }
    return null;
  },
};

const store = {};
const localStorageShim = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
};

const windowShim = { scrollTo() {}, addEventListener(type, fn) { windowShim["_" + type] = fn; } };
const locationShim = { hash: "" };

const sandbox = {
  window: windowShim,
  document: documentShim,
  localStorage: localStorageShim,
  location: locationShim,
  confirm: () => true,
  fetch: () => Promise.resolve({ ok: false }),
  Promise,
  console,
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + "/data.js", "utf8"), sandbox);
const DATA = sandbox.window.EMTQ;
const appSrc = fs.readFileSync(__dirname + "/app.js", "utf8");
vm.runInContext(appSrc, sandbox);

function go(hash) { locationShim.hash = hash; windowShim._hashchange(); }
function opts() { return roots.app.querySelectorAll("opt"); }
function clickOpt(right) {
  const q = opts();
  const target = q.find((b) => (right ? b.dataset.oi === String(keyOf()) :
                                        b.dataset.oi !== String(keyOf())));
  target.click();
  return target;
}
function stemOf() {
  // the stem on screen identifies the question
  const sm = roots.app.innerHTML.match(/<div class="stem">([\s\S]*?)<\/div>/);
  return sm[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
function keyOf() {
  return DATA.questions.find((x) => x.stem === stemOf()).a;
}
function next() { documentShim.getElementById("next").click(); }

// ---- data invariants -------------------------------------------------------

console.log("data invariants");
ok(DATA.questions.length > 2000, DATA.questions.length + " questions in payload");
ok(DATA.questions.every((q) => q.opts.length === 4), "every question has 4 options");
ok(DATA.questions.every((q) => q.a >= 0 && q.a < 4), "every key is an option index");
ok(new Set(DATA.questions.map((q) => q.id)).size === DATA.questions.length, "ids unique");
const chIds = new Set(DATA.chapters.map((c) => c.id));
ok(DATA.questions.every((q) => chIds.has(q.ch)), "every question's chapter is listed");
ok(DATA.presets.every((p) => p.chapters.every((c) => /^ch\d\d$/.test(c))), "preset scopes well-formed");
ok(DATA.questions.every((q) => q.t === 0 || q.t === 1 || q.t === 2), "every question carries a tier");
ok(DATA.chapters.every((c) => typeof c.w === "number" && c.w > 0), "every chapter carries an exam weight");
const heavy = DATA.chapters.filter((c) => c.band === "heavy").map((c) => c.id);
ok(heavy.includes("ch17") && heavy.includes("ch11"), "cardiovascular and airway are high yield");
ok(DATA.chapters.find((c) => c.id === "ch17").w >
   DATA.chapters.find((c) => c.id === "ch20").w * 3, "and far outweigh endocrine");
ok(DATA.chapters.every((c) => c.w >= 0.2), "no chapter is weighted to nothing");
const t0 = DATA.questions.filter((q) => q.t === 0).length;
const t01 = DATA.questions.filter((q) => q.t <= 1).length;
ok(t0 > 1100 && t01 > 1500 && t01 < DATA.questions.length,
   "tiers nest sensibly (" + t0 + " core / " + t01 + " core+next / " + DATA.questions.length + ")");
ok(DATA.presets.some((p) => p.id === "final-core" && p.tier === 0)
   && DATA.presets.some((p) => p.id === "final-core-next" && p.tier === 1), "tier presets present");
ok(DATA.presets.every((p) => p.short && (p.group || p.ids)), "presets carry a short label and a group (id-list presets stand alone)");
const seenP = DATA.presets.find((p) => p.id === "review-54");
ok(seenP && seenP.ids.length >= 54 && seenP.mock === seenP.ids.length, "the review preset lists its questions (" + seenP.ids.length + ")");
ok(seenP.ids.every((i) => DATA.questions.some((q) => q.id === i)), "and every one of them is in the payload");
ok((DATA.groups || []).some((g) => g.id === "final"), "the final is a group, so its scopes nest");
ok(!DATA.presets.some((p) => p.id === "medical"), "medical preset retired");
const banned = /canvas|quizlet|evan|feiereisel|re-keyed|north seattle/i;
ok(!banned.test(JSON.stringify(DATA)), "no provenance strings in payload");

// ---- home ------------------------------------------------------------------

console.log("home view");
go("#/");
ok(roots.app.innerHTML.includes("Chapters"), "home renders chapter list");
ok(roots.app.innerHTML.includes("Written final"), "home groups the final into one card");
ok(roots.app.innerHTML.includes("Final review") && roots.app.innerHTML.includes("#/s/review-54"),
   "home shows the review quiz as its own card");
go("#/s/review-54");
ok(roots.app.innerHTML.includes("Practice all " + seenP.ids.length) && roots.app.innerHTML.includes("#/s/review-54/all"),
   "its scope page offers one practice run through the whole list");
ok(!roots.app.innerHTML.includes("Mock quiz") && !roots.app.innerHTML.includes("Its chapters"),
   "and no blind mock or chapter list");
go("#/s/review-54/all");
ok(roots.app.innerHTML.includes(String(seenP.ids.length)) && !roots.app.innerHTML.includes("Nothing here yet"),
   "the practice run starts with the whole list queued");
delete store["emtq-run-v1"];
go("#/");
ok(roots.app.innerHTML.includes("high yield"), "chapter rows carry the yield tag");
ok(/What do .*high yield.* and .*low yield.* mean/s.test(roots.app.innerHTML),
   "the yield tags are explained where they appear, under the Chapters heading");
ok(roots.app.innerHTML.indexOf("What do") > roots.app.innerHTML.indexOf("<h2>Chapters</h2>"),
   "and that block sits with the chapter list, not inside the tier explainer");
ok(/patient assessment|airway management/i.test(roots.app.innerHTML),
   "it names the high-yield chapters from the payload, not a hardcoded list");
ok(/class="nest d1[^"]*"[\s\S]*?Core[\s\S]*?class="nest d2[^"]*"[\s\S]*?Core \+ likely[\s\S]*?class="nest d3[^"]*"[\s\S]*?Everything/
   .test(roots.app.innerHTML), "its three sizes nest, widening as they indent");
ok(!/Core \+ Next/i.test(roots.app.innerHTML), "the confusing 'Next' label is gone");
ok(!roots.app.innerHTML.includes("Medical review quiz"), "the medical preset is retired");
ok(roots.app.innerHTML.includes("What&#x27;s in Core") || roots.app.innerHTML.includes("What's in Core"),
   "home has the tier explainer");
const coreN = DATA.questions.filter((q) => q.t === 0).length.toLocaleString();
const quizN = DATA.questions.filter((q) => q.src === "quiz").length.toLocaleString();
ok(roots.app.innerHTML.includes(coreN) && roots.app.innerHTML.includes(quizN),
   "explainer quotes live counts, not hardcoded ones (" + coreN + " / " + quizN + ")");
ok(/Canvas chapter quizzes/.test(roots.app.innerHTML)
   && /Quizlet sets/.test(roots.app.innerHTML), "explainer names the actual sources");
ok(/Core sits inside Core \+ likely/.test(roots.app.innerHTML),
   "explainer states the nesting in words too");
ok(roots.headnote.textContent.includes("questions"), "headnote shows the pool size");
ok(roots.app.innerHTML.includes("Where these questions come from"), "home has the About block");
ok(roots.app.innerHTML.includes("96.4%"), "About states the blind-check match rate");
ok(!/\bnsc\b|north seattle|seattle colleges|feiereisel/i.test(roots.app.innerHTML),
   "no school or personal identifiers in the rendered page (tool names are deliberate)");

// ---- chapter sets ----------------------------------------------------------

console.log("chapter set flow");
go("#/s/ch16");
ok(roots.app.innerHTML.includes("Sets of 20"), "chapter view lists sets");
ok(roots.app.innerHTML.includes("Mock"), "chapter view offers a mock");
ok(/class="nest d1[^"]*"[\s\S]*?Core/.test(roots.app.innerHTML),
   "a chapter offers the same three nested sizes");
ok(/class="nest d3 here"/.test(roots.app.innerHTML),
   "the whole chapter is the highlighted size by default");

const ch16 = DATA.questions.filter((q) => q.ch === "ch16");
const ch16core = ch16.filter((q) => q.t === 0);
go("#/s/ch16-core");
ok(roots.app.innerHTML.includes("Ch 16") && roots.app.innerHTML.includes("Core"),
   "a chapter's Core scope resolves");
ok(roots.app.innerHTML.includes(ch16core.length + " questions"),
   "and counts only its tier-0 questions (" + ch16core.length + " of " + ch16.length + ")");
ok(/class="nest d1 here"/.test(roots.app.innerHTML), "Core is highlighted while open");
go("#/s/ch16-core/set/1");
const coreStems = new Set(ch16core.map((q) => q.stem));
let seenAll = true, cn = 0;
while (opts().length) {
  if (!coreStems.has(stemOf())) seenAll = false;
  clickOpt(true); next(); cn++; if (cn > 25) break;
}
ok(seenAll && cn > 0, "a chapter-Core set serves only Core questions (" + cn + ")");
go("#/s/ch16-nope");
ok(roots.app.innerHTML.includes("Chapters"), "an unknown tier suffix falls back home");
go("#/s/ch16");

go("#/s/ch16/set/1");
ok(opts().length === 4, "set runner shows 4 options");
// answer all: the first two questions stay wrong on every showing, rest right
const wrongStems = [];
let taps = 0, sawAgain = false, grew = false;
while (opts().length) {
  const stem = stemOf();
  if (wrongStems.length < 2 && wrongStems.indexOf(stem) < 0) wrongStems.push(stem);
  if (roots.app.innerHTML.indexOf(">again<") >= 0) sawAgain = true;
  clickOpt(wrongStems.indexOf(stem) < 0);
  if (taps === 0) {
    const after = documentShim.getElementById("after");
    ok(after && after.innerHTML.includes("verdict"), "feedback appears after answering");
  }
  next();
  if (roots.app.innerHTML.indexOf("/ 21<") >= 0) grew = true;
  taps++;
  if (taps > 60) break;
}
ok(taps === 28, "relearn: 20 + two misses x 4 repeats = 28 showings (" + taps + ")");
ok(grew, "run grows when a question is missed");
ok(sawAgain, "requeued showings carry the again tag");
ok(roots.app.innerHTML.includes("18 / 20"), "set summary scores first attempts 18/20");
const recs = JSON.parse(store["emtq-v1"]);
ok(Object.keys(recs).length === 20, "20 records persisted to localStorage");
ok(Object.values(recs).filter((r) => r.last === "w").length === 2, "2 misses recorded");

// ---- misses review ---------------------------------------------------------

console.log("misses review");
go("#/s/ch16");
ok(roots.app.innerHTML.includes("Review 2 missed"), "scope view counts the 2 misses");
go("#/s/ch16/misses");
ok(opts().length === 4, "misses runner starts");
clickOpt(true); next();
clickOpt(true); next();
ok(roots.app.innerHTML.includes("2 / 2"), "misses cleared 2/2");
go("#/s/ch16");
ok(!roots.app.innerHTML.includes("Review"), "review pile empties once answered right");

// ---- mock ------------------------------------------------------------------

console.log("mock flow");
go("#/s/final-core/mock");
let n = 0, mockMaxT = 0;
const mockChs = new Set();
while (opts().length) {
  const mq = DATA.questions.find((x) => x.stem === stemOf());
  mockChs.add(mq.ch); mockMaxT = Math.max(mockMaxT, mq.t);
  clickOpt(n % 2 === 0); n++; if (n > 120) break;
}
ok(n === 100, "Core mock served the full 100 blind questions (" + n + ")");
ok(mockChs.size >= 3, "mock draw is random across chapters (" + mockChs.size + " chapters)");
ok(mockMaxT === 0, "Core mock draws only tier-0 questions");
ok(roots.app.innerHTML.includes("50 / 100"), "mock scored 50/100");
ok(roots.app.innerHTML.includes("Missed"), "mock lists the misses");
ok(roots.app.innerHTML.includes("You chose"), "miss review shows the chosen option");
const mocks = JSON.parse(store["emtq-mocks-v1"]);
ok(mocks["final-core"] && mocks["final-core"].score === 50, "mock score persisted under its own scope");
go("#/s/final-core");
ok(roots.app.innerHTML.includes("last 50/100"), "scope view shows last mock score");

// ---- round -----------------------------------------------------------------

console.log("weighted round draw");
// Over many rounds a heavy chapter must appear more than a light one of similar
// size — the tilt is the feature, and a flat shuffle would hide a broken weight.
{
  const before = JSON.stringify(store);
  let hv = 0, lt = 0;
  for (let t = 0; t < 12; t++) {
    store["emtq-v1"] = "{}";
    vm.runInContext(appSrc, sandbox);
    go("#/s/final/round");
    while (opts().length) {
      const q = DATA.questions.find((x) => x.stem === stemOf());
      const band = DATA.chapters.find((c) => c.id === q.ch).band;
      if (band === "heavy") hv++; else if (band === "light") lt++;
      clickOpt(true); next();
    }
  }
  ok(hv > lt, "practice rounds lean toward high-yield chapters (" + hv + " vs " + lt + ")");
  Object.keys(store).forEach((k) => delete store[k]);
  Object.assign(store, JSON.parse(before));
  vm.runInContext(appSrc, sandbox);
}

console.log("round flow");
go("#/s/final/round");
let r = 0;
const roundChs = new Set();
while (opts().length) {
  roundChs.add(DATA.questions.find((x) => x.stem === stemOf()).ch);
  clickOpt(true); next(); r++; if (r > 30) break;
}
ok(r === 20, "round served exactly 20 (" + r + ")");
ok(roundChs.size >= 3, "round mixes chapters, not payload order (" + roundChs.size + " chapters)");
ok(documentShim.getElementById("again") !== null, "round offers another round");

// ---- why button (pre-generated explanations) -------------------------------

console.log("scrolling to the explanation");
{
  injectExp("ch20");
  go("#/s/ch20/set/1");
  scrolledTo.length = 0;
  clickOpt(false);                                  // a miss explains itself
  ok(scrolledTo.includes("expslot"), "a miss scrolls its explanation into view");
  next();
  scrolledTo.length = 0;
  clickOpt(true);                                   // a right answer does not
  ok(!scrolledTo.includes("expslot"), "a right answer does not scroll — nothing shown yet");
  documentShim.getElementById("why").click();
  ok(scrolledTo.includes("expslot"), "tapping Why scrolls to what it revealed");
}

console.log("why button");
function injectExp(ch) {
  const map = {};
  DATA.questions.filter((q) => q.ch === ch)
    .forEach((q) => { map[q.id] = "Test explanation for " + q.id; });
  sandbox.window._emtq.exp[ch] = map;
}
injectExp("ch16");
go("#/s/ch16/set/1");
clickOpt(true);
const whyBtn = documentShim.getElementById("why");
ok(whyBtn !== null, "Why button appears after answering");
whyBtn.click();
const slot = documentShim.getElementById("expslot");
ok(slot && slot.innerHTML.includes("Test explanation"), "Why reveals the explanation");
ok(slot.innerHTML.includes("book wins"), "explanation carries the AI disclaimer");
ok(whyBtn.disabled, "one reveal only, the button disables");
next();
clickOpt(false);
const afterMiss = documentShim.getElementById("after");
ok(afterMiss && afterMiss.innerHTML.includes("Test explanation"),
   "a miss shows its explanation automatically");
ok(documentShim.getElementById("why") === null, "no Why button on a miss");
go("#/s/ch01/set/1");
clickOpt(true);
ok(documentShim.getElementById("why") === null,
   "no Why button where no explanation exists");

console.log("mock summary explanations");
injectExp("ch34");
go("#/s/ch34/mock");
let s = 0;
while (opts().length) { clickOpt(false); s++; if (s > 30) break; }
ok(s === 20, "ch34 mock served 20 (" + s + ")");
ok(roots.app.innerHTML.includes("m exp"), "mock misses carry explanations");
ok(roots.app.innerHTML.includes("Test explanation"), "explanation text renders in summary");

// ---- mid-run resume ----------------------------------------------------------

console.log("mid-run resume");
go("#/s/final-core/mock");
for (let k = 0; k < 7; k++) clickOpt(true);
ok(!!store["emtq-run-v1"], "in-flight run persists after each answer");
vm.runInContext(appSrc, sandbox);           // simulate a full page reload
ok(roots.app.innerHTML.includes("8 / 100"), "reload resumes the mock at question 8");
let res = 7;
while (opts().length) { clickOpt(false); res++; if (res > 120) break; }
ok(res === 100, "resumed mock completes the remaining 93 (" + res + ")");
ok(roots.app.innerHTML.includes("7 / 100"), "final score counts the 7 pre-refresh answers");
ok(!store["emtq-run-v1"], "a finished run clears the saved slot");
go("#/s/final-core/mock");
clickOpt(true);
documentShim.getElementById("restart").click();
ok(roots.app.innerHTML.includes("1 / 100") && !store["emtq-run-v1"],
   "start over discards the saved run and rebuilds");

// ---- back navigation -------------------------------------------------------

console.log("back: feedback run");
go("#/s/ch16/set/1");
const q1 = stemOf();
clickOpt(true); next();
const q2 = stemOf();
ok(q1 !== q2, "advanced to a second question");
documentShim.getElementById("back").click();
ok(stemOf() === q1, "Back returns to the previous question");
ok(/Right|answer is highlighted/.test(documentShim.getElementById("after").innerHTML),
   "and shows the verdict it had, not a fresh question");
ok(opts().every((b) => b.disabled), "a revisited answered question is read-only");
documentShim.getElementById("next").click();
ok(stemOf() === q2, "forward returns to where you were");
ok(!documentShim.getElementById("back").disabled, "Back stays available");

console.log("back: blind mock can change an answer");
store["emtq-v1"] = "{}";
vm.runInContext(appSrc, sandbox);
go("#/s/ch34/mock");
const m1 = DATA.questions.find((x) => x.stem === stemOf());
clickOpt(false);                       // answer Q1 wrong, auto-advances
const m2stem = stemOf();
documentShim.getElementById("back").click();
ok(stemOf() === m1.stem, "Back reaches the previous mock question");
ok(opts().some((b) => b.classList.contains("sel")), "the earlier pick is shown as selected");
ok(!opts().some((b) => b.disabled), "a blind question stays answerable");
ok(!/Right|highlighted|expbox/.test(documentShim.getElementById("after").innerHTML),
   "and reveals nothing about it — still blind");
clickOpt(true);                        // change it to the right answer
ok(stemOf() === m2stem, "changing the answer moves forward again");
let seen = 2;
while (opts().length) { clickOpt(true); seen++; if (seen > 40) break; }
const mk = JSON.parse(store["emtq-mocks-v1"]);
ok(mk.ch34.score === 20, "the corrected answer counts — 20/20, not 19 (" + mk.ch34.score + ")");

console.log("back: position survives a reload");
store["emtq-v1"] = "{}"; delete store["emtq-mocks-v1"];
vm.runInContext(appSrc, sandbox);
go("#/s/ch34/mock");
clickOpt(true); clickOpt(true); clickOpt(true);
documentShim.getElementById("back").click();
const atStem = stemOf();
vm.runInContext(appSrc, sandbox);      // full page reload
ok(stemOf() === atStem, "a reload resumes where Back left off, not at the frontier");

// ---- reset -----------------------------------------------------------------

console.log("reset");
roots.resetAll.click();
ok(!store["emtq-v1"] && !store["emtq-mocks-v1"], "reset clears both stores");

process.exit(failures ? 1 : 0);
