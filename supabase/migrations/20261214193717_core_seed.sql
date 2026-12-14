-- ============================================================================
-- M00 Foundation: Seed Data (Branches, Roles, Permissions, Modules, Settings)
-- ============================================================================

-- 1. Two Branches (coordinates left empty for IT Admin to configure in portal)
INSERT INTO core.branches (name, code, address, latitude, longitude, geofence_radius_m, timezone)
VALUES
  ('N K PUBLIC SCHOOL, Bhubaneswar', 'BBSR', 'Bhubaneswar, Odisha', NULL, NULL, NULL, 'Asia/Kolkata'),
  ('N K PUBLIC SCHOOL, Daspalla', 'DASP', 'Daspalla, Nayagarh, Odisha', NULL, NULL, NULL, 'Asia/Kolkata')
ON CONFLICT DO NOTHING;

-- 2. Six System Roles (super_admin is displayed everywhere as "IT Admin")
INSERT INTO core.roles (key, display_name, description, is_system)
VALUES
  ('super_admin', 'IT Admin', 'Full system administration across all branches, permissions, sensitive data, and settings', true),
  ('chairman', 'Chairman / CEO', 'Read-focused oversight across all branches and approved reporting', true),
  ('principal', 'Principal', 'Full operational management within assigned branch(es)', true),
  ('teacher', 'Teacher', 'Own attendance, assigned classes, exams, question papers, and results', true),
  ('caretaker', 'Caretaker', 'Own attendance, print requests, and assigned operational tasks', true),
  ('driver', 'Driver', 'Own attendance and assigned transport/operational tasks', true)
ON CONFLICT DO NOTHING;

-- 3. Initial Permission Keys (core + all Phase 1 modules)
INSERT INTO core.permissions (key, module_key, description)
VALUES
  -- core
  ('core.branches.read', 'core', 'View branch details'),
  ('core.branches.write', 'core', 'Create and edit branch details and geofences'),
  ('core.staff.read', 'core', 'View staff directory and branch assignments'),
  ('core.staff.write', 'core', 'Create and manage staff and branch assignments'),
  ('core.roles.read', 'core', 'View roles, permission matrix, and user grants'),
  ('core.roles.write', 'core', 'Manage role permissions and per-user grants'),
  ('core.modules.read', 'core', 'View enabled modules'),
  ('core.modules.write', 'core', 'Enable or disable modules per branch'),
  ('core.settings.read', 'core', 'View system and branch settings'),
  ('core.settings.write', 'core', 'Edit system and branch settings'),
  ('core.audit.read', 'core', 'View audit log and outbox events'),
  ('core.files.read', 'core', 'Download private files within assigned branch'),
  ('core.files.write', 'core', 'Upload private files within assigned branch'),
  ('core.storage.read', 'core', 'View R2 storage quota and usage breakdown'),

  -- attendance
  ('attendance.own.read', 'attendance', 'View own attendance records and calendar'),
  ('attendance.own.checkin', 'attendance', 'Record own attendance check-in/check-out'),
  ('attendance.branch.read', 'attendance', 'View staff attendance across assigned branch'),
  ('attendance.branch.manage', 'attendance', 'Manage corrections, devices, and attendance approvals'),
  ('attendance.rules.write', 'attendance', 'Configure shifts, holidays, and attendance thresholds'),

  -- academics
  ('students.record.read', 'academics', 'View student records (excluding sensitive fields)'),
  ('students.record.write', 'academics', 'Create, update, import, and promote students'),
  ('students.sensitive.view', 'academics', 'View sensitive student information and identity documents'),
  ('academics.master.write', 'academics', 'Manage academic years, classes, sections, and subjects'),

  -- exams
  ('exams.schedule.read', 'exams', 'View exam schedules'),
  ('exams.schedule.write', 'exams', 'Create and edit exam schedules'),
  ('exams.paper.upload', 'exams', 'Upload handwritten question papers'),
  ('exams.paper.process', 'exams', 'Prepare and upload typed final question papers'),
  ('exams.paper.approve', 'exams', 'Approve or request corrections on final question papers'),
  ('exams.results.read', 'exams', 'View exam marks and results'),
  ('exams.results.write', 'exams', 'Enter and submit student marks'),
  ('exams.results.unlock', 'exams', 'Unlock submitted results for editing'),
  ('exams.reports.issue', 'exams', 'Review, approve, and issue performance report cards'),

  -- print
  ('print.job.create', 'print', 'Create print jobs'),
  ('print.job.read', 'print', 'View print queue and job status'),
  ('print.manage', 'print', 'Manage printers, agents, and print rules'),

  -- messaging
  ('messaging.template.read', 'messaging', 'View WhatsApp templates and logs'),
  ('messaging.send.single', 'messaging', 'Send single WhatsApp notification'),
  ('messaging.send.bulk', 'messaging', 'Send bulk WhatsApp notices'),
  ('messaging.manage', 'messaging', 'Manage WhatsApp session, kill switch, and rate limits'),

  -- mail
  ('mail.inbox.use', 'mail', 'Connect and use Hostinger webmail client'),
  ('mail.system.manage', 'mail', 'Manage system mailbox configuration'),

  -- letters
  ('letters.record.read', 'letters', 'View issued letters register'),
  ('letters.record.write', 'letters', 'Draft, finalise, and print letters'),
  ('letters.template.manage', 'letters', 'Manage branch letterheads and letter templates')
