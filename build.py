#!/usr/bin/env python3
"""Build data.js for the public EMT quiz site.

Reuses the web app's parser (/root/assistant/web/emt.py) so the two surfaces can
never disagree about what a question says. Reads the brain, writes ONLY into this
repo. Run after new quiz content lands:   python3 build.py   then commit + push.

The public payload is deliberately smaller than the app's:
  - no `missed` flag (personal attempt history)
  - no `note` field (re-key provenance, submitted-answer records)
  - no file headers (they carry course/source provenance)
  - source renamed canvas->quiz, bank->bank ("quiz" renders as "seen on a chapter quiz")
  - answer stored as an index into the options list
A leak check greps the emitted payload for strings that must not publish and the
build FAILS if any appear.
"""
import hashlib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, "/root/assistant/web")
import emt  # noqa: E402

HERE = Path(__file__).resolve().parent
OUT = HERE / "data.js"

# Strings that must never reach the public payload: platform tells and
# provenance/personal markers. The list itself lives in a local, gitignored file
# (publishing a ban list would defeat it); a missing file fails the build loudly.
LEAK = [w.strip() for w in (HERE / "leakwords.txt").read_text().splitlines()
        if w.strip()]

# OCR dropped the first letter(s) of a few bank stems (no twin to merge with).
# Repairs are per-id and explicit; anything else starting lowercase just gets
# its first letter capitalized.
STEM_PREFIX = {
    "bank:medical-ch16-24:Q6": "Y",     # "ou are dispatched..."
    "bank:medical-ch16-24:Q137": "A",   # "n absence seizure..."
    "bank:medical-ch16-24:Q156": "A",   # "s many as 40%..."
    "bank:prep-ch01-15:Q53": "Y",       # "our BEST protection..."
    "bank:prep-ch01-15:Q251": "I",      # "n infants and children..."
}

# The medical-review preset retired 2026-12-05 (quiz is past). The three final
# scopes are NESTED, not alternatives: each adds to the one above it, and the
# home page indents them to show that. `tier` caps which questions are in scope
# (q.t <= tier); no tier means everything. **Ids are frozen** — stored mock
# scores hang off them — so relabelling is safe but renaming is not.
ALL_CH = [f"ch{n:02d}" for n in range(1, 42)]
PRESETS = [
    {"id": "final-core", "label": "Final · Core", "short": "Core",
     "tier": 0,
     "date": "2026-12-10", "chapters": ALL_CH, "mock": 100, "group": "final"},
    {"id": "final-core-next", "label": "Final · Core + likely",
     "short": "Core + likely", "tier": 1, "date": "2026-12-10", "chapters": ALL_CH, "mock": 100,
     "group": "final"},
    {"id": "final", "label": "Final · everything", "short": "Everything",
     "date": "2026-12-10",
     "chapters": ALL_CH, "mock": 100, "group": "final"},
]
# A short mixed review set across all chapters. An explicit id list, not a
# chapter/tier scope, and ungrouped so it renders as its own flat card. The
# build fails if any id is gone.
REVIEW_SET = [
    "ch01:Q8", "ch01:Q16", "ch01:Q18", "ch05:Q2", "ch05:Q7", "ch05:Q11",
    "ch05:Q15", "ch05:Q17", "ch07:Q18", "ch09:Q6", "ch10:Q1", "ch10:Q7", "ch11:Q11",
    "ch13:Q16", "ch16:Q7", "ch18:Q17", "ch19:Q2", "ch20:Q19", "ch21:Q3",
    "ch22:Q16", "ch24:Q9", "ch27:Q15", "ch30:Q4", "ch30:Q12", "ch30:Q16",
    "ch31:Q8", "ch31:Q14", "ch32:Q20", "ch33:Q9", "ch33:Q15", "ch34:Q10", "ch37:Q13",
    "ch40:Q14", "ch41:Q2",
    "bank:trauma-ch25-33:Q14", "bank:trauma-ch25-33:Q63",
    "bank:trauma-ch25-33:Q91", "bank:trauma-ch25-33:Q161",
    "bank:trauma-ch25-33:Q206", "bank:trauma-ch25-33:Q331",
    "bank:special-ch34-37:Q105", "bank:special-ch34-37:Q250",
    "bank:medical-ch16-24:Q25", "bank:medical-ch16-24:Q160",
    "bank:medical-ch16-24:Q210", "bank:medical-ch16-24:Q263",
    "bank:medical-ch16-24:Q366", "bank:ops-ch38-41:Q52", "bank:ops-ch38-41:Q78",
    "bank:ops-ch38-41:Q102", "bank:ops-ch38-41:Q139", "bank:ops-ch38-41:Q142",
    "bank:prep-ch01-15:Q155", "bank:prep-ch01-15:Q160",
    "bank:prep-ch01-15:Q197", "bank:prep-ch01-15:Q520",
    "bank:final-extra-ch01-33:Q70", "bank:final-extra-ch01-33:Q77",
    "bank:final-extra-ch01-33:Q212",
]
PRESETS.append(
    # The id keeps its original number: visitors' progress hangs off it.
    {"id": "review-54", "label": "Final review", "short": "Final review",
     "note": "A short mixed set across all chapters",
     "date": "2026-12-10", "chapters": ALL_CH, "mock": len(REVIEW_SET),
     "ids": REVIEW_SET})
