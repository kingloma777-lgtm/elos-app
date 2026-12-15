// ═══════════════════════════════════════════════════════════════════════════
// mobile_request_applied — اللوج المحلي لطلبات الموبايل (P0 — docs/v5/P0-safe-queue-design.md 4.2)
// ───────────────────────────────────────────────────────────────────────────
// الصف بيتكتب **قبل** التنفيذ (state='applying') وبيتحدّث بعده، فلو `complete`
// للبروكسي وقع، الحقيقة متسجّلة هنا وإعادة الإرسال بتتعمل من اللوج **من غير
// إعادة تنفيذ**. جدول محلي بس: مش في BRANCH_OWNED_TABLES ولا بيتزامن.
//
// مصدر واحد للـ DDL: Migration 182 في db/schema.js + الاختبارات + mobile-inbox.js
// (احتياطي لو الترقية فشلت لأي سبب).
//
// زيادات عن التصميم (إضافية بحتة): claimed_by/mode (الإغلاق لازم يتبعت بنفس الهوية
// اللي حجزت حتى لو البرنامج اتحدّث في النص)، payload (استرجاع اليتامى عند الإقلاع
// محتاج المفتاح الطبيعي)، next_ack_at_ms (backoff لكل صف).
// ═══════════════════════════════════════════════════════════════════════════

'use strict';

const DDL = `
CREATE TABLE IF NOT EXISTS mobile_request_applied (
  request_id            TEXT PRIMARY KEY,
  client_request_id     TEXT,
  mobile_shop_id        TEXT,
  type                  TEXT NOT NULL,
  attempt               INTEGER NOT NULL DEFAULT 1,
  state                 TEXT NOT NULL CHECK (state IN ('applying','applied','applied_with_warnings','rejected','lost_lease')),
  local_result          TEXT,
  warnings              TEXT,
  error                 TEXT,
  error_code            TEXT,
  requested_by_user_id  TEXT,
  requested_by_role     TEXT,
  requested_by_name     TEXT,
  seller_employee_local_id INTEGER,
  acting_user_id        INTEGER,
  payload_hash          TEXT,
  payload               TEXT,
  claimed_by            TEXT,
  mode                  TEXT NOT NULL DEFAULT 'claim',
  first_claimed_at      TEXT,
  started_at            TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at           TEXT,
  ack_at                TEXT,
  ack_attempts          INTEGER NOT NULL DEFAULT 0,
  next_ack_at_ms        INTEGER NOT NULL DEFAULT 0,
  last_ack_error        TEXT
);
CREATE INDEX IF NOT EXISTS idx_mra_unacked ON mobile_request_applied(finished_at) WHERE ack_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mra_client  ON mobile_request_applied(client_request_id);
CREATE INDEX IF NOT EXISTS idx_mra_state   ON mobile_request_applied(state);
`;

function ensureMobileRequestAppliedTable(db) {
  db.exec(DDL);
}

module.exports = { ensureMobileRequestAppliedTable, DDL };

