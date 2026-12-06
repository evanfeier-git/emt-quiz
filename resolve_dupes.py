#!/usr/bin/env python3
"""Turn dupe-candidates.json + the human review into dupes.json.

find_dupes.py proposes pairs; the KEEP_BOTH list below records the reviewed
verdicts for pairs that look alike but are genuinely different questions.
Everything else merges: clusters form by union-find, and the keeper is the
chapter-quiz copy when one exists, else the earliest in payload order
(bank sections are sorted most-copied-first, so earlier = likelier wording).

Rerun after new content lands: find_dupes.py, review any NEW review/conflict
pairs, extend KEEP_BOTH if needed, then this script, then build.py.
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Reviewed 2026-11-30: similar wording, different questions. Never merge.
KEEP_BOTH = {
    frozenset(p) for p in [
        ("ch17:Q16", "ch32:Q15"),                 # AMI vs sprain EXCEPT-lists
        ("bank:medical-ch16-24:Q11",
         "bank:medical-ch16-24:Q46"),             # V1/V2 vs LL/RL electrodes
        ("bank:trauma-ch25-33:Q68",
         "bank:trauma-ch25-33:Q87"),              # severe burn at 65 vs 35 y/o
        ("bank:trauma-ch25-33:Q386",
         "bank:trauma-ch25-33:Q387"),             # air temp/radiation vs humidity/evaporation
        ("ch23:Q8", "bank:medical-ch16-24:Q392"),  # next priority vs responsibility
        ("bank:medical-ch16-24:Q391",
         "bank:medical-ch16-24:Q392"),            # same split as above
    ]
}


def main():
    cand = json.loads((HERE / "dupe-candidates.json").read_text())
    text = (HERE / "data.js").read_text()
    qs = json.loads(text[text.index("{"):text.rindex("}") + 1])["questions"]
    order = {q["id"]: i for i, q in enumerate(qs)}
    src = {q["id"]: q["src"] for q in qs}

    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    merged = 0
    for tier in ("auto", "conflict", "review"):
        for a, b in cand[tier]:
            if frozenset((a, b)) in KEEP_BOTH:
                continue
            union(a, b)
            merged += 1

    clusters = {}
    for x in parent:
        clusters.setdefault(find(x), []).append(x)

    drop = []
    for members in clusters.values():
        members.sort(key=lambda i: (0 if src[i] == "quiz" else 1, order[i]))
        drop += members[1:]

    # MERGE with the existing list, never replace it: the sweep runs on the
    # already-filtered payload (emt.py applies dupes.json upstream now), so a
    # rerun only ever sees NEW pairs — rebuilding from scratch would resurrect
    # every previously dropped twin.
    path = HERE / "dupes.json"
    if path.exists():
        drop = list(set(drop) | set(json.loads(path.read_text()).get("drop", [])))

    drop.sort(key=lambda i: order.get(i, 10 ** 9))
    (HERE / "dupes.json").write_text(json.dumps(
        {"_comment": "Near-duplicate questions dropped from the payload; the kept "
                     "copy is the chapter-quiz version where one exists. Built by "
                     "find_dupes.py + resolve_dupes.py (reviewed pairs).",
         "drop": drop}, indent=1))
    print(f"{len(clusters)} clusters from {merged} merged pairs "
          f"({len(KEEP_BOTH)} keep-both) -> dropping {len(drop)} questions")


if __name__ == "__main__":
    main()
