# M8: Results

**Goal:** teachers enter or upload marks for each examination, class and subject; results are validated, locked and ready for report cards. Web and Android.
**Depends on:** M6. **Read:** PLAN section 7.2 (C).

## Build
1. **Tables (`exams` schema):** `grading_schemes` (name, bands with min and max percent, grade, grade point, pass flag; marks-only option), `results` (exam schedule, student, marks obtained, absent flag, exempt flag, grade, remarks), `result_batches` (schedule, entered_by, status `draft|submitted|locked`, submitted_at, locked_by, unlock history).
2. **Grading.** IT Admin and Principal define grading schemes (CBSE-style or marks only) and attach them to classes. Grade is computed by a database function from marks and the scheme; never hard-coded in screens.
3. **Entry grid.** For a chosen exam, class, section and subject the student list is pulled from enrollments (M5) and max marks from the schedule (M6). Fast keyboard entry on web; on Android one student per card or a compact grid. Auto-save drafts. Absent and exempt toggles. Validation: marks cannot exceed max, cannot be negative, decimals only as allowed by a setting.
4. **Excel upload.** Download a template per class-subject, fill, upload; preview with row errors; commit only if valid (or commit valid rows when the user chooses).
5. **Submit and lock.** Teacher submits; the batch locks. Principal can unlock with a reason (audited). Teachers only see and edit their assigned class-subject combinations.
6. **Views:** class result sheet (all subjects), subject analysis (average, highest, lowest, pass percentage, grade distribution), student result history, missing-results tracker (which teachers have not submitted), export to Excel and PDF. The tracker feeds the exam dashboard (M6).
7. **Events:** `results.submitted`, `results.unlocked` for notifications. Principal is notified when all subjects of a class are submitted.
8. **Permissions:** `exams.results.enter`, `exams.results.submit`, `exams.results.unlock`, `exams.results.view_all`, `exams.grading.manage`.

## Tests and acceptance
- Unit tests for grade calculation at every band boundary and for absent and exempt cases.
- A teacher cannot enter marks for a class-subject they are not assigned to (RLS and function tests).
- A locked batch cannot be edited by the teacher, even through the REST API.
- Uploading a spreadsheet with one invalid row shows exactly that row.
- Result sheet totals match a hand-calculated sample.
