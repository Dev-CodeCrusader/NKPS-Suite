# M6: Examinations

**Goal:** create examinations and their class-wise schedules, plus the examination dashboard. Question Paper (M7), Results (M8) and Report cards (M9) all build on this data. Web and Android.
**Depends on:** M5. **Read:** PLAN section 7.2 (A and the dashboard).

## Build
1. **Tables (`exams` schema):** `exams` (name, academic year, branch, type such as unit test, periodic test, term, final; start and end dates; status `draft|published|closed`), `exam_schedules` (exam, class, section optional, subject, date, start time, duration, max marks, passing marks, **paper language** `en|or|hi`, instructions).
2. **Create and edit exams.** Teachers with permission create exams for their branch. Copy an earlier exam as a template. Bulk-create the schedule grid: pick classes, then subjects come from `class_subjects`, then enter dates, times and marks in a table. Validation: no two papers for the same class and section at the same time; dates inside the exam window; warning for missing subjects.
3. **Publish and lock.** Publishing an exam emits the event `exam.published` (with the exam id). M6 does not create question papers; M7 listens for this event and creates one paper per schedule row, so M6 never depends on M7 code. Closing an exam locks the schedule (IT Admin or Principal can reopen with a reason).
4. **Exam dashboard.** Cards and tables: upcoming exams, exams by status, papers by status per class (shows data once M7 exists, empty state until then), pending approvals, results progress (once M8 exists). Filters by branch, academic year and exam.
5. **Views:** schedule by class (printable date sheet as PDF through the print service; a nicer date-sheet template can use the M9 render service later), schedule by teacher, calendar view.
6. **Notifications:** event `exam.published` notifies affected teachers (in-app and push).
7. **Permissions:** `exams.exam.create`, `exams.exam.edit`, `exams.exam.publish`, `exams.exam.close`, `exams.schedule.manage`, `exams.dashboard.view`.
8. **Android parity** for all screens (schedule entry grid must be usable on a phone: one subject per card).

## Tests and acceptance
- A teacher of branch A cannot create or see exams of branch B.
- Clash detection works; schedule rows can be edited until the exam is closed.
- Publishing is idempotent (pressing twice emits the event once and changes nothing the second time).
- Dashboard numbers match database counts for a seeded sample of 3 exams.
- Odia and Hindi subject names and language labels display correctly.
