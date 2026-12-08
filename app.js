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
      i: raw.picks.length, right: right, blind: kind === "mock",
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

  function scopeQs(chapters) {
    var want = {};
    chapters.forEach(function (c) { want[c] = true; });
    return DATA.questions.filter(function (q) { return want[q.ch]; });
  }

  function resolveScope(id) {
    if (chById[id]) {
      var c = chById[id];
      return { id: id, label: "Ch " + c.num + " · " + c.title, chapters: [id],
               qs: scopeQs([id]), mock: 20, isChapter: true };
    }
    for (var i = 0; i < DATA.presets.length; i++) {
      var p = DATA.presets[i];
      if (p.id === id) {
        var qs = scopeQs(p.chapters);
        // Tier presets are nested zoom levels on one pool: 0 = core,
        // 1 = core + next; no tier field means everything.
        if (p.tier != null) qs = qs.filter(function (q) { return q.t <= p.tier; });
        return { id: id, label: p.label, chapters: p.chapters, qs: qs,
                 mock: p.mock || 20, date: p.date, isChapter: false };
      }
    }
    return null;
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
    var upcoming = DATA.presets.filter(function (p) { return !isPast(p.date); })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var past = DATA.presets.filter(function (p) { return isPast(p.date); });
    var html = "<h2>Study for</h2>";
    upcoming.concat(past).forEach(function (p) {
      var sc = resolveScope(p.id);
      var pr = progress(sc.qs);
      var tag = isPast(p.date)
        ? '<span class="tag past">past · ' + fmtDate(p.date) + "</span>"
        : '<span class="tag date">' + fmtDate(p.date) + "</span>";
      html += '<a class="card" href="#/s/' + p.id + '">' +
        '<div class="top"><span class="title">' + esc(p.label) + "</span>" + tag + "</div>" +
        '<div class="sub">' + pr.total.toLocaleString() + " questions · " +
        pr.seen + " seen · " + pr.right + " right</div>" + bar(pr) + "</a>";
    });
    // Counts come from the payload, never hardcoded: a rebuild that re-tiers
    // must not leave the explainer quoting stale numbers.
    var tc = { 0: 0, 1: 0, 2: 0 }, qz = { 0: 0, 1: 0, 2: 0 };
    DATA.questions.forEach(function (q) { tc[q.t]++; if (q.src === "quiz") qz[q.t]++; });
    var nCore = tc[0], nNext = tc[0] + tc[1], nAll = DATA.questions.length;
    var N = function (x) { return x.toLocaleString(); };
    html += '<div class="card"><details><summary><b>&#9432; What\'s in Core, ' +
      "Next, and everything?</b></summary>" +
      "<p>All three drill the same " + N(nAll) + " questions — they just narrow " +
      "the pool differently. Your right/wrong history follows each question, so " +
      "switching between them never loses progress.</p>" +

      "<p><b>Final &middot; Core &mdash; " + N(nCore) + " questions</b><br>" +
      "All " + N(qz[0]) + " questions recorded from the Canvas chapter quizzes, " +
      "plus the " + N(nCore - qz[0]) + " bank questions that turn up across the " +
      "most Quizlet sets. Every question from the practice final on Canvas is " +
      "in here too. Start here.</p>" +

      "<p><b>Final &middot; Core + Next &mdash; " + N(nNext) + "</b><br>" +
      "Core plus " + N(tc[1]) + " more bank questions: the next band down by " +
      "copy count. Widen to this once Core feels solid.</p>" +

      "<p><b>Final &middot; everything &mdash; " + N(nAll) + "</b><br>" +
      "Adds the remaining " + N(tc[2]) + " bank questions — the ones that turned " +
      "up in only one Quizlet set, or that are reworded near-copies of a question " +
      "already in Core or Next.</p>" +

      "<p><b>How the ranking works.</b> Bank questions are ranked by how many " +
      "separate Quizlet sets carry them. A question copied into many sets is far " +
      "likelier to be a genuine item from the publisher's test bank — the bank the " +
      "written final is built from — while a one-off is more likely to be someone's " +
      "own wording or a question from a different course. Canvas questions all go " +
      "in Core regardless, because the in-class quizzes reused them word for word.</p>" +

      "<p><b>Does it hold up?</b> Checked against the 12/4 medical review quiz: " +
      "12 of its 20 questions were in Core, 17 were in Core + Next, and only 2 " +
      "came from the rest. That is one quiz, so treat the tiers as odds, not a " +
      "promise.</p>" +

      "<p><b>Suggested plan.</b> Drill Core first — Practice 20 serves your misses " +
      "first, then questions you have not seen yet. When Core is solid, switch to " +
      "Core + Next. Take the 100-question Mock on <i>Final &middot; everything</i>, " +
      "so the score reflects the real exam's full draw.</p>" +
      "</details></div>";
    html += "<h2>Chapters</h2>";
    DATA.chapters.forEach(function (c) {
      var pr = progress(scopeQs([c.id]));
      html += '<a class="card" href="#/s/' + c.id + '">' +
        '<div class="top"><span class="title">Ch ' + c.num + " · " + esc(c.title) +
        '</span><span class="meta">' + c.total + "</span></div>" + bar(pr) + "</a>";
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

    var lastMock = mocks[scope.id];
    html += '<div class="btnrow">' +
      (scope.isChapter ? "" :
        '<a class="btn" href="#/s/' + scope.id + '/round"><b>Practice 20</b> · feedback as you go</a>') +
      '<a class="btn" href="#/s/' + scope.id + '/mock">Mock quiz · ' + scope.mock +
      ", scored at the end" +
      (lastMock ? " · last " + lastMock.score + "/" + lastMock.total : "") + "</a>" +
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
    } else {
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
    if (kind === "round") {
      var m = shuffle(misses(scope.qs)).slice(0, 5);
      var inRound = {};
      m.forEach(function (q) { inRound[q.id] = true; });
      var unseen = scope.qs.filter(function (q) { return !recs[q.id] && !inRound[q.id]; });
      // Random within each source so chapters interleave, but chapter-quiz
      // questions still come before bank ones (they're the likelier quiz items).
      var uq = shuffle(unseen.filter(function (q) { return q.src === "quiz"; }));
      var ub = shuffle(unseen.filter(function (q) { return q.src === "bank"; }));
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
    app.innerHTML = html;
    Array.prototype.forEach.call(app.querySelectorAll(".opt"), function (b) {
      b.addEventListener("click", function () { answer(+b.dataset.oi); });
    });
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
    record(q.id, right);
    if (right) run.right++;
    run.picks.push(oi);
    // The relearn requeue: a miss comes back ~5 questions later in the same run,
    // capped, until answered right. Requeued showings don't count in the score.
    if (!right && !run.blind) {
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
      });
    }
    var nb = document.getElementById("next");
    nb.addEventListener("click", step);
    nb.focus();
  }

  function step() {
    var run = currentRun;
    run.i++;
    if (run.i < run.list.length) { renderQ(); return; }
    run.done = true;
    clearRun();
    if (run.blind) {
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