ON CONFLICT DO NOTHING;

-- 4. Role -> Permission Mappings
WITH rp(role_key, perm_key) AS (
  VALUES
    -- super_admin gets everything implicitly via core.has_permission(), and we also map all keys explicitly for matrix visibility
    -- chairman: read-focused across all branches
    ('chairman', 'core.branches.read'),
    ('chairman', 'core.staff.read'),
    ('chairman', 'core.roles.read'),
    ('chairman', 'core.modules.read'),
    ('chairman', 'core.settings.read'),
    ('chairman', 'core.audit.read'),
    ('chairman', 'core.files.read'),
    ('chairman', 'core.storage.read'),
    ('chairman', 'attendance.branch.read'),
    ('chairman', 'students.record.read'),
    ('chairman', 'exams.schedule.read'),
    ('chairman', 'exams.results.read'),
    ('chairman', 'print.job.read'),
    ('chairman', 'messaging.template.read'),
    ('chairman', 'letters.record.read'),

    -- principal: full operational access for assigned branch(es)
    ('principal', 'core.branches.read'),
    ('principal', 'core.staff.read'),
    ('principal', 'core.staff.write'),
    ('principal', 'core.roles.read'),
    ('principal', 'core.modules.read'),
    ('principal', 'core.settings.read'),
    ('principal', 'core.audit.read'),
    ('principal', 'core.files.read'),
    ('principal', 'core.files.write'),
    ('principal', 'core.storage.read'),
    ('principal', 'attendance.own.read'),
    ('principal', 'attendance.own.checkin'),
    ('principal', 'attendance.branch.read'),
    ('principal', 'attendance.branch.manage'),
    ('principal', 'students.record.read'),
    ('principal', 'students.record.write'),
    ('principal', 'academics.master.write'),
    ('principal', 'exams.schedule.read'),
    ('principal', 'exams.schedule.write'),
    ('principal', 'exams.paper.approve'),
    ('principal', 'exams.results.read'),
    ('principal', 'exams.results.unlock'),
    ('principal', 'exams.reports.issue'),
    ('principal', 'print.job.create'),
    ('principal', 'print.job.read'),
    ('principal', 'print.manage'),
    ('principal', 'messaging.template.read'),
    ('principal', 'messaging.send.single'),
    ('principal', 'messaging.send.bulk'),
    ('principal', 'mail.inbox.use'),
    ('principal', 'letters.record.read'),
    ('principal', 'letters.record.write'),
    ('principal', 'letters.template.manage'),

    -- teacher
    ('teacher', 'core.branches.read'),
    ('teacher', 'core.files.read'),
    ('teacher', 'core.files.write'),
    ('teacher', 'attendance.own.read'),
    ('teacher', 'attendance.own.checkin'),
    ('teacher', 'students.record.read'),
    ('teacher', 'exams.schedule.read'),
    ('teacher', 'exams.schedule.write'),
    ('teacher', 'exams.paper.upload'),
    ('teacher', 'exams.paper.approve'),
    ('teacher', 'exams.results.read'),
    ('teacher', 'exams.results.write'),
    ('teacher', 'print.job.create'),
    ('teacher', 'print.job.read'),
    ('teacher', 'mail.inbox.use'),
    ('teacher', 'letters.record.read'),

    -- caretaker
    ('caretaker', 'core.branches.read'),
    ('caretaker', 'core.files.read'),
    ('caretaker', 'core.files.write'),
    ('caretaker', 'attendance.own.read'),
    ('caretaker', 'attendance.own.checkin'),
    ('caretaker', 'print.job.create'),
    ('caretaker', 'print.job.read'),

    -- driver
    ('driver', 'core.branches.read'),
    ('driver', 'attendance.own.read'),
    ('driver', 'attendance.own.checkin')
)
INSERT INTO core.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM rp
JOIN core.roles r ON r.key = rp.role_key AND r.deleted_at IS NULL
JOIN core.permissions p ON p.key = rp.perm_key AND p.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- Also populate all permissions for super_admin so the matrix accurately displays IT Admin capabilities
INSERT INTO core.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM core.roles r
CROSS JOIN core.permissions p
WHERE r.key = 'super_admin'
  AND r.deleted_at IS NULL
  AND p.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- 5. Module Registry
