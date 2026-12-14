# M4: Android app foundation and automatic attendance

**Goal:** build the native Android app shell that will hold EVERY module, and deliver automatic arrival and departure marking through geofencing. Also catch up screens for modules already built (Print, plus the attendance screens from M3).
**Depends on:** M0, M3 (and M2 for the print catch-up). **Read:** PLAN sections 2, 6.1, 6.3 to 6.5, 12.

## Build
1. **Project** `apps/android` in Kotlin with Jetpack Compose, Hilt, Room, WorkManager, supabase-kt (Auth, Postgrest, Realtime), Coil, min SDK about Android 8, target the current stable SDK. Same login as the web app. Force the password change flow. Session stored securely.
2. **Shell.** Bottom or drawer navigation built from the backend module registry plus the user's permissions (so new modules appear without a store release when their screens ship). Branch switcher, notification inbox (Realtime plus FCM push), profile screen, "IT Admin" label for `super_admin`. A module screen contract so later milestones add screens in their own packages.
3. **Offline-safe data layer.** Room cache for lists the user needs offline (own attendance); an outbox table with WorkManager retry for events created offline (attendance events). Timestamps recorded on the device and by the server.
4. **Geofencing attendance.**
   - Register one geofence per branch the staff member is assigned to (centre and radius from the branch settings) using the Geofencing API (Google Play services). Use ENTER and EXIT, with a dwell/loitering delay from the rules (avoids boundary flicker).
   - Permission flow: while-in-use location first, then "Allow all the time" as a separate step (Android 10 and above), notification permission (Android 13 and above). A friendly guided screen explains each step and shows a health check ("Attendance is active" / what is missing).
   - Re-register geofences after phone restart (`BOOT_COMPLETED`), after app update (`MY_PACKAGE_REPLACED`), after branch assignment changes, and periodically via WorkManager.
   - A receiver sends each transition to Edge Function `attendance-event` (M3). The server decides arrival and departure. Show a local notification such as "Arrival recorded: On time" or "Late by 12 min".
   - Guide users to turn off battery optimisation for the app; detect and warn when location is off or permission was downgraded; warn when Google Play services are missing and offer manual check-in.
5. **Anti-cheating.** Reject or flag mock locations (`Location.isMock()` or the provider flag on older versions), low accuracy, impossible movement between events, and rooted devices (best effort; Play Integrity is optional and may need a Google Cloud project, skip it if it cannot be done free). **Device binding:** the first login registers the device in `attendance.devices`; a second device needs IT Admin approval. Flags are saved with the event and visible to Principal and IT Admin.
6. **Manual check-in** button in the app (reads GPS, same server verification as the web).
7. **Screens:** Today status, My attendance calendar, late and early summary, Today board and reports for Principal/Chairman/IT Admin (read-only versions of the web reports), correction requests.
8. **Catch-up:** Print Service screens (Upload and Print using the phone's file picker or camera, print queue).
9. **Distribution (free).** Signed release APK hosted at `https://suite.nkps.in/download` with an in-app "update available" check against a version manifest. Document keystore handling (the keystore is never committed; back it up offline). Publishing on Google Play is optional and costs a one-time developer fee, so do not depend on it. Provide a short install guide (allowing "install unknown apps") for staff. Host `/.well-known/assetlinks.json` so links to suite.nkps.in open the app.
10. **FCM:** set up Firebase Cloud Messaging for push; token stored per device; notification service (M0) gains the push channel.

## Tests and acceptance
- Test on at least two real phones (one budget model). Walk into and out of the geofence: arrival and departure appear with correct status and minute difference in the web Today board.
- Turn on airplane mode before arriving: the event is queued and uploaded later with the original time.
- Restart the phone: geofences still work. Fake-GPS app: event flagged or refused.
- A staff member assigned to both branches gets arrival at the correct branch.
- App has no network calls except to Supabase, FCM and suite.nkps.in.
- Document in PROGRESS the battery and permission setup steps that worked for common Android brands.
