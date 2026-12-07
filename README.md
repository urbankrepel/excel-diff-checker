# Excel Diff

Compare two Excel/CSV files in the browser and see which rows were **added**, **removed** or **changed**.

- 100% client-side: files are never uploaded.
- Parsing and diffing run in a Web Worker; the result table is virtualised, so large sheets stay smooth.
- Rows are matched by an auto-detected key column (editable); columns that share no values between the files (e.g. regenerated IDs, export dates) are ignored by default.
- No build step: static files (`index.html`, `app.js`, `worker.js`, `style.css`, `vendor/xlsx.full.min.js` – SheetJS 0.18.5, Apache-2.0).

Run locally: `python3 -m http.server` and open http://localhost:8000.