INSERT INTO core.modules (key, name, description, icon, sort_order, is_core)
VALUES
  ('attendance', 'Staff Attendance', 'Geofence and manual staff attendance, shifts, and reports', 'clock', 10, false),
  ('academics', 'Students & Academics', 'Classes, sections, subjects, student profiles, and documents', 'graduation-cap', 20, false),
  ('exams', 'Examinations & Results', 'Exam schedules, question paper workflow, marks, and report cards', 'file-text', 30, false),
  ('print', 'Print Service', 'Branch printers, Local Agent queue, and print options', 'printer', 40, false),
  ('messaging', 'WhatsApp Notifications', 'Event-driven and template WhatsApp messaging', 'message-square', 50, false),
  ('mail', 'Email (Hostinger)', 'Hostinger mailbox sync and school communication', 'mail', 60, false),
  ('letters', 'Letters & Circulars', 'Branch letterheads, templates, numbering, and PDFs', 'scroll-text', 70, false)
ON CONFLICT DO NOTHING;

-- Enable all Phase 1 modules for both branches initially (IT Admin can toggle per branch)
INSERT INTO core.branch_modules (branch_id, module_id, enabled)
SELECT b.id, m.id, true
FROM core.branches b
CROSS JOIN core.modules m
WHERE b.deleted_at IS NULL
  AND m.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- 6. Notification Channels
INSERT INTO core.notification_channels (channel, enabled, config)
VALUES
  ('in_app', true, '{"realtime": true}'::jsonb),
  ('push', false, '{"provider": "fcm"}'::jsonb),
  ('whatsapp', false, '{"provider": "baileys"}'::jsonb),
  ('email', false, '{"provider": "hostinger"}'::jsonb)
ON CONFLICT DO NOTHING;

-- 7. Default Global Settings
INSERT INTO core.settings (branch_id, key, value, description)
VALUES
  (NULL, 'max_upload_size_mb', '5'::jsonb, 'Maximum allowed file upload size in MB after client compression'),
  (NULL, 'signed_url_ttl_seconds', '90'::jsonb, 'Presigned R2 URL lifetime in seconds (clamped 60 to 120)'),
  (NULL, 'r2_quota_gb', '10'::jsonb, 'Free Cloudflare R2 storage allowance in GB'),
  (NULL, 'r2_alert_warn_pct', '70'::jsonb, 'Storage warning alert threshold percentage'),
  (NULL, 'r2_alert_crit_pct', '85'::jsonb, 'Storage critical alert threshold percentage'),
  (NULL, 'default_timezone', '"Asia/Kolkata"'::jsonb, 'Default school timezone')
ON CONFLICT DO NOTHING;