# One card per exam on the home page; its presets nest inside it.
GROUPS = [{"id": "final", "label": "Written final", "date": "2026-12-10"}]


def main():
    # Near-duplicates (reviewed; see resolve_dupes.py). Fail loudly if missing:
    # a build without the drop list silently reintroduces ~170 twins.
    drop = set(json.loads((HERE / "dupes.json").read_text())["drop"])

    cards = emt.mc_cards()
    out, counts, dropped = [], {"quiz": 0, "bank": 0}, 0
    for ns, q in cards:
        qid = f"{ns}:{q['qid']}"
        if qid in drop:
            dropped += 1
            continue
        a = q["options"].index(q["answer"])
        src = "quiz" if q["source"] == "canvas" else "bank"
        counts[src] += 1
        # 📌 is a private study marker in the source records, not content.
        stem = STEM_PREFIX.get(qid, "") + q["stem"].lstrip("📌").strip()
        if stem[:1].islower() and not stem.startswith("pH"):
            stem = stem[0].upper() + stem[1:]
        out.append({
            "id": qid,
            "ch": q["chapter"],
            "stem": stem,
            "opts": q["options"],
            "a": a,
            "src": src,
        })

    # Priority tier per question (final-priority.json via the app's own
    # resolver; private ids differ from public ones only by the direction
    # segment): t 0 = core, 1 = next, 2 = the rest. Fail loudly if the tiers
    # are gone — hollow tier presets would read as "nothing left to study".
    tiers = emt.priority_tiers()
    if not tiers.get("core"):
        sys.exit("final-priority.json missing/empty; tier presets would be hollow")
    pub = {k: {cid.replace(":mc:", ":", 1) for cid in v} for k, v in tiers.items()}
    tcounts = {0: 0, 1: 0, 2: 0}
    for q in out:
        q["t"] = 0 if q["id"] in pub["core"] else \
                 1 if q["id"] in pub.get("next", set()) else 2
        tcounts[q["t"]] += 1

    # Per-chapter exam weight, from the practice final's own shape (see
    # emt.exam_weights). `w` drives the weighted draw in a practice round; `band`
    # is what the chapter row labels. Content-derived, not personal — every
    # visitor sits the same exam, so this one is worth publishing.
    exam = emt.exam_weights()["by_ch"]
    chapters = [{"id": c["id"], "num": c["num"], "title": c["title"],
                 "total": c["total"],
                 "w": exam.get(c["id"], {}).get("factor", 1.0),
                 "band": exam.get(c["id"], {}).get("band", "normal")}
                for c in emt.mc_chapters()]

    have = {q["id"] for q in out}
    gone = [i for p in PRESETS for i in p.get("ids", []) if i not in have]
    if gone:
        sys.exit(f"preset id list names questions that are not in the payload: {gone}")

    payload = {"chapters": chapters, "questions": out, "presets": PRESETS,
               "groups": GROUPS}
    text = "window.EMTQ = " + json.dumps(payload, ensure_ascii=False,
                                         separators=(",", ":")) + ";\n"

    low = text.lower()
    leaks = []
    for w in LEAK:
        m = re.search(r"(?<![a-z])" + re.escape(w) + r"(?![a-z])", low)
        if m:
            leaks.append(w)
            i = m.start()
            print(f"LEAK {w!r}: ...{text[max(0, i - 80):i + 80]}...")
    if leaks:
        sys.exit(f"refusing to write data.js: leaked strings {leaks}")

    # No question may keep a markdown provenance token in its stem or options.
    if re.search(r"\*\(", text):
        sys.exit("refusing to write data.js: inline *(...)* note survived")

    OUT.write_text(text)

    # Cache-bust the asset URLs: Pages serves max-age=600 and a browser that
    # mixes a fresh app.js with a stale data.js (or vice versa) renders wrong —
    # tier presets would read as empty. Versioned URLs make index.html the only
    # thing that can ever be briefly stale.
    stamp = hashlib.md5(text.encode() + (HERE / "app.js").read_bytes()
                        + (HERE / "style.css").read_bytes()).hexdigest()[:10]
    idx = (HERE / "index.html").read_text()
    idx = re.sub(r'(?:href|src)="(data\.js|app\.js|style\.css)[^"]*"',
                 lambda m: m.group(0).split('="')[0] + f'="{m.group(1)}?v={stamp}"', idx)
    (HERE / "index.html").write_text(idx)
    kb = OUT.stat().st_size // 1024
    print(f"data.js: {len(out)} questions ({counts['quiz']} quiz + "
          f"{counts['bank']} bank), {dropped} near-dupes dropped, "
          f"tiers {tcounts[0]}/{tcounts[0]+tcounts[1]}/{len(out)}, "
          f"{len(chapters)} chapters, {kb} KB")


if __name__ == "__main__":
    main()
