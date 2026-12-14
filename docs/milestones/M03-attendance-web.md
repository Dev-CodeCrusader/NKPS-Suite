# M3: Staff Attendance (rules, manual check-in, web screens)

**Goal:** the complete attendance engine and web screens, including the manual GPS check-in backup. The Android app (M4) later adds automatic geofence marking on top of the same engine.
**Depends on:** M0. **Read:** PLAN section 6.

## Build
1. **Tables (`attendance` schema):** `shifts` (branch, name, applies to role or specific staff, start, end, working days), `attendance_rules` (per branch and shift: arrival grace minutes, "too late" after N minutes, "left too early" before N minutes before shift end, "left early" window, geofence dwell seconds, manual check-in accuracy limit in metres, manual approval on/off, monthly manual limit), `attendance_records` (staff, branch, date, arrival_at, arrival_status, arrival_diff_minutes, departure_at, departure_status, departure_diff_minutes, method `auto|manual|correction`, flags json), `attendance_events` (raw events: type enter/exit/manual_in/manual_out, device time, server time, lat, lng, accuracy, device id, flags), `holidays`, `leaves` (simple approved-leave records; full leave workflow is a later phase), `devices` (user, device id, model, approved_by, status), `correction_requests`. One record per (staff, branch, date).
2. **Rules engine as pure functions in `packages/shared`** with thorough unit tests:
   - Arrival: `on_time` (at or before start + grace), `late` (after grace up to the "too late" limit), `too_late` (beyond it).
   - Departure: `left_too_early` (before the too-early limit), `left_early` (before shift end but after that limit), `left` (at or after shift end).
   - Difference in minutes stored and shown as text ("Late by 12 min", "Left 25 min early").
   - Other values: `absent`, `on_leave`, `holiday`, `weekly_off`, `no_departure`.
   - All thresholds come from `attendance_rules`; defaults are only seed values editable by IT Admin.
3. **Server logic.** One Edge Function `attendance-event` that accepts events (from web now, Android later), validates them, stores the raw event, and updates the day record using the rules engine. Server time is authoritative; keep the device time and flag large differences. First valid arrival in the shift window sets arrival; the last valid exit/check-out sets departure. Idempotent (same event twice changes nothing).
4. **Manual check-in (web and later Android).** Buttons "Check in" and "Check out" on the attendance page. The browser reads GPS at that moment. The Edge Function verifies: user is assigned to that branch; the branch has coordinates; Haversine distance is within the geofence radius; accuracy is better than the configured limit; the reading is fresh; coordinates are not suspiciously identical to the last event; the monthly manual limit is not exceeded. Outside the geofence: refuse with a clear message. Save as `method=manual`; if "manual approval" is on, a Principal approves.
5. **Daily jobs (pg_cron, per branch timezone):** after shift end plus a buffer, mark missing records `absent` (unless holiday, weekly off or approved leave) and close open arrivals as `no_departure`.
6. **Shared staff:** a person with assignments in both branches gets separate records per branch per day; the event's branch is decided by which branch's geofence it falls in (manual: the branch the user selects, verified by location).
7. **Web screens:** My attendance (today status, check in/out, month calendar, late and early summary); Today board per branch (live via Realtime: present, late, absent, not yet arrived); Staff monthly view; Attendance report with filters (branch, role, staff, date range, status) and export to Excel and PDF; Settings (shifts, rules, geofence radius per branch, holidays, weekly offs); Correction requests (staff asks, Principal or IT Admin approves, with reason, fully audited); Device approvals.
8. **Permissions:** `attendance.own.view`, `attendance.branch.view`, `attendance.all.view`, `attendance.correct`, `attendance.rules.manage`, `attendance.device.approve`. Chairman reads all branches; Principal sees own branch; teachers, caretakers and drivers see only themselves.

## Tests and acceptance
- Unit tests cover every status boundary (exactly at grace, one minute after, exactly at shift end), shifts that differ per role, holidays and leave.
- Edge Function tests: inside vs outside radius, poor accuracy, duplicate event, clock skew, user not assigned to the branch.
- RLS tests: teacher cannot see another teacher's records; Principal of branch A cannot see branch B.
- A staff member assigned to both branches can check in at each branch on the same day with two separate records.
- Report exports open correctly in Excel and print with Odia/Hindi names intact.
