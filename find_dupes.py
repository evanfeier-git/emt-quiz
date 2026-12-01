#!/usr/bin/env python3
"""Find near-duplicate questions in data.js.

Exact-stem dedupe already ran at build time; this catches the rest: OCR drift,
reworded variants of the same bank item, and the same question recorded on two
chapters' quizzes. Prints three tiers:

  AUTO     clearly the same item (very similar stem + same key, or same stem)
  REVIEW   similar enough to need a human/model judgment
  CONFLICT near-identical stems with DIFFERENT keys (one of them may be wrong)

Run after a data.js rebuild; fold decisions into dupes.json ({"drop": [ids]}),
which build.py applies. Keeper priority: chapter-quiz source over bank, then
payload order (most-copied-first within bank sections).
"""
import json
import re
from difflib import SequenceMatcher
from itertools import combinations
from pathlib import Path

HERE = Path(__file__).resolve().parent

STOP = set("""the a an of to and or is are was were in on for with that this which
following most likely should you your be as by it if when what would will not his
her he she have has had who do does did at from their they them than these those
there all any may can could except regarding statement statements correct about
best first called term describes due its into upon out up down over under between
both each""".split())


def norm(s):
    return re.sub(r"[^a-z0-9 ]", "", s.lower().replace("-", " "))


def toks(s):
    return set(norm(s).split()) - STOP


def main():
    text = (HERE / "data.js").read_text()
    qs = json.loads(text[text.index("{"):text.rindex("}") + 1])["questions"]
    for i, q in enumerate(qs):
        q["_i"] = i
        q["_t"] = toks(q["stem"])
        q["_n"] = norm(q["stem"])
        q["_ans"] = norm(q["opts"][q["a"]])
        q["_opts"] = {norm(o) for o in q["opts"]}

    # blocking: candidate pairs share enough informative tokens
    index = {}
    for q in qs:
        for t in q["_t"]:
            index.setdefault(t, []).append(q["_i"])
    cand = set()
    for t, ids in index.items():
        if len(ids) > 400:          # boilerplate-grade token, useless for blocking
            continue
        for a, b in combinations(ids, 2):
            qa, qb = qs[a], qs[b]
            small = min(len(qa["_t"]), len(qb["_t"])) or 1
            if len(qa["_t"] & qb["_t"]) >= max(4, 0.55 * small):
                cand.add((a, b))

    auto, review, conflict = [], [], []
    for a, b in sorted(cand):
        qa, qb = qs[a], qs[b]
        r = SequenceMatcher(None, qa["_n"], qb["_n"]).ratio()
        if r < 0.60:
            continue
        same_ans = qa["_ans"] == qb["_ans"]
        shared_opts = len(qa["_opts"] & qb["_opts"])
        if r >= 0.95 and not same_ans:
            conflict.append((r, qa, qb))
        elif (r >= 0.90 and same_ans) or (r >= 0.75 and same_ans and shared_opts == 4):
            auto.append((r, qa, qb))
        elif same_ans or shared_opts >= 3:
            review.append((r, qa, qb, shared_opts))

    def line(q):
        return f'{q["id"]} [{q["ch"]},{q["src"]}] {q["stem"][:95]}'

    print(f"== AUTO ({len(auto)}) — same item, drop the lower-priority copy ==")
    for r, qa, qb in auto:
        print(f"{r:.2f}  {line(qa)}\n      {line(qb)}")
    print(f"\n== CONFLICT ({len(conflict)}) — same stem, different key ==")
    for r, qa, qb in conflict:
        print(f"{r:.2f}  {line(qa)}  KEY: {qa['opts'][qa['a']][:60]}")
        print(f"      {line(qb)}  KEY: {qb['opts'][qb['a']][:60]}")
    print(f"\n== REVIEW ({len(review)}) ==")
    for r, qa, qb, so in sorted(review, key=lambda x: -x[0]):
        print(f"{r:.2f} opts={so} sameans={qa['_ans'] == qb['_ans']}")
        print(f"   A {line(qa)}\n     KEY: {qa['opts'][qa['a']][:70]}")
        print(f"   B {line(qb)}\n     KEY: {qb['opts'][qb['a']][:70]}")

    # machine-readable dump for building dupes.json
    out = {"auto": [[qa["id"], qb["id"]] for _, qa, qb in auto],
           "review": [[qa["id"], qb["id"]] for _, qa, qb, _ in review],
           "conflict": [[qa["id"], qb["id"]] for _, qa, qb in conflict]}
    (HERE / "dupe-candidates.json").write_text(json.dumps(out, indent=1))
    print(f"\nwrote dupe-candidates.json")


if __name__ == "__main__":
    main()
