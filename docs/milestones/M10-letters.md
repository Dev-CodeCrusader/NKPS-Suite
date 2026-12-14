# M10: Letters

**Goal:** draft, finalise, number, print and send official letters with the school's letterhead, in English, Odia or Hindi. Web and Android.
**Depends on:** M1, M2 (and M9's `render_pdf` service). **Read:** PLAN section 11.

## Build
1. **Tables (`letters` schema):** `letterheads` (branch, name, header image, footer image, margins, watermark, signature and stamp images, page size), `letter_templates` (category, title, body HTML with merge fields), `letters` (branch, reference number, status `draft|finalised|printed|sent`, subject, body, merge data, version, parent letter, finalised_by, finalised_at), `letter_numbering` (branch, year, last number, format).
2. **Letterhead import.** The school will upload a letterhead sample as DOCX and PDF while this module is built. Convert it (LibreOffice and a PDF rasteriser if available in the build environment, otherwise ask the user to supply header and footer images) into header and footer assets, store the margins, and let IT Admin adjust them in a Letterhead settings screen with a live preview. One letterhead per branch. Do not guess the design; ask the user if the sample is not available.
3. **Editor.** Rich-text editor (TipTap) with English, Odia and Hindi fonts, headings, lists, tables, alignment, and a merge-field picker (staff name, student name, class, section, date, branch, reference number, and any custom fields). Autosave drafts. Create from template or from scratch. Starter templates: leave, notice, circular, permission, appointment, experience, transfer certificate request.
4. **Reference numbers.** Generated atomically at finalisation per branch per year using a database function (for example `NKPS-BBSR/2026/0042`; the format is a setting). Never reused; gaps are logged.
5. **Workflow.** Draft -> Finalised (locked, numbered) -> Printed or Sent. Editing a finalised letter is not allowed; "Create revision" makes a new draft linked to the original.
6. **PDF output** through the `render_pdf` service: **With letterhead** draws header and footer on every page; **Plain** (for pre-printed letterhead paper) leaves the header and footer areas blank at the same margins so text lands correctly. Preview before print.
7. **Print options:** printer, copies, colour or monochrome, single or double sided, with or without letterhead, paper size. Uses `createPrintJob` (M2).
8. **Register:** searchable list of all letters (number, date, subject, recipient, status, issued by) with filters and Excel export.
9. **Sharing:** download PDF; email and WhatsApp hooks are added by M12 and M11 (expose a `shareLetter(letterId, channel)` stub now).
10. **Permissions:** `letters.letter.create`, `letters.letter.finalise`, `letters.letter.print`, `letters.template.manage`, `letters.letterhead.manage`, `letters.register.view`.
11. **Android parity:** view, simple editing, finalise, print, share. Letterhead and template management stay on web.

## Tests and acceptance
- Two people finalising letters at the same moment never receive the same number.
- The same letter printed "with letterhead" and "plain" has identical text positions.
- Odia and Hindi letters print correctly.
- A finalised letter cannot be changed through the UI or the API; a revision links back to the original.
- Letterhead differs per branch and the right one is used for the active branch.
