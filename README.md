# EMT-B Quiz Bank

Static practice-quiz site for an EMT-B course: multiple-choice questions by chapter,
sets of 20, blind mock exams, and a review pile of misses. Progress is stored in the
browser's localStorage only — no server, no accounts, no analytics.

- `build.py` regenerates `data.js` from the source question files (not in this repo).
- Everything else is hand-written vanilla HTML/CSS/JS, deployed on GitHub Pages.
- `node test.js` runs the smoke tests (DOM shim, no browser needed).
