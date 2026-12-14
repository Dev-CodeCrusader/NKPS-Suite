# M5: Students

**Goal:** academic master data and complete student profiles with photos, documents, a data-completion bar and strict protection of sensitive information, on web AND Android.
**Depends on:** M0, M4. **Read:** PLAN sections 3.4, 5 (academics), 7.1.

## Build
1. **Tables (`academics` schema):** `academic_years`, `classes`, `sections`, `subjects`, `class_subjects`, `teacher_assignments` (teacher, class, section, subject), `students`, `student_enrollments` (year, class, section, roll no), `guardians`, `student_documents` (type, file, verified flag), `student_sensitive` (separate table, strictest RLS), `completion_rules` (configurable checklist of required fields and document types), `student_completion` (percentage and list of missing items), `student_timeline`.
2. **Master data screens (IT Admin and Principal):** academic year, classes and sections, subjects, class-subject mapping, teacher assignments. Nothing is hard-coded; the school creates its own lists.
3. **Student profile** with tabs: Basic, Guardian, Academic, Documents, Sensitive, Timeline. Profile photo with camera capture (Android) or upload. Create, edit, soft-delete, search, filter by class and section, pagination.
4. **Completion progress bar.** SQL function recalculates completion on every change, from `completion_rules`. Show percentage and the list of missing items on the profile and as a column in lists. Filter "incomplete profiles".
5. **Sensitive information.** The school decides the field list (store it as configuration; examples: identity numbers, health notes, family income details). Stored only in `student_sensitive`. Visible only to IT Admin and users with `students.sensitive.view` (per-user grant with optional expiry). Access goes through an RPC that writes an audit entry for every view. Hidden in lists, exports, search results and printouts unless permitted. Identity documents use the `nkps-sensitive` bucket.
6. **Files and storage.** All photos and documents go through the M0 file service with client-side compression (photo to 512 px WebP plus 96 px thumbnail; scans to JPEG; 5 MB limit; PDFs allowed). Lists show only thumbnails. Dedupe by checksum. Each student's file count and size appear in the storage usage view.
7. **Bulk import.** Excel template download; upload; validation report (row-by-row errors) before committing; dry-run mode. Import creates students and enrollments. Export lists to Excel with sensitive fields excluded by default.
8. **Promotion tool.** At year end, promote a class or section to the next year in bulk with a preview, and handle detained or left students.
9. **Permissions:** `students.view`, `students.create`, `students.edit`, `students.delete`, `students.documents.manage`, `students.sensitive.view`, `students.import`, `students.master.manage`. Teachers see only students of their assigned classes unless granted more.
10. **Android parity:** all screens above, including camera capture for photo and document scanning (convert photos to compressed JPEG or a simple multi-page PDF), with offline viewing of the class list.

## Tests and acceptance
- RLS tests: teacher sees only assigned classes; nobody without the grant can read `student_sensitive`, including through joins, views and the REST API; every sensitive view creates an audit row.
- Importing a 400-row sample with 5 deliberately bad rows reports exactly those rows and imports nothing in dry-run.
- Completion percentage changes immediately when a document is added or removed.
- Uploading a 6 MB scan is refused with a clear message; a 3 MB phone photo is stored under 500 KB.
- Odia and Hindi student and guardian names display and export correctly.

## Not in this milestone
Fee, transport, parent or student logins.
