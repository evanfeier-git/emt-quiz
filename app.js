/* EMT-B Quiz Bank — static, no accounts. Progress lives in localStorage only. */
(function () {
  "use strict";
  var DATA = window.EMTQ;
  var SET_SIZE = 20;
  var REC_KEY = "emtq-v1";       // {qid: {r, w, last}}
  var MOCK_KEY = "emtq-mocks-v1"; // {scopeId: {score, total, when}}
  var RUN_KEY = "emtq-run-v1";    // the one in-flight run, so a refresh resumes it

  var qById = {};
  DATA.questions.forEach(function (q) { qById[q.id] = q; });
  var chById = {};
  DATA.chapters.forEach(function (c) { chById[c.id] = c; });

  function load(key) {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; }
  }
  function save(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); } catch (e) { /* private mode */ }
  }
  var recs = load(REC_KEY);
  var mocks = load(MOCK_KEY);

  // Pre-generated per-chapter answer explanations (exp/chNN.json), lazy-loaded.
  // Missing files just mean no Why button — the quiz works without them.
  var expCache = {};   // ch -> {qid: text} | false
  var expWait = {};    // ch -> Promise
  function loadExp(ch) {
    if (!(ch in expWait)) {
      expWait[ch] = fetch("exp/" + ch + ".json")
        .then(function (r) { return r.ok ? r.json() : false; })
        .catch(function () { return false; })
        .then(function (j) { expCache[ch] = j || false; return expCache[ch]; });
    }
    return expWait[ch];
  }

  // ---- in-flight run persistence: a refresh or killed tab resumes mid-run ----

  function saveRun(run) {
    save(RUN_KEY, {
      route: run.route,
      ids: run.list.map(function (q) { return q.id; }),
      // `i` is saved explicitly now: with Back, the position is no longer the
      // same thing as how many answers have been given.
      i: run.i,
      picks: run.picks, orders: run.orders, extra: run.extra,
      requeue: run.requeue
    });
  }
  function clearRun() {
    try { localStorage.removeItem(RUN_KEY); } catch (e) { /* private mode */ }
  }
  function loadRun(scope, kind) {
    var raw = load(RUN_KEY);
    if (!raw.route || raw.route !== scope.id + "/" + kind) return null;
    var list = [];
    for (var i = 0; i < (raw.ids || []).length; i++) {
      var q = qById[raw.ids[i]];
      if (!q) return null;       // the question pool changed since; start fresh
      list.push(q);
    }
    if (!list.length || !raw.picks || raw.picks.length > list.length) return null;
    var right = 0;
    raw.picks.forEach(function (p, j) { if (p === list[j].a) right++; });
    var sane = raw.orders && raw.orders.length === list.length &&
               raw.extra && raw.extra.length === list.length;
    return {
      route: raw.route, scope: scope, kind: kind, list: list,
      // A run saved before Back existed has no `i`; its position was its answer
      // count, so fall back to that rather than dropping someone mid-mock.
      i: Math.min(typeof raw.i === "number" ? raw.i : raw.picks.length, list.length),
      right: right, blind: kind === "mock",
      picks: raw.picks.slice(), done: false,
      extra: sane ? raw.extra : list.map(function () { return false; }),
      requeue: raw.requeue || {},
      orders: sane ? raw.orders
                   : list.map(function () { return shuffle([0, 1, 2, 3]); })
    };
  }

  function record(qid, right) {
    var r = recs[qid] || { r: 0, w: 0, last: "" };
    if (right) { r.r++; r.last = "r"; } else { r.w++; r.last = "w"; }
    recs[qid] = r;
    save(REC_KEY, recs);
  }

  function shuffle(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function fmtDate(iso) {
    var p = iso.split("-");
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  function isPast(iso) {
    var p = iso.split("-");
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    var today = new Date(); today.setHours(0, 0, 0, 0);
    return d < today;
  }

  // ---- scopes --------------------------------------------------------------

  // Weighted sample without replacement (Efraimidis-Spirakis): a question's sort
  // key is random^(1/w), so a chapter worth 2.5x an average one comes up about
  // 2.5x as often — a tilt, never an exclusion, and still random every round.
  function wshuffle(list) {
    return list.map(function (q) {
      var w = (chById[q.ch] && chById[q.ch].w) || 1;
      return { q: q, k: Math.pow(Math.random(), 1 / w) };
    }).sort(function (a, b) { return b.k - a.k; })
      .map(function (x) { return x.q; });
  }

  function scopeQs(chapters) {
    var want = {};
    chapters.forEach(function (c) { want[c] = true; });
    return DATA.questions.filter(function (q) { return want[q.ch]; });
  }

  // The three nested sizes, in widening order. Used for the chapter pickers and
  // named the same way as the exam presets so one vocabulary covers the site.
  var TIERS = [
    { key: "core", tier: 0, short: "Core", hint: "start here" },
    { key: "likely", tier: 1, short: "Core + likely", hint: "adds the next band" },
    { key: null, tier: null, short: "Everything", hint: "adds the long shots" }
  ];
  function tierByVal(tier) {
    var want = tier == null ? null : tier;
    for (var i = 0; i < TIERS.length; i++) if (TIERS[i].tier === want) return TIERS[i];
    return null;
  }
  function tierByKey(k) {
    for (var i = 0; i < TIERS.length; i++) if (TIERS[i].key === k) return TIERS[i];
    return null;
  }
  function inTier(qs, tier) {
    if (tier == null) return qs;
    return qs.filter(function (q) { return q.t <= tier; });
  }

  function resolveScope(id) {
    // "ch16" is the whole chapter; "ch16-core" / "ch16-likely" are its nested
    // sizes. Preset ids also contain a dash ("final-core"), but their base is
    // not a chapter id, so they fall through to the preset loop below.
    var dash = id.indexOf("-");
    var base = dash > 0 ? id.slice(0, dash) : id;
    if (chById[base]) {
      var c = chById[base];
      var def = dash > 0 ? tierByKey(id.slice(dash + 1)) : TIERS[TIERS.length - 1];
      if (!def || (dash > 0 && def.tier == null)) return null;  // no "ch16-all" route
      return { id: id, label: "Ch " + c.num + " · " + c.title +
                 (def.tier == null ? "" : " · " + def.short),
               chapters: [base], qs: inTier(scopeQs([base]), def.tier),
               mock: 20, isChapter: true, baseCh: base, tier: def.tier };
    }
    for (var i = 0; i < DATA.presets.length; i++) {
      var p = DATA.presets[i];
      if (p.id === id) {
        // Nested scopes on one pool: tier 0 = Core, 1 = Core + likely, absent
        // = everything.
        var qs;
        if (p.ids) {
          // An explicit list of questions rather than a chapter/tier scope.
          var pick = {};
          p.ids.forEach(function (x) { pick[x] = true; });
          qs = DATA.questions.filter(function (q) { return pick[q.id]; });
        } else {
          qs = inTier(scopeQs(p.chapters), p.tier == null ? null : p.tier);
        }
        return { id: id, label: p.label, chapters: p.chapters, qs: qs,
                 isList: !!p.ids,
                 tier: p.tier == null ? null : p.tier,
                 mock: p.mock || 20, date: p.date, isChapter: false };
      }
    }
    return null;
  }

  // One indented row inside a nested group — shared by the home page's exam card
  // and each chapter's own picker, so the two always look and read alike.
  // How much of the final a chapter is likely to be worth. Only the ends are
  // labelled: the middle is where the estimate is least certain anyway.
  function yieldTag(c) {
    if (c.band === "heavy") return '<span class="tag heavy">high yield</span>';
    if (c.band === "light") return '<span class="tag light">low yield</span>';
    return "";
  }

  function nestRow(href, depth, title, hint, qs, here) {
    var pr = progress(qs);
    return '<a class="nest d' + depth + (here ? " here" : "") + '" href="' + href + '">' +
      '<div class="top"><span class="title">' + esc(title) + "</span>" +
      '<span class="meta">' + pr.total.toLocaleString() + "</span></div>" +
      '<div class="sub">' + (hint ? esc(hint) + " · " : "") + pr.seen +
      " seen · " + pr.right + " right</div>" + bar(pr) + "</a>";
  }

  function progress(qs) {
    var seen = 0, right = 0;
    qs.forEach(function (q) {
      var r = recs[q.id];
      if (r && r.last) { seen++; if (r.last === "r") right++; }
    });
    return { total: qs.length, seen: seen, right: right, wrong: seen - right };
  }

  function misses(qs) {
    return qs.filter(function (q) { var r = recs[q.id]; return r && r.last === "w"; });
  }

  function bar(p) {
    if (!p.total) return "";
    return '<div class="bar"><span class="ok" style="width:' + (100 * p.right / p.total) +
      '%"></span><span class="bad" style="width:' + (100 * p.wrong / p.total) + '%"></span></div>';
  }

  // ---- views ---------------------------------------------------------------

  var app = document.getElementById("app");
  var currentRun = null;   // {route, list, i, right, blind, picks, orders, scope, done}

  function render() {
    var h = location.hash.replace(/^#\/?/, "");
    var parts = h.split("/").filter(Boolean);
    window.scrollTo(0, 0);
    if (!parts.length) return home();
    if (parts[0] === "s" && parts[1]) {
      var scope = resolveScope(parts[1]);
      if (!scope) return home();
      if (parts.length === 2) return scopeView(scope);
      return runner(scope, parts.slice(2).join("/"));
    }
    home();
  }

  function home() {
    currentRun = null;
    document.getElementById("headnote").textContent =
      DATA.questions.length.toLocaleString() + " questions";
    var html = "<h2>Study for</h2>";
    var dateTag = function (iso) {
      return isPast(iso) ? '<span class="tag past">past · ' + fmtDate(iso) + "</span>"
                         : '<span class="tag date">' + fmtDate(iso) + "</span>";
    };
    // An exam's scopes are nested, so they render INSIDE one card, each step
    // indented under the one it contains — not as three look-alike siblings.
    var inGroup = {};
    (DATA.groups || []).forEach(function (g) {
      var members = DATA.presets.filter(function (p) { return p.group === g.id; });
      if (!members.length) return;
      members.forEach(function (p) { inGroup[p.id] = true; });
      var widest = resolveScope(members[members.length - 1].id);
      html += '<div class="card group"><div class="top"><span class="title">' +
        esc(g.label) + "</span>" + dateTag(g.date) + "</div>" +
        '<div class="sub">' + widest.qs.length.toLocaleString() + " questions in " +
        members.length + " nested sizes — each adds to the one above</div>";
      members.forEach(function (p, i) {
        var def = tierByVal(p.tier == null ? null : p.tier);
        html += nestRow("#/s/" + p.id, i + 1, p.short || p.label,
                        def ? def.hint : null, resolveScope(p.id).qs, false);
      });
      html += "</div>";
    });
    // Anything not in a group (or any payload without groups at all) keeps the
    // old flat card, so a stale data.js can never render an empty home page.
    DATA.presets.filter(function (p) { return !inGroup[p.id]; })
      .sort(function (a, b) { return (isPast(a.date) - isPast(b.date)) || (a.date < b.date ? -1 : 1); })
      .forEach(function (p) {
        var pr = progress(resolveScope(p.id).qs);
        html += '<a class="card" href="#/s/' + p.id + '">' +
          '<div class="top"><span class="title">' + esc(p.label) + "</span>" +
          dateTag(p.date) + "</div>" +
          '<div class="sub">' + (p.note ? esc(p.note) + " · " : "") +
          pr.total.toLocaleString() + " questions · " +
          pr.seen + " seen · " + pr.right + " right</div>" + bar(pr) + "</a>";
      });
    // Counts come from the payload, never hardcoded: a rebuild that re-tiers
    // must not leave the explainer quoting stale numbers.
    var tc = { 0: 0, 1: 0, 2: 0 }, qz = { 0: 0, 1: 0, 2: 0 };
    DATA.questions.forEach(function (q) { tc[q.t]++; if (q.src === "quiz") qz[q.t]++; });
    var nCore = tc[0], nNext = tc[0] + tc[1], nAll = DATA.questions.length;
    var N = function (x) { return x.toLocaleString(); };
    html += '<div class="card"><details><summary><b>&#9432; What\'s in Core, ' +
      "Core + likely, and Everything?</b></summary>" +
      "<p>They are not three different question banks — they are three sizes of " +
      "the same one. Core sits inside Core + likely, which sits inside " +
      "Everything (" + N(nAll) + " questions). Your right/wrong history follows " +
      "each question, so moving between the sizes never loses progress.</p>" +

      "<p><b>Core &mdash; " + N(nCore) + " questions</b><br>" +
      "All " + N(qz[0]) + " questions recorded from the Canvas chapter quizzes, " +
      "plus the " + N(nCore - qz[0]) + " bank questions that turn up across the " +
      "most Quizlet sets. Every question from the practice final on Canvas is " +
      "in here too. Start here.</p>" +

      "<p><b>Core + likely &mdash; " + N(nNext) + "</b><br>" +
      "Everything in Core, plus " + N(tc[1]) + " more bank questions: the next " +
      "band down by copy count. Widen to this once Core feels solid.</p>" +

      "<p><b>Everything &mdash; " + N(nAll) + "</b><br>" +
      "The two above plus the remaining " + N(tc[2]) + " bank questions — the " +
      "ones that turned up in only one Quizlet set, or that are reworded " +
      "near-copies of a question already in Core or Core + likely.</p>" +

      "<p><b>How the ranking works.</b> Bank questions are ranked by how many " +
      "separate Quizlet sets carry them. A question copied into many sets is far " +
      "likelier to be a genuine item from the publisher's test bank — the bank the " +
      "written final is built from — while a one-off is more likely to be someone's " +
      "own wording or a question from a different course. Canvas questions all go " +
      "in Core regardless, because the in-class quizzes reused them word for word.</p>" +

      "</details></div>";
    var heavies = DATA.chapters.filter(function (c) { return c.band === "heavy"; })
      .map(function (c) { return c.title.toLowerCase(); });
    html += "<h2>Chapters</h2>" +
      '<div class="card"><details><summary><b>&#9432; What do ' +
      '<span class="tag heavy">high yield</span> and ' +
      '<span class="tag light">low yield</span> mean?</b></summary>' +
      "<p>How much of the final a chapter is likely to be worth, going by how " +
      "often it turns up on the practice final. The " + heavies.length +
      " marked high yield — " + esc(heavies.join(", ")) + " — carry several " +
      "times what an average chapter does. The ones marked low yield carry a " +
      "fraction of one. Everything in between is left untagged, because that is " +
      "where the estimate is least worth trusting.</p>" +
      "<p><b>Practice 20</b> leans the same way: your own missed questions come " +
      "first, then unseen questions weighted toward the heavier chapters — a " +
      "tilt, not a filter, so nothing drops out of rotation. Mock quizzes stay " +
      "an even draw, so a score still means what it meant last week.</p>" +
      "</details></div>";
    DATA.chapters.forEach(function (c) {
      var pr = progress(scopeQs([c.id]));
      html += '<a class="card" href="#/s/' + c.id + '">' +
        '<div class="top"><span class="title">Ch ' + c.num + " · " + esc(c.title) +
        "</span>" + yieldTag(c) + '<span class="meta">' + c.total + "</span></div>" +
        bar(pr) + "</a>";
    });
    html += "<h2>About</h2>" +
      '<div class="card"><details><summary><b>Where these questions come from</b>, ' +
      "and why drilling them is worth your time</summary>" +
      "<p>Two sources, merged, with duplicates removed so a mock never asks the same " +
      "thing twice:</p>" +
      '<p><span class="tag quiz">Canvas quiz</span> questions were recorded from the ' +
      "course's own Canvas chapter quizzes, with the answers that scored correct. Early " +
      "in-class quizzes drew about half their questions word for word from this " +
      "pool; the 12/4 medical review mostly used freshly worded bank questions " +
      "instead, so drill both sides.</p>" +
      "<p>The rest reconstruct the publisher's test bank for the AAOS <i>Emergency " +
      "Care</i> 12e textbook, the same bank the chapter quizzes draw on and the one " +
      "the written final is built from. There is no official bank file here: these " +
      "were gathered from publicly shared Quizlet sets, filtered to the ones that look " +
      "like genuine bank exports, with answer keys set by majority agreement across " +
      "sets.</p>" +
      "<p>Two checks back them. First, every bank question was re-answered blind, " +
      "without the key, and the two were compared: 96.4% matched, and each of the 71 " +
      "disagreements was settled against the book itself (the listed key held for 46, " +
      "23 were re-keyed to the book's answer, and 2 broken questions were dropped). " +
      "Second, on this fall's in-class quizzes, the questions that didn't come word " +
      "for word from the chapter-quiz records have matched this pool. A rare wrong " +
      "key can still slip through; when in doubt, the book wins.</p>" +
      "<p>Why quiz yourself instead of rereading: practice testing is one of only two " +
      "study techniques rated high-utility in the learning research (Dunlosky et al. " +
      "2013). Producing an answer, seeing whether you were right, and re-drilling " +
      "your misses is what makes it stick.</p></details></div>";
    app.innerHTML = html;
  }

  function scopeView(scope) {
    currentRun = null;
    document.getElementById("headnote").textContent = "";
    var pr = progress(scope.qs);
    var nm = misses(scope.qs).length;
    var html = '<div class="crumb"><a href="#/">&larr; Home</a></div>' +
      '<div class="card"><div class="top"><span class="title">' + esc(scope.label) +
      "</span>" + (scope.date ? '<span class="tag ' + (isPast(scope.date) ? "past" : "date") +
      '">' + fmtDate(scope.date) + "</span>" : "") + "</div>" +
      '<div class="sub">' + pr.total.toLocaleString() + " questions · " + pr.seen +
      " seen · " + pr.right + " right</div>" + bar(pr) + "</div>";

    // Same three nested sizes inside a single chapter, for drilling just the
    // higher-odds questions of one topic. The open one is highlighted.
    if (scope.isChapter) {
      var chQs = scopeQs([scope.baseCh]);
      html += '<div class="card group"><div class="sub">All of it, or just the ' +
        "higher-odds questions — your history is shared either way</div>";
      TIERS.forEach(function (tv, i) {
        var qs = inTier(chQs, tv.tier);
        if (!qs.length) return;
        html += nestRow("#/s/" + scope.baseCh + (tv.key ? "-" + tv.key : ""), i + 1,
                        tv.short, tv.hint, qs,
                        scope.tier == null ? tv.tier == null : scope.tier === tv.tier);
      });
      html += "</div>";
    }

    var lastMock = mocks[scope.id];
    html += '<div class="btnrow">' +
      // A short fixed list is a practice quiz: every question once, with
      // feedback as you go, and no blind mock.
      (scope.isList ?
        '<a class="btn" href="#/s/' + scope.id + '/all"><b>Practice all ' +
        scope.qs.length + "</b> · feedback as you go</a>" :
        (scope.isChapter ? "" :
          '<a class="btn" href="#/s/' + scope.id + '/round"><b>Practice 20</b> · feedback as you go</a>') +
        '<a class="btn" href="#/s/' + scope.id + '/mock">Mock quiz · ' + scope.mock +
        ", scored at the end" +
        (lastMock ? " · last " + lastMock.score + "/" + lastMock.total : "") + "</a>") +
      (nm ? '<a class="btn" href="#/s/' + scope.id + '/misses">Review ' + nm + " missed</a>" : "") +
      "</div>";

    if (scope.isChapter) {
      html += "<h2>Sets of " + SET_SIZE + "</h2>";
      var n = Math.ceil(scope.qs.length / SET_SIZE);
      for (var i = 0; i < n; i++) {
        var slice = scope.qs.slice(i * SET_SIZE, (i + 1) * SET_SIZE);
        var sp = progress(slice);
        var done = sp.seen === sp.total;
        html += '<a class="card" href="#/s/' + scope.id + "/set/" + (i + 1) + '">' +
          '<div class="top"><span class="title">Set ' + (i + 1) +
          (done ? " ✓" : "") + '</span><span class="meta">' + sp.right + "/" + sp.total +
          " right</span></div>" + bar(sp) + "</a>";
      }
    } else if (!scope.isList) {
      html += "<h2>Its chapters</h2>";
      scope.chapters.forEach(function (cid) {
        var c = chById[cid];
        if (!c) return;
        var cp = progress(scopeQs([cid]));
        html += '<a class="card" href="#/s/' + cid + '">' +
          '<div class="top"><span class="title">Ch ' + c.num + " · " + esc(c.title) +
          '</span><span class="meta">' + c.total + "</span></div>" + bar(cp) + "</a>";
      });
    }
    app.innerHTML = html;
  }

  // ---- runners -------------------------------------------------------------

  function buildList(scope, kind) {
    var setM = kind.match(/^set\/(\d+)$/);
    if (setM) {
      var i = +setM[1] - 1;
      return scope.qs.slice(i * SET_SIZE, (i + 1) * SET_SIZE);
    }
    if (kind === "misses") return shuffle(misses(scope.qs));
    if (kind === "all") {
      // The whole list once: earlier misses first, then everything else.
      var ms = shuffle(misses(scope.qs));
      return ms.concat(shuffle(scope.qs.filter(function (q) { return ms.indexOf(q) < 0; })));
    }
    if (kind === "round") {
      var m = shuffle(misses(scope.qs)).slice(0, 5);
      var inRound = {};
      m.forEach(function (q) { inRound[q.id] = true; });
      var unseen = scope.qs.filter(function (q) { return !recs[q.id] && !inRound[q.id]; });
      // Random within each source so chapters interleave, but chapter-quiz
      // questions still come before bank ones (they're the likelier quiz items).
      var uq = wshuffle(unseen.filter(function (q) { return q.src === "quiz"; }));
      var ub = wshuffle(unseen.filter(function (q) { return q.src === "bank"; }));
      var list = m.concat(uq.concat(ub).slice(0, SET_SIZE - m.length));
      if (list.length < SET_SIZE) {
        var rest = shuffle(scope.qs.filter(function (q) { return !inRound[q.id]; }))
          .filter(function (q) { return list.indexOf(q) < 0; });
        list = list.concat(rest.slice(0, SET_SIZE - list.length));
      }
      return list;
    }
    if (kind === "mock") {
      var quiz = shuffle(scope.qs.filter(function (q) { return q.src === "quiz"; }));
      var bank = shuffle(scope.qs.filter(function (q) { return q.src === "bank"; }));
      var nq = Math.min(Math.ceil(scope.mock / 2), quiz.length);
      var nb = Math.min(scope.mock - nq, bank.length);
      var list2 = quiz.slice(0, nq).concat(bank.slice(0, nb));
      if (list2.length < scope.mock) {
        list2 = list2.concat(quiz.slice(nq, nq + scope.mock - list2.length));
      }
      return shuffle(list2);
    }
    return [];
  }

  function runner(scope, kind) {
    var route = scope.id + "/" + kind;
    if (!currentRun || currentRun.route !== route || currentRun.done) {
      currentRun = loadRun(scope, kind);
      if (currentRun && currentRun.i >= currentRun.list.length) {
        // Everything was answered; the refresh happened on the last feedback
        // screen. Finish rather than re-asking the final question.
        currentRun.done = true;
        clearRun();
        summary();
        return;
      }
      if (!currentRun) {
        var list = buildList(scope, kind);
        if (!list.length) {
          app.innerHTML = '<div class="crumb"><a href="#/s/' + scope.id +
            '">&larr; ' + esc(scope.label) + '</a></div><div class="empty">Nothing here yet.</div>';
          return;
        }
        currentRun = {
          route: route, scope: scope, kind: kind, list: list, i: 0, right: 0,
          blind: kind === "mock", picks: [], done: false,
          extra: list.map(function () { return false; }), requeue: {},
          orders: list.map(function (q) { return shuffle([0, 1, 2, 3]); })
        };
      }
    }
    renderQ();
  }

  function renderQ() {
    window.scrollTo(0, 0);
    var run = currentRun;
    var q = run.list[run.i];
    loadExp(q.ch);
    var order = run.orders[run.i];
    var tag = (!run.blind && q.src === "quiz") ? ' <span class="tag quiz">Canvas quiz</span>' : "";
    if (run.extra[run.i]) tag += ' <span class="tag past">again</span>';
    var html = '<div class="crumb"><a href="#/s/' + run.scope.id + '">&larr; ' +
      esc(run.scope.label) + '</a> · <a href="#" id="restart">start over</a></div>' +
      '<div class="qhead"><span>' + (run.i + 1) + " / " + run.list.length +
      "</span><span>Ch " + (+q.ch.slice(2)) + tag + "</span></div>" +
      '<div class="stem">' + esc(q.stem) + "</div>";
    order.forEach(function (oi, pos) {
      html += '<button class="opt" data-pos="' + pos + '" data-oi="' + oi + '">' +
        esc(q.opts[oi]) + "</button>";
    });
    html += '<div id="after"></div>';
    if (run.i > 0) {
      html += '<div class="btnrow"><button id="back">&larr; Back</button></div>';
    }
    app.innerHTML = html;
    Array.prototype.forEach.call(app.querySelectorAll(".opt"), function (b) {
      b.addEventListener("click", function () { answer(+b.dataset.oi); });
    });
    var bb = document.getElementById("back");
    if (bb && run.i > 0) bb.addEventListener("click", goBack);
    // Landing on a question that was already answered — by walking Back, or by
    // resuming a saved run onto one.
    var pick = run.picks[run.i];
    if (pick != null && !run.blind) {
      showFeedback(q, pick);
    } else if (pick != null) {
      // Blind: the pick is shown and still changeable, with a way forward that
      // does not require re-answering.
      Array.prototype.forEach.call(app.querySelectorAll(".opt"), function (b) {
        if (+b.dataset.oi === pick) b.classList.add("sel");
      });
      document.getElementById("after").innerHTML =
        '<div class="btnrow"><button class="primary" id="next">' +
        (run.i + 1 < run.list.length ? "Next" : "Finish") + "</button></div>";
      document.getElementById("next").addEventListener("click", step);
    }
    document.getElementById("restart").addEventListener("click", function (e) {
      e.preventDefault();
      clearRun();
      currentRun = null;
      runner(run.scope, run.kind);
    });
  }

  function answer(oi) {
    var run = currentRun;
    var q = run.list[run.i];
    var right = oi === q.a;
    var revising = run.picks[run.i] != null;
    record(q.id, right);
    // A blind run's score is recomputed from the picks when it finishes, since
    // Back means any answer can still change. Feedback runs can't be revised,
    // so they keep counting as they go.
    if (right && !run.blind) run.right++;
    run.picks[run.i] = oi;
    // The relearn requeue: a miss comes back ~5 questions later in the same run,
    // capped, until answered right. Requeued showings don't count in the score.
    if (!right && !run.blind && !revising) {
      var rq = run.requeue[q.id] || 0;
      if (rq < 4) {
        run.requeue[q.id] = rq + 1;
        var at = Math.min(run.i + 6, run.list.length);
        run.list.splice(at, 0, q);
        run.orders.splice(at, 0, shuffle([0, 1, 2, 3]));
        run.extra.splice(at, 0, true);
      }
    }
    saveRun(run);
    if (run.blind) { step(); return; }
    showFeedback(q, oi);
  }

  // The answered state of a question: options locked and marked, verdict, Why,
  // and the way onward. Shared by answering and by walking Back onto a question
  // already answered, so a revisited one looks exactly as it did.
  function showFeedback(q, oi) {
    var run = currentRun;
    var right = oi === q.a;
    Array.prototype.forEach.call(app.querySelectorAll(".opt"), function (b) {
      b.disabled = true;
      var boi = +b.dataset.oi;
      if (boi === q.a) b.classList.add(right ? "right" : "key");
      if (boi === oi && !right) b.classList.add("wrong");
    });
    var ex = expCache[q.ch];
    var hasWhy = !!(ex && ex[q.id]);
    var expHtml = hasWhy
      ? '<div class="expbox">' + esc(ex[q.id]) +
        '<div class="expnote">AI-written explanation. If it disagrees with the book, ' +
        "the book wins.</div></div>"
      : "";
    var after = document.getElementById("after");
    // A miss shows its explanation immediately; a right answer keeps it one tap away.
    after.innerHTML = '<div class="verdict ' + (right ? "ok" : "no") + '">' +
      (right ? "Right" : "The answer is highlighted") + "</div>" +
      '<div class="btnrow">' +
      (hasWhy && right ? '<button id="why">Why?</button>' : "") +
      '<button class="primary" id="next">' +
      (run.i + 1 < run.list.length ? "Next" : "Finish") + "</button></div>" +
      '<div id="expslot">' + (right ? "" : expHtml) + "</div>";
    if (hasWhy && right) {
      var wb = document.getElementById("why");
      wb.addEventListener("click", function () {
        if (wb.disabled) return;
        wb.disabled = true;
        document.getElementById("expslot").innerHTML = expHtml;
        scrollToExp();
      });
    }
    var nb = document.getElementById("next");
    nb.addEventListener("click", step);
    // A miss shows its explanation straight away, but it sits below the buttons
    // and on a phone that is under the fold. Scroll to it instead of to Next;
    // `nearest` leaves a short explanation at the bottom of the view and aligns
    // a long one to its top, so it reads from the beginning either way.
    if (!right && hasWhy) { nb.focus({ preventScroll: true }); scrollToExp(); }
    else nb.focus();
  }

  function scrollToExp() {
    var s = document.getElementById("expslot");
    if (s && s.scrollIntoView) s.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // Back: one question earlier, with whatever was answered there. In a feedback
  // run that is a read-only look at the verdict and explanation; in a blind mock
  // the pick is still live and can be changed, which is what makes Back worth
  // having on an exam rehearsal.
  function goBack() {
    var run = currentRun;
    if (!run || run.i <= 0) return;
    run.i--;
    saveRun(run);
    renderQ();
  }

  function step() {
    var run = currentRun;
    run.i++;
    // Save AFTER moving: answer() persists the pick at the old position, so
    // without this a reload would resume onto the question just answered.
    if (run.i < run.list.length) { saveRun(run); renderQ(); return; }
    run.done = true;
    clearRun();
    if (run.blind) {
      run.right = run.list.reduce(function (n, q, j) {
        return n + (run.picks[j] === q.a ? 1 : 0);
      }, 0);
      mocks[run.scope.id] = { score: run.right, total: run.list.length,
                              when: new Date().toISOString().slice(0, 10) };
      save(MOCK_KEY, mocks);
    }
    summary();
  }

  function summary() {
    var run = currentRun;
    // First attempts only: requeued showings are practice, not score.
    var total = 0, score = 0, missed = [];
    run.list.forEach(function (q, i) {
      if (run.extra[i]) return;
      total++;
      if (run.picks[i] === q.a) score++;
      else missed.push([q, run.picks[i]]);
    });
    var html = '<div class="crumb"><a href="#/s/' + run.scope.id + '">&larr; ' +
      esc(run.scope.label) + "</a></div>" +
      '<div class="bignum">' + score + " / " + total + "</div>" +
      '<div class="sub">' + (run.blind ? "Mock finished. Missed questions join your review pile."
        : "Done. Misses stay in the review pile until you get them right.") + "</div>";
    if (run.blind && missed.length) {
      var pend = [];
      missed.forEach(function (m) { if (!(m[0].ch in expCache)) pend.push(m[0].ch); });
      if (pend.length) {
        Promise.all(pend.map(loadExp)).then(function () {
          if (currentRun === run && run.done) summary();
        });
      }
      html += "<h2>Missed</h2>";
      missed.forEach(function (m) {
        var ex = expCache[m[0].ch];
        var why = ex && ex[m[0].id];
        html += '<div class="miss"><div class="mstem">' + esc(m[0].stem) + "</div>" +
          '<div class="m chose">You chose: ' + esc(m[0].opts[m[1]]) + "</div>" +
          '<div class="m keyed">Answer: ' + esc(m[0].opts[m[0].a]) + "</div>" +
          (why ? '<div class="m exp">' + esc(why) + "</div>" : "") + "</div>";
      });
    }
    html += '<div class="btnrow"><a class="btn" href="#/s/' + run.scope.id +
      '">Back to ' + esc(run.scope.label) + "</a>" +
      (run.kind === "round" ? '<button class="primary" id="again">Another round</button>' : "") +
      "</div>";
    app.innerHTML = html;
    var again = document.getElementById("again");
    if (again) again.addEventListener("click", function () {
      currentRun = null;
      runner(run.scope, run.kind);
    });
  }

  // ---- boot ----------------------------------------------------------------

  document.getElementById("resetAll").addEventListener("click", function (e) {
    e.preventDefault();
    if (confirm("Erase all progress saved in this browser?")) {
      localStorage.removeItem(REC_KEY);
      localStorage.removeItem(MOCK_KEY);
      clearRun();
      recs = {}; mocks = {};
      currentRun = null;
      location.hash = "#/";
      render();
    }
  });
  window.addEventListener("hashchange", render);
  window._emtq = { exp: expCache };   // test handle
  render();
})();
