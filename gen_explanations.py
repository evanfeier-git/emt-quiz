#!/usr/bin/env python3
"""Pre-generate one answer explanation per question -> exp/chNN.json.

One-time pass (resumable: already-explained ids are skipped), so the public site's
"Why?" button costs zero AI usage per visitor. Runs headless claude (sonnet) via the
subscription token. After it finishes: node test.js, spot-read a few, commit + push.

    python3 gen_explanations.py            # all chapters, medical-first order
    python3 gen_explanations.py ch16 ch17  # just these
"""
import json
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXP = HERE / "exp"
CHUNK = 25           # bigger batches amortize the ~12s CLI startup per call
WORKERS = 2          # 2 GB box, swap near full; a 3rd ~350MB worker risks the
                     # OOM killer taking out web-app or a bot. Don't raise it.

# Provenance words that must not reach the public payload live in a local,
# gitignored file so the ban list itself is not published. Re-derivable; if the
# file is lost, the build fails loudly and the list gets rewritten.
_WORDS = [w.strip() for w in (HERE / "leakwords.txt").read_text().splitlines()
          if w.strip()]
BANNED = re.compile(r"(?<![a-z])(" + "|".join(re.escape(w) for w in _WORDS)
                    + r")(?![a-z])", re.I)

PROMPT = """You are an EMT instructor writing answer explanations for EMT-B exam \
practice questions, per the AAOS Emergency Care and Transportation of the Sick and \
Injured 12th edition curriculum.

For each item below, write a 2-4 sentence explanation (under 70 words) of WHY the \
keyed answer is correct, naming the underlying concept. If one distractor is \
especially tempting, briefly say why it is wrong. Plain text only: no markdown, no \
restating the question, and do not open with "The correct answer is" (the student \
has just seen the key highlighted).

Return ONLY a JSON object mapping each item's id to its explanation string. No \
other text.

ITEMS:
"""


def load_questions():
    text = (HERE / "data.js").read_text()
    payload = json.loads(text[text.index("{"):text.rindex("}") + 1])
    by_ch = {}
    for q in payload["questions"]:
        by_ch.setdefault(q["ch"], []).append(q)
    return by_ch


def ask(items):
    blob = PROMPT + json.dumps(
        [{"id": q["id"], "question": q["stem"], "options": q["opts"],
          "keyed_answer": q["opts"][q["a"]]} for q in items],
        ensure_ascii=False, indent=1)
    for attempt in (1, 2):
        try:
            r = subprocess.run(
                ["bash", "-c", "source /root/.bashrc_env && exec claude -p --model sonnet"],
                input=blob, capture_output=True, text=True, timeout=420, cwd="/tmp")
            out = r.stdout
            start = out.index("{")
            try:
                got, _ = json.JSONDecoder().raw_decode(out[start:])
            except json.JSONDecodeError:
                got = json.loads(out[start:out.rindex("}") + 1])
        except Exception as e:
            print(f"    attempt {attempt} failed: {e}", flush=True)
            continue
        good = {}
        want = {q["id"] for q in items}
        for k, v in got.items():
            if k in want and isinstance(v, str) and 40 <= len(v) <= 900 \
                    and not BANNED.search(v):
                good[k] = v.strip()
        if good:
            return good
    return {}


def run_chapter(ch, qs):
    EXP.mkdir(exist_ok=True)
    path = EXP / f"{ch}.json"
    done = json.loads(path.read_text()) if path.exists() else {}
    todo = [q for q in qs if q["id"] not in done]
    if not todo:
        print(f"{ch}: complete ({len(done)})", flush=True)
        return 0
    t0 = time.time()
    for i in range(0, len(todo), CHUNK):
        got = ask(todo[i:i + CHUNK])
        done.update(got)
        path.write_text(json.dumps(done, ensure_ascii=False, indent=0))
    # Count ids actually uncovered — len(done) includes orphans for questions
    # since dropped as duplicates, which once made this negative.
    missing = sum(1 for q in qs if q["id"] not in done)
    print(f"{ch}: {len(done)}/{len(qs)} explained"
          + (f" ({missing} MISSING)" if missing else "")
          + f" in {time.time() - t0:.0f}s", flush=True)
    return missing


def main():
    by_ch = load_questions()
    if len(sys.argv) > 1:
        order = sys.argv[1:]
    else:
        # medical review (12/4) first, then the rest of the final's scope
        order = [f"ch{n:02d}" for n in list(range(16, 25)) + list(range(25, 42))
                 + list(range(1, 16))]
    order = [c for c in order if c in by_ch]
    total_missing = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for missing in pool.map(lambda c: run_chapter(c, by_ch[c]), order):
            total_missing += missing
    n = sum(len(v) for v in by_ch.values())
    print(f"DONE: {n - total_missing}/{n} explained, {total_missing} missing", flush=True)
    sys.exit(1 if total_missing else 0)


if __name__ == "__main__":
    main()
