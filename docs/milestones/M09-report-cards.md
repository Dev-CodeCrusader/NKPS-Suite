# M9: Performance report cards

**Goal:** generate, review and issue report cards from the results, as correct PDFs in English, Odia or Hindi, in bulk or one by one, with printing and download. Also adds the shared PDF render service that Letters (M10) reuses.
**Depends on:** M1, M2, M8. **Read:** PLAN section 7.2 (D).

## Build
1. **PDF render service (shared, in the agent).** Add agent job type `render_pdf`: input is an HTML document (with CSS) and options (page size, margins, background graphics); the agent renders it with the Microsoft Edge that Windows already has (use `puppeteer-core` pointed at the Edge executable, headless, so nothing extra is downloaded) and uploads the PDF to R2, returning the file id. This gives correct Odia and Hindi text shaping. Fonts (Noto Sans, Noto Sans Odia, Noto Sans Devanagari) are bundled with the agent and embedded via `@font-face`. Add a "Print from browser" fallback for when the agent is offline.
2. **Tables:** `report_card_templates` (branch, class group, HTML/CSS template, language), `report_cards` (student, exam or term set, version, status `draft|principal_review|approved|issued`, file, issued_at, issued_by), `report_card_remarks`.
3. **Templates.** A template editor for IT Admin (HTML with merge fields such as student name, class, roll no, subject marks table, grade, percentage, rank if enabled, attendance summary if available, remarks, signatures, school header per branch). Ship one clean default template. Preview with a real student.
4. **Generation.** Pick exam or term, class, section; the system gathers results (M8), computes totals and percentages (rules from the grading scheme), and creates drafts. Bulk generation runs as a background job and shows progress. Students with missing results are listed instead of silently skipped.
5. **Review workflow.** Class teacher adds remarks; Principal reviews and approves; then issue. Issuing locks the version; a re-issue creates a new version with a reason. History is kept.
6. **Output.** Download single or merged PDF per section, print through the Print Service (M2) with colour or monochrome options, or share through the Email module later. Store PDFs once per issue (about 150 KB each).
7. **Permissions:** `exams.report.generate`, `exams.report.review`, `exams.report.approve`, `exams.report.issue`, `exams.report.template.manage`.
8. **Android parity:** list, preview (PDF viewer), approve, issue, share or print. Template editing stays on web.

## Tests and acceptance
- A 40-student section generates in a few minutes without freezing the agent; progress is visible; one failing student does not stop the batch.
- Odia and Hindi names, subject names and remarks render and print correctly (compare with a reference image).
- Totals and grades on the PDF match the M8 result sheet exactly.
- Approved or issued report cards cannot be edited; re-issue creates version 2.
- Rendering works with only Edge and the bundled fonts installed.
