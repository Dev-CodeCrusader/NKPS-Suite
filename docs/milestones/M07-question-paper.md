# M7: Question Paper workflow

**Goal:** the full handwritten-to-printed question paper workflow, with strict role-based transitions, versions, notifications and one-click printing through the Print Service. Web and Android.
**Depends on:** M2, M6. **Read:** PLAN section 7.2 (B).

## Workflow (the state machine)
| Status | Who acts | Action | Next status |
|---|---|---|---|
| `upload_pending` | Teacher (assigned to that class and subject) | Uploads handwritten PDF | `handwritten_uploaded` |
| `handwritten_uploaded` | Automatic | Becomes visible to the assigned processor | `under_process` (when the processor starts) |
| `under_process` | Processor (permission `exams.paper.process`, assigned per branch) | Downloads handwritten PDF, prepares the final paper, uploads it (PDF or Word) | `pending_approval` |
| `pending_approval` | Teacher | Reviews the final paper | Approve -> `ready_to_print`; Send for correction (comment required) -> `under_process` |
| `ready_to_print` | Teacher | Creates a print job (printer, copies, colour or monochrome) | `sent_for_printing` |
| `sent_for_printing` | Automatic | Print job completes | `print_completed` |
| `print_completed` | | End state | |

Display names: Question Upload Pending, Handwritten Question Paper Uploaded, Under Process, Question Pending For Approval, Question Ready to Print, Question is Sent for Printing, Question Paper Print Completed.

## Build
1. **Tables:** `question_papers` (schedule, branch, status, language, current_version, assigned teacher, processor, timestamps), `question_paper_versions` (paper, kind `handwritten|final`, file, uploaded_by, note), `question_paper_history` (paper, from, to, actor, comment, time).
2. **State machine in the database.** Function `exams.transition_paper(paper_id, to_status, comment)` is the ONLY way to change status. It checks the current status, the allowed transition, the actor's role and ownership (a teacher can act only on papers of their own class and subject; the processor only for their branch; Principal and IT Admin can view all and may override with a reason). Mirror the transition table as pure code in `packages/shared` and use the same table to generate tests.
3. **Event hook.** Subscribe to `exam.published` (M6): create one paper per schedule row (idempotent, unique per schedule). Subscribe to `print.job.completed` and `print.job.failed` (M2): move `sent_for_printing` to `print_completed`; on failure keep the status and notify the teacher with a retry button.
4. **Uploads.** Handwritten PDFs are compressed on upload (grayscale, about 150 dpi) and may come from the phone camera (Android: scan one or more pages, build a PDF). Final papers: PDF or DOCX. Every upload creates a new version; old versions stay visible. Size limit from settings. Files use the `nkps-private` bucket.
5. **Screens.** Teacher: "My papers" (grouped by exam, with status chips and next-action buttons), upload, review and approve (inline PDF viewer; for DOCX show a download or a converted preview), send for correction with comment, send for printing. Processor: queue of papers waiting, download handwritten, upload final, mark complete. Principal and IT Admin: all papers per exam, class and status with filters, overdue highlighting, history timeline per paper. Dashboard cards feed the M6 exam dashboard.
6. **Notifications** (in-app and push, WhatsApp later through M11 rules): next actor is told at each step ("Handwritten paper uploaded for Class V English"); the teacher is told when the final paper is ready for approval or sent back; Principal is told about overdue papers. Overdue reminders from pg_cron using a deadline setting (days before the exam).
7. **Languages.** Papers can be English, Odia or Hindi. Store the language from the schedule. Any PDF the system itself generates (cover sheet, status report) must use Noto Sans Odia and Noto Sans Devanagari.
8. **Permissions:** `exams.paper.upload`, `exams.paper.process`, `exams.paper.approve`, `exams.paper.print`, `exams.paper.view_all`, `exams.paper.override`.
9. **Android parity**, including camera scanning and the review and approve flow.

## Tests and acceptance
- Generated tests cover EVERY allowed transition and EVERY forbidden transition (wrong status, wrong role, wrong teacher, missing comment on correction).
- Full happy path from upload to print completed on real files, including an Odia and a Hindi paper that prints correctly.
- Send for correction returns the paper to the processor, keeps both versions, and shows the comment.
- Print failure leaves the paper at `sent_for_printing` with a retry; success moves it to `print_completed` without any manual step.
- RLS: a teacher cannot see or act on another teacher's papers; processor sees only their branch.
