# M2: Print Service

**Goal:** print any file from the portal on the branch printers (USB or network), both as a standalone "Upload and Print" feature and as a service other modules call.
**Depends on:** M0, M1. **Read:** PLAN section 8.

## Build
1. **Tables (`print` schema):** `printers` (branch, agent, Windows printer name, label, connection `usb|network`, capabilities: colour, duplex, paper sizes, active), `print_jobs` (file, printer, options json, status, requested_by, source_module, source_id, error, timestamps, page_count). Status: `queued -> claimed -> printing -> completed`, or `failed` / `cancelled`.
2. **Printer discovery in the agent.** Register handler `printers.sync`: list installed printers via PowerShell (`Get-Printer`) and send names and status to the portal. Capabilities such as colour and duplex are NOT reliably detectable, so IT Admin sets them in the portal per printer.
3. **Print handler in the agent (job type `print`).**
   - Download the file through a signed link, into a temporary folder.
   - PDF: print with SumatraPDF command line (`-print-to "<printer>" -silent -print-settings "<settings>"`). Settings built from options: `monochrome` or `color`, `simplex` or `duplexlong`, `paper=A4` (and other sizes), copies as `Nx`, page ranges, and fit mode.
   - DOCX, PPTX, XLSX, images, text: convert to PDF with LibreOffice headless (`soffice --headless --convert-to pdf`), then print as above.
   - Always delete temporary files; report success, or failure with a plain-language reason (printer offline, file unreadable, conversion failed).
   - Bundle or document how to install SumatraPDF and LibreOffice; the agent checks they exist and reports missing tools to the portal.
4. **Service function** `createPrintJob(fileId, options, sourceModule, sourceId)` as an RPC plus a TypeScript helper in `packages/shared`. It validates permissions, the printer's capabilities (for example refuses colour on a monochrome printer), and per-user limits. On completion or failure it emits `print.job.completed` or `print.job.failed` events that other modules can react to.
5. **Web screens:** Printers (admin), Print queue (live status, history, who printed what, retry, cancel), **Upload and Print** page (choose file, printer, copies, colour or monochrome, single or double sided, paper size, orientation, page range, preview for PDFs).
6. **Permissions and limits:** `print.job.create`, `print.manage`, `print.colour.use`; optional daily page limit per user; optional Principal approval for jobs above a page threshold (settings).
7. **Android:** the print screens (Upload and Print, queue) are built in M4 as a catch-up item, once the Android shell exists. For now the print-job service must be usable through the API only. Record this under Decisions.

## Tests and acceptance
- Unit tests for option-to-Sumatra-settings mapping and capability validation.
- Manual checklist (document in PROGRESS): USB printer, network printer, monochrome vs colour, duplex, 3 copies, a DOCX and a PPTX, an Odia and a Hindi PDF (fonts must print correctly), a failed job (printer turned off) shows a clear error, retry works.
- Two jobs queued at once print one after the other, never twice.
- A user without `print.colour.use` cannot choose colour.
- Closing the browser after submitting does not affect the job.
