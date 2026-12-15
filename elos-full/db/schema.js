const Database = require('better-sqlite3');
const path = require('path');

const schema = `
PRAGMA journal_mode = WAL;

-- جدول المستخدمين
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT CHECK(role IN ('admin','cashier','viewer')) NOT NULL DEFAULT 'cashier',
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS user_permissions(
  user_id INTEGER PRIMARY KEY,
  permissions_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS devices(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  model TEXT NOT NULL,
  storage TEXT,
  condition TEXT CHECK(condition IN ('new','like_new','used','faulty')) NOT NULL DEFAULT 'used',
  color TEXT,
  imei1 TEXT,
  imei2 TEXT,
  purchase_cost REAL NOT NULL DEFAULT 0,
  expected_price REAL NOT NULL DEFAULT 0,
  status TEXT CHECK(status IN ('in_stock','sold','reserved','returned','scrapped','archived')) NOT NULL DEFAULT 'in_stock',
  battery_health INTEGER,
  has_box INTEGER NOT NULL DEFAULT 0,
  warehouse_id INTEGER,
  source TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  sell_price REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  customer_name TEXT,
  customer_phone TEXT,
  client_id INTEGER,
  paid_now REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed',
  refund_amount REAL NOT NULL DEFAULT 0,
  return_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  returned_at TEXT,
  FOREIGN KEY(device_id) REFERENCES devices(id),
  FOREIGN KEY(client_id) REFERENCES clients(id)
);

CREATE TABLE IF NOT EXISTS purchases(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER,
  source_type TEXT CHECK(source_type IN ('vendor','customer')) NOT NULL DEFAULT 'vendor',
  party_name TEXT,
  party_phone TEXT,
  supplier_id INTEGER,
  total_cost REAL NOT NULL,
  paid_now REAL NOT NULL DEFAULT 0,
  payment_method TEXT CHECK(payment_method IN ('cash','card','transfer')) DEFAULT 'cash',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(device_id) REFERENCES devices(id),
  FOREIGN KEY(supplier_id) REFERENCES suppliers(id)
);

CREATE TABLE IF NOT EXISTS cash_ledger(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT CHECK(kind IN ('in','out')) NOT NULL,
  amount REAL NOT NULL,
  ref TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS clients(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  balance REAL NOT NULL DEFAULT 0,  -- DEPRECATED: يُحسب ديناميكياً من sales
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS suppliers(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  balance REAL NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ═══════════════════════════════════════════════════════════════
-- 📜 جدول معاملات الموردين (Supplier Transactions)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS supplier_transactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('purchase','payment','opening_balance','adjustment')),
  amount REAL NOT NULL DEFAULT 0,
  balance_before REAL DEFAULT 0,
  balance_after REAL DEFAULT 0,
  reference_type TEXT,
  reference_id INTEGER,
  payment_method TEXT DEFAULT 'cash',
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE
);

-- ═══════════════════════════════════════════════════════════════
-- ⚙️ جدول إعدادات التطبيق (App Settings) — يخزن فلاجات الـ migrations
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS app_settings(
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Migration 26 (تصحيح UTC) اتكتبت وهي بتقرا/تكتب في app_settings قبل ما الجدول
-- يتعمل أصلاً، فكانت بتفشل صامتة عند الكل ومشتغلتش ولا مرة. دلوقتي بقى الجدول
-- موجود، فلو سبناها هتشتغل على قواعد شغالة وتزوّد الـ offset على تواريخ النهاردة
-- بالغلط. هي أصلاً ملغية (كل التواريخ بقت localtime بالـ DEFAULT) → نعلّمها كـ"تمت".
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('migration_26_utc_fix', '1');

-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
-- Ã°Å¸Â¤Â Ã˜Â¬Ã˜Â¯Ã™Ë†Ã™â€ž Ã˜Â§Ã™â€žÃ˜Â´Ã˜Â±Ã™Æ’Ã˜Â§Ã˜Â¡ (Partners)
-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
CREATE TABLE IF NOT EXISTS partners(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  share_percentage REAL NOT NULL DEFAULT 0,
  partnership_type TEXT CHECK(partnership_type IN ('devices','accessories','both','repair_parts','repairs','all','transfers')) DEFAULT 'both',
  profit_share_devices REAL NOT NULL DEFAULT 0,
  profit_share_accessories REAL NOT NULL DEFAULT 0,
  investment_amount REAL NOT NULL DEFAULT 0,
  total_withdrawals REAL NOT NULL DEFAULT 0,
  status TEXT CHECK(status IN ('active','paused','ended')) DEFAULT 'active',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ═══════════════════════════════════════
-- 💰 Partner Transactions Table
-- ═══════════════════════════════════════
CREATE TABLE IF NOT EXISTS partner_transactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL,
  type TEXT CHECK(type IN ('investment','withdrawal','profit_distribution')) NOT NULL,
  amount REAL NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(partner_id) REFERENCES partners(id)
);

-- ═══════════════════════════════════════
-- 📋 Audit Log Table
-- ═══════════════════════════════════════
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  details TEXT,
  user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(user_id) REFERENCES users(id)
);

-- مفتاح ذري لكل طلب مرتجع: يمنع إعادة نفس الأثر المالي/المخزني عند
-- double-click أو إعادة الإرسال بعد timeout.
CREATE TABLE IF NOT EXISTS return_request_keys(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  invoice_number TEXT NOT NULL,
  return_invoice_number TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);


CREATE TABLE IF NOT EXISTS reminders(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  reminder_date TEXT NOT NULL,
  reminder_time TEXT,
  category TEXT CHECK(category IN ('payment','meeting','followup','maintenance','other')) DEFAULT 'other',
  priority TEXT CHECK(priority IN ('low','medium','high','urgent')) DEFAULT 'medium',
  status TEXT CHECK(status IN ('pending','completed','cancelled')) DEFAULT 'pending',
  related_type TEXT CHECK(related_type IN ('client','supplier','partner','device','none')) DEFAULT 'none',
  related_id INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  completed_at TEXT
);

-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
-- Ã°Å¸â€™Âµ Ã˜Â¬Ã˜Â¯Ã™Ë†Ã™â€ž Ã™â€¦Ã˜Â¹Ã˜Â§Ã™â€¦Ã™â€žÃ˜Â§Ã˜Âª Ã˜Â§Ã™â€žÃ˜Â®Ã˜Â²Ã™â€ Ã˜Â© Ã˜Â§Ã™â€žÃ™â€¦Ã™ÂÃ˜ÂµÃ™â€žÃ˜Â© (Safe Transactions)
-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
CREATE TABLE IF NOT EXISTS safe_transactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT CHECK(type IN ('deposit','withdrawal','sale','purchase','expense','transfer')) NOT NULL,
  amount REAL NOT NULL,
  category TEXT,
  description TEXT,
  payment_method TEXT CHECK(payment_method IN ('cash','card','transfer','check')) DEFAULT 'cash',
  reference_type TEXT,
  reference_id INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ═══════════════════════════════════════════════════════════════
-- 🔒 التقفيل الشهري للخزنة الرئيسية (لقطة + قفل فترة — db/safe-period-lock.js)
--    مفيش قيود بتتكتب في safe_transactions (إلا فرق العدّ لو المستخدم اختار)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS safe_month_closings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,                    -- YYYY-MM
  period_from TEXT NOT NULL,              -- أول يوم
  period_to TEXT NOT NULL,                -- آخر يوم (الحارس بيقفل لحده)
  closed_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  closed_by TEXT,
  opening_total REAL NOT NULL DEFAULT 0,
  in_total REAL NOT NULL DEFAULT 0,
  out_total REAL NOT NULL DEFAULT 0,
  closing_total REAL NOT NULL DEFAULT 0,
  counted_total REAL,                     -- العدّ الفعلي (اختياري)
  variance REAL NOT NULL DEFAULT 0,       -- الفعلي − الدفتري
  variance_tx_id INTEGER,                 -- حركة العجز/الزيادة لو اتسجّلت
  prev_closing_total REAL,                -- ختامي التقفيلة السابقة (للثبات)
  opening_mismatch INTEGER NOT NULL DEFAULT 0,
  by_wallet_json TEXT,
  notes TEXT,
  reopened_at TEXT,
  reopened_by TEXT,
  reopen_reason TEXT,
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_safe_month_closings_branch_month ON safe_month_closings(branch_id, month);

-- ═══════════════════════════════════════════════════════════════
-- 🔐 جدول تقفيلات الشفت (Shift Closings)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS shift_closings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_date TEXT NOT NULL,
  closed_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  closed_by TEXT,
  
  -- Sales Summary
  sales_count INTEGER NOT NULL DEFAULT 0,
  sales_cash REAL NOT NULL DEFAULT 0,
  sales_card REAL NOT NULL DEFAULT 0,
  sales_transfer REAL NOT NULL DEFAULT 0,
  sales_total REAL NOT NULL DEFAULT 0,
  
  -- Cash Drawer Transactions (during shift)
  deposits_count INTEGER NOT NULL DEFAULT 0,
  deposits_total REAL NOT NULL DEFAULT 0,
  withdraws_count INTEGER NOT NULL DEFAULT 0,
  withdraws_total REAL NOT NULL DEFAULT 0,
  
  -- Cash Reconciliation
  expected_cash REAL NOT NULL DEFAULT 0,
  actual_cash REAL NOT NULL DEFAULT 0,
  cash_difference REAL NOT NULL DEFAULT 0,
  
  -- Totals to Safe
  total_to_safe REAL NOT NULL DEFAULT 0,
  
  notes TEXT,
  status TEXT CHECK(status IN ('completed','cancelled')) DEFAULT 'completed'
);

-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
-- Ã°Å¸â€˜Â¥ Ã˜Â¬Ã˜Â¯Ã™Ë†Ã™â€ž Ã˜Â§Ã™â€žÃ™â€¦Ã™Ë†Ã˜Â¸Ã™ÂÃ™Å Ã™â€  (Employees)
-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
CREATE TABLE IF NOT EXISTS employees(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  national_id TEXT,
  job_title TEXT,
  department TEXT,
  salary REAL NOT NULL DEFAULT 0,
  salary_type TEXT CHECK(salary_type IN ('monthly','hourly')) DEFAULT 'monthly',
  hourly_rate REAL DEFAULT 0,
  hire_date TEXT NOT NULL,
  status TEXT CHECK(status IN ('active','inactive','suspended')) DEFAULT 'active',
  address TEXT,
  emergency_contact TEXT,
  emergency_phone TEXT,
  vacation_balance INTEGER DEFAULT 21,
  allowances REAL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
-- Ã°Å¸â€™Â° Ã˜Â¬Ã˜Â¯Ã™Ë†Ã™â€ž Ã˜Â±Ã™Ë†Ã˜Â§Ã˜ÂªÃ˜Â¨ Ã˜Â§Ã™â€žÃ™â€¦Ã™Ë†Ã˜Â¸Ã™ÂÃ™Å Ã™â€  (Employee Salaries)
-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
CREATE TABLE IF NOT EXISTS employee_salaries(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  month TEXT NOT NULL,
  year INTEGER NOT NULL,
  base_salary REAL NOT NULL,
  bonus REAL NOT NULL DEFAULT 0,
  deductions REAL NOT NULL DEFAULT 0,
  net_salary REAL NOT NULL,
  payment_date TEXT,
  payment_status TEXT CHECK(payment_status IN ('pending','paid','cancelled')) DEFAULT 'pending',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(employee_id) REFERENCES employees(id)
);

-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
-- Ã°Å¸â€œâ€¹ Ã˜Â¬Ã˜Â¯Ã™Ë†Ã™â€ž Ã˜Â­Ã˜Â¶Ã™Ë†Ã˜Â± Ã˜Â§Ã™â€žÃ™â€¦Ã™Ë†Ã˜Â¸Ã™ÂÃ™Å Ã™â€  (Employee Attendance)
-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
CREATE TABLE IF NOT EXISTS employee_attendance(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  check_in TEXT,
  check_out TEXT,
  status TEXT CHECK(status IN ('present','absent','late','half_day','sick','vacation')) DEFAULT 'present',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(employee_id) REFERENCES employees(id)
);

-- ═══════════════════════════════════════════════════════════════════
-- 📋 جدول فترات الحضور المتعددة (Attendance Sessions)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS attendance_sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attendance_id INTEGER NOT NULL,
  check_in TEXT NOT NULL,
  check_out TEXT,
  session_number INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(attendance_id) REFERENCES employee_attendance(id) ON DELETE CASCADE
);

-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
-- Ã°Å¸â€œâ€¹ Ã˜Â§Ã™â€žÃ™ÂÃ™â€¡Ã˜Â§Ã˜Â±Ã˜Â³ (Indexes)
-- Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
CREATE INDEX IF NOT EXISTS idx_clients_name   ON clients(name);
CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);
CREATE INDEX IF NOT EXISTS idx_partners_name  ON partners(name);
CREATE INDEX IF NOT EXISTS idx_partner_transactions_partner ON partner_transactions(partner_id);
CREATE INDEX IF NOT EXISTS idx_reminders_date ON reminders(reminder_date);
CREATE INDEX IF NOT EXISTS idx_reminders_status ON reminders(status);
CREATE INDEX IF NOT EXISTS idx_safe_transactions_date ON safe_transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_partner_transactions_partner ON partner_transactions(partner_id);
CREATE INDEX IF NOT EXISTS idx_employees_name ON employees(name);
CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);
CREATE INDEX IF NOT EXISTS idx_employee_salaries_employee ON employee_salaries(employee_id);
CREATE INDEX IF NOT EXISTS idx_employee_attendance_employee ON employee_attendance(employee_id);
CREATE INDEX IF NOT EXISTS idx_employee_attendance_date ON employee_attendance(date);
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_attendance ON attendance_sessions(attendance_id);
CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);
CREATE INDEX IF NOT EXISTS idx_devices_type ON devices(type);
CREATE INDEX IF NOT EXISTS idx_devices_imei1 ON devices(imei1);
CREATE INDEX IF NOT EXISTS idx_devices_imei2 ON devices(imei2);
CREATE INDEX IF NOT EXISTS idx_devices_created ON devices(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id);


-- ═══════════════════════════════════════════════════════════════════
-- PERFORMANCE INDEXES
-- ═══════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);
CREATE INDEX IF NOT EXISTS idx_devices_type ON devices(type);
CREATE INDEX IF NOT EXISTS idx_devices_imei1 ON devices(imei1);
CREATE INDEX IF NOT EXISTS idx_devices_imei2 ON devices(imei2);
CREATE INDEX IF NOT EXISTS idx_sales_device ON sales(device_id);
CREATE INDEX IF NOT EXISTS idx_sales_client ON sales(client_id);
CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status);
CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_customer_name ON sales(customer_name);
CREATE INDEX IF NOT EXISTS idx_sales_customer_phone ON sales(customer_phone);
CREATE INDEX IF NOT EXISTS idx_sales_status_created ON sales(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id);
CREATE INDEX IF NOT EXISTS idx_cash_kind ON cash_ledger(kind);
CREATE INDEX IF NOT EXISTS idx_cash_ref ON cash_ledger(ref);
CREATE INDEX IF NOT EXISTS idx_clients_phone ON clients(phone);
CREATE INDEX IF NOT EXISTS idx_suppliers_phone ON suppliers(phone);
CREATE INDEX IF NOT EXISTS idx_partner_trans_partner ON partner_transactions(partner_id);
CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);

-- ═══════════════════════════════════════════════════════════════════
-- 📦 WAREHOUSES & ACCESSORIES SYSTEM
-- ═══════════════════════════════════════════════════════════════════

-- جدول المخازن الرئيسية
CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  icon TEXT DEFAULT '📦',
  description TEXT,
  color TEXT DEFAULT '#3b82f6',
  target_page TEXT,
  is_active INTEGER DEFAULT 1,
  allow_negative INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- جدول الإكسسوارات
CREATE TABLE IF NOT EXISTS accessories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER,
  name TEXT NOT NULL,
  category TEXT,
  brand TEXT,
  model TEXT,
  compatible_models TEXT,
  barcode TEXT,
  sku TEXT,
  code TEXT,
  condition TEXT DEFAULT 'جديد',
  purchase_price REAL DEFAULT 0,
  sale_price REAL DEFAULT 0,
  sell_price REAL DEFAULT 0,
  wholesale_price REAL DEFAULT 0,
  quantity INTEGER DEFAULT 0,
  min_stock INTEGER DEFAULT 5,
  max_stock INTEGER DEFAULT 100,
  reorder_point INTEGER DEFAULT 10,
  supplier_id INTEGER,
  location TEXT,
  image_url TEXT,
  color TEXT,
  size TEXT,
  weight TEXT,
  notes TEXT,
  status TEXT DEFAULT 'متاح',
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL
);

-- جدول حركات مخزون الإكسسوارات
CREATE TABLE IF NOT EXISTS accessory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  accessory_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  quantity_before INTEGER NOT NULL,
  quantity_after INTEGER NOT NULL,
  unit_price REAL DEFAULT 0,
  total_price REAL DEFAULT 0,
  paid_amount REAL DEFAULT 0,
  payment_method TEXT DEFAULT 'cash',
  reference_type TEXT,
  reference_id INTEGER,
  supplier_id INTEGER,
  client_id INTEGER,
  notes TEXT,
  reason TEXT,
  user_id INTEGER,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- جدول أصناف المخازن المخصصة
CREATE TABLE IF NOT EXISTS warehouse_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  category TEXT,
  brand TEXT,
  model TEXT,
  barcode TEXT,
  sku TEXT,
  purchase_price REAL DEFAULT 0,
  sell_price REAL DEFAULT 0,
  wholesale_price REAL DEFAULT 0,
  quantity INTEGER DEFAULT 0,
  min_stock INTEGER DEFAULT 5,
  max_stock INTEGER DEFAULT 100,
  reorder_point INTEGER DEFAULT 10,
  supplier_id INTEGER,
  location TEXT,
  image_url TEXT,
  color TEXT,
  size TEXT,
  weight TEXT,
  notes TEXT,
  status TEXT DEFAULT 'available',
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  UNIQUE(warehouse_id, sku)
);

-- جدول حركات المخازن المخصصة
CREATE TABLE IF NOT EXISTS warehouse_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  quantity_before INTEGER NOT NULL,
  quantity_after INTEGER NOT NULL,
  unit_price REAL DEFAULT 0,
  total_price REAL DEFAULT 0,
  reference_type TEXT,
  reference_id INTEGER,
  supplier_id INTEGER,
  client_id INTEGER,
  notes TEXT,
  reason TEXT,
  user_id INTEGER,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE,
  FOREIGN KEY (item_id) REFERENCES warehouse_items(id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);


-- جدول التحويلات بين المخازن
CREATE TABLE IF NOT EXISTS warehouse_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_warehouse_id INTEGER NOT NULL,
  -- NULL مسموح: التحويل بين الفروع مالوش مخزن وجهة وقت الإرسال (المستلم بيختاره)
  to_warehouse_id INTEGER,
  item_type TEXT NOT NULL CHECK(item_type IN ('device', 'accessory', 'warehouse_item', 'repair_part')),
  item_id INTEGER NOT NULL,
  item_name TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price REAL DEFAULT 0,
  total_value REAL DEFAULT 0,
  status TEXT DEFAULT 'completed' CHECK(status IN ('pending', 'completed', 'cancelled')),
  notes TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (from_warehouse_id) REFERENCES warehouses(id) ON DELETE RESTRICT,
  FOREIGN KEY (to_warehouse_id) REFERENCES warehouses(id) ON DELETE RESTRICT
);

-- إيصالات استلام التحويل بين الفروع (Migration 143).
-- ⚠️ متعرّف هنا في الـschema الأساسي **مش في الميجريشن** عن قصد: الجدول لازم
--    يكون موجود قبل ما Migrations 141/142 يلفّوا على الجداول، وإلا يفضل من
--    غير حارس ملكية ومن غير تسجيل في صندوق المزامنة لحد الإقلاع اللي بعده.
CREATE TABLE IF NOT EXISTS warehouse_transfer_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL,
  received_branch_id INTEGER NOT NULL,
  to_warehouse_id INTEGER,
  quantity INTEGER NOT NULL DEFAULT 1,
  received_by TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE(transfer_id)
);
CREATE INDEX IF NOT EXISTS idx_wtr_transfer ON warehouse_transfer_receipts(transfer_id);

-- 🔎 طلبات البضاعة بين الفروع (2026-09-21) — فرع يشوف صنف عند فرع تاني ويطلبه.
-- نفس نمط الشحنة/الإيصال: **الطلب يملكه الفرع الطالب** والرد صف منفصل يملكه
-- الفرع المطلوب منه، فمحدش بيعدّل صف حد تاني والتعارض مستحيل. الحالة
-- المعروضة بتتحسب وقت القراءة من الطلب + الرد + الشحنة (request_id على
-- warehouse_transfers) + إيصال الاستلام. الطلب **مش حجز** — اللي بيحجز هو الشحنة.
-- ⚠️ متعرّفين هنا في الـschema الأساسي (زي إيصالات الاستلام) عشان ياخدوا
--    حرّاس الملكية وtriggers الصندوق في نفس الإقلاع.
CREATE TABLE IF NOT EXISTS branch_item_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_branch_id INTEGER NOT NULL,
  to_branch_id INTEGER NOT NULL,
  item_type TEXT NOT NULL CHECK(item_type IN ('device', 'accessory', 'repair_part')),
  item_id INTEGER NOT NULL,
  item_name TEXT,
  item_details TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'cancelled')),
  requested_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  cancelled_at TEXT,
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_bir_to ON branch_item_requests(to_branch_id, status);
CREATE INDEX IF NOT EXISTS idx_bir_from ON branch_item_requests(from_branch_id, status);
CREATE INDEX IF NOT EXISTS idx_bir_item ON branch_item_requests(item_type, item_id);

CREATE TABLE IF NOT EXISTS branch_item_request_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  reply TEXT NOT NULL CHECK(reply IN ('sent', 'declined')),
  transfer_id INTEGER,
  reason TEXT,
  replied_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  branch_id INTEGER NOT NULL DEFAULT 1,
  UNIQUE(request_id)
);

CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_from ON warehouse_transfers(from_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_to ON warehouse_transfers(to_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_date ON warehouse_transfers(created_at DESC);

-- الفهارس
CREATE INDEX IF NOT EXISTS idx_accessories_category ON accessories(category);
CREATE INDEX IF NOT EXISTS idx_accessories_status ON accessories(status);
CREATE INDEX IF NOT EXISTS idx_accessories_barcode ON accessories(barcode);
CREATE INDEX IF NOT EXISTS idx_accessories_sku ON accessories(sku);
CREATE INDEX IF NOT EXISTS idx_accessories_quantity ON accessories(quantity);

-- ═══════════════════════════════════════════════════════════
-- 📄 جداول فواتير التوريد (Purchase Invoices)
-- ═══════════════════════════════════════════════════════════

-- جدول فواتير التوريد
CREATE TABLE IF NOT EXISTS purchase_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_number TEXT UNIQUE NOT NULL,
  supplier_id INTEGER,
  invoice_date TEXT DEFAULT (date('now')),
  total_amount REAL DEFAULT 0,
  paid_amount REAL DEFAULT 0,
  payment_method TEXT DEFAULT 'cash',
  items_count INTEGER DEFAULT 0,
  notes TEXT,
  status TEXT DEFAULT 'completed',
  user_id INTEGER,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- جدول أصناف فواتير التوريد
CREATE TABLE IF NOT EXISTS purchase_invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL,
  accessory_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  total_price REAL NOT NULL,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (invoice_id) REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE CASCADE
);

-- ملاحظة: فهارس الجداول الجديدة يتم إنشاؤها في migrations لتجنب مشاكل التوافق مع القواعد القديمة

-- Triggers لتحديث updated_at
CREATE TRIGGER IF NOT EXISTS update_warehouses_timestamp 
AFTER UPDATE ON warehouses
BEGIN
  UPDATE warehouses SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS update_accessories_timestamp 
AFTER UPDATE ON accessories
BEGIN
  UPDATE accessories SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS update_warehouse_items_timestamp 
AFTER UPDATE ON warehouse_items
BEGIN
  UPDATE warehouse_items SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;

-- Views للتقارير
CREATE VIEW IF NOT EXISTS v_warehouse_stats AS
SELECT 
  w.id,
  w.name,
  w.type,
  w.icon,
  w.color,
  CASE 
    WHEN w.type = 'accessories' THEN (SELECT COUNT(*) FROM accessories WHERE is_active = 1)
    WHEN w.type = 'custom' THEN (SELECT COUNT(*) FROM warehouse_items WHERE warehouse_id = w.id AND is_active = 1)
    ELSE 0
  END as total_items,
  CASE 
    WHEN w.type = 'accessories' THEN (SELECT COALESCE(SUM(quantity * sell_price), 0) FROM accessories WHERE is_active = 1)
    WHEN w.type = 'custom' THEN (SELECT COALESCE(SUM(quantity * sell_price), 0) FROM warehouse_items WHERE warehouse_id = w.id AND is_active = 1)
    ELSE 0
  END as total_value,
  CASE 
    WHEN w.type = 'accessories' THEN (SELECT COUNT(*) FROM accessories WHERE is_active = 1 AND quantity <= min_stock)
    WHEN w.type = 'custom' THEN (SELECT COUNT(*) FROM warehouse_items WHERE warehouse_id = w.id AND is_active = 1 AND quantity <= min_stock)
    ELSE 0
  END as low_stock_items
FROM warehouses w
WHERE w.is_active = 1;

CREATE VIEW IF NOT EXISTS v_accessories_full AS
SELECT 
  a.*,
  s.name as supplier_name,
  s.phone as supplier_phone,
  CASE 
    WHEN a.quantity <= 0 THEN 'نفذت الكمية'
    WHEN a.quantity <= a.min_stock THEN 'كمية قليلة'
    WHEN a.quantity >= a.max_stock THEN 'مخزون زائد'
    ELSE 'متوفر'
  END as stock_status,
  (a.sell_price - a.purchase_price) as profit_per_unit,
  (a.quantity * a.sell_price) as total_sell_value,
  (a.quantity * a.purchase_price) as total_purchase_value
FROM accessories a
LEFT JOIN suppliers s ON a.supplier_id = s.id
WHERE a.is_active = 1;

-- ═══════════════════════════════════════════════════════════════════
-- ⚙️ جدول الإعدادات (Settings)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS settings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE NOT NULL,
  value TEXT,
  category TEXT DEFAULT 'general',
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- القيم الافتراضية للإعدادات
INSERT OR IGNORE INTO settings (key, value, category, description) VALUES
('companyName', 'ElOs Accounting System', 'company', 'اسم الشركة'),
('companyShortName', 'ElOs', 'company', 'الاسم المختصر للشركة'),
('companyLogo', '', 'company', 'شعار الشركة (URL أو Base64)'),
('currency', 'EGP', 'general', 'العملة الأساسية'),
('dateFormat', 'dd/mm/yyyy', 'general', 'تنسيق التاريخ'),
('stockThreshold', '10', 'inventory', 'حد تنبيه المخزون المنخفض'),
('autoPrint', 'false', 'features', 'طباعة تلقائية للفواتير'),
('confirmDelete', 'true', 'features', 'تأكيد عمليات الحذف'),
('lowStockAlert', 'true', 'features', 'تنبيهات المخزون المنخفض'),
('autoBackup', 'true', 'features', 'النسخ الاحتياطي التلقائي'),
('notifications', 'true', 'features', 'الإشعارات'),
('sounds', 'true', 'features', 'الأصوات التنبيهية'),
('reminderNotif', 'true', 'features', 'تنبيهات التذكيرات'),
('setupCompleted', 'false', 'system', 'هل تم إكمال الإعداد الأولي'),
('setupDate', '', 'system', 'تاريخ إكمال الإعداد');

CREATE INDEX IF NOT EXISTS idx_settings_key ON settings(key);
CREATE INDEX IF NOT EXISTS idx_settings_category ON settings(category);

-- ═══════════════════════════════════════════════════════════════════
-- 🔢 جدول عدادات الفواتير (Invoice Counters)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS invoice_counters(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT UNIQUE NOT NULL,
  prefix TEXT NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0,
  padding INTEGER NOT NULL DEFAULT 6,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- القيم الافتراضية لعدادات الفواتير
INSERT OR IGNORE INTO invoice_counters (type, prefix, last_number, padding) VALUES
('sale', 'SAL-', 0, 6),
('return', 'RET-', 0, 6),
('purchase', 'PUR-', 0, 6),
('accessory_sale', 'ACC-', 0, 6),
('expense', 'EXP-', 0, 6);

-- ═══════════════════════════════════════════════════════════════
-- 🚫 جدول البلاك ليست (الأجهزة المفقودة/المسروقة)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS device_blacklist(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  imei TEXT NOT NULL,
  device_name TEXT,
  owner_name TEXT,
  owner_phone TEXT,
  reason TEXT DEFAULT 'مفقود',
  notes TEXT,
  reported_date TEXT DEFAULT (date('now')),
  status TEXT DEFAULT 'active' CHECK(status IN ('active', 'resolved', 'removed')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- فهرس للبحث السريع بالـ IMEI
CREATE INDEX IF NOT EXISTS idx_blacklist_imei ON device_blacklist(imei);
CREATE INDEX IF NOT EXISTS idx_blacklist_status ON device_blacklist(status);

-- جدول مرتجعات المشتريات
CREATE TABLE IF NOT EXISTS purchase_returns(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL,
  item_type TEXT CHECK(item_type IN ('device', 'accessory')) DEFAULT 'device',
  return_reason TEXT,
  refund_amount REAL DEFAULT 0,
  status TEXT CHECK(status IN ('pending', 'completed', 'cancelled')) DEFAULT 'completed',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(purchase_id) REFERENCES purchases(id)
);

CREATE INDEX IF NOT EXISTS idx_purchase_returns_purchase ON purchase_returns(purchase_id);

-- ═══════════════════════════════════════════════════════════════
-- 🔧 REPAIR TICKETS SYSTEM
-- ═══════════════════════════════════════════════════════════════

-- جدول تذاكر الإصلاح
CREATE TABLE IF NOT EXISTS repair_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_no TEXT UNIQUE NOT NULL,
  client_id INTEGER,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  device_category TEXT NOT NULL DEFAULT 'mobile',
  device_brand TEXT,
  device_model TEXT,
  imei_or_serial TEXT,
  issue_description TEXT NOT NULL,
  accessories_received TEXT,
  device_passcode TEXT,
  status TEXT CHECK(status IN ('received','diagnosing','waiting_approval','in_repair','ready','delivered','cancelled')) NOT NULL DEFAULT 'received',
  package_price REAL,
  warranty_days INTEGER,
  assigned_tech_name TEXT,
  tech_bonus_type TEXT,
  tech_bonus_value REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  created_by TEXT,
  updated_at TEXT,
  updated_by TEXT,
  FOREIGN KEY(client_id) REFERENCES clients(id) ON DELETE SET NULL
);

-- جدول تاريخ حالة تذاكر الإصلاح
CREATE TABLE IF NOT EXISTS repair_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  created_by TEXT,
  FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
);

-- جدول مدفوعات الإصلاح (عربون، دفعة إضافية، الخ)
CREATE TABLE IF NOT EXISTS repair_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  kind TEXT CHECK(kind IN ('deposit','partial','final','refund')) NOT NULL,
  amount REAL NOT NULL,
  wallet_type TEXT CHECK(wallet_type IN ('cash','mobile_wallet','bank')) NOT NULL DEFAULT 'cash',
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  created_by TEXT,
  FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
);

-- توزيع تحصيل الكشف على تذاكر الصيانة (db/repair-allocations.js) — ربط بس مش فلوس:
-- التحصيل نفسه في safe_transactions/cash_ledger (source_id). مسح صف الخزنة بيلغي
-- التوزيع بفلتر deleted_at في القراءة. مملوك للفرع (BRANCH_OWNED_TABLES).
CREATE TABLE IF NOT EXISTS client_payment_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  ticket_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('safe','cash_ledger')),
  source_id INTEGER NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_cpa_ticket ON client_payment_allocations(ticket_id);
CREATE INDEX IF NOT EXISTS idx_cpa_source ON client_payment_allocations(source, source_id);
CREATE INDEX IF NOT EXISTS idx_client_payment_allocations_branch ON client_payment_allocations(branch_id);

-- «تغيير أسعار المخزون» (db/inventory-revaluation.js): كل تعديل يدوي على تكلفة صنف
-- في المخزن بفرقه × الكمية وقتها. معلوماتي في الموقف المالي — برّه الأصول والربح.
CREATE TABLE IF NOT EXISTS inventory_cost_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_type TEXT NOT NULL CHECK(item_type IN ('device','accessory','repair_part')),
  item_id INTEGER NOT NULL,
  item_name TEXT,
  old_cost REAL NOT NULL,
  new_cost REAL NOT NULL,
  qty REAL NOT NULL,
  delta REAL NOT NULL,
  source TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_inventory_cost_changes_branch ON inventory_cost_changes(branch_id);
CREATE INDEX IF NOT EXISTS idx_icc_created ON inventory_cost_changes(created_at);

-- جدول أحداث الإصلاح (سجل الأحداث الكامل)
CREATE TABLE IF NOT EXISTS repair_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
);

-- الفهارس
CREATE INDEX IF NOT EXISTS idx_repair_tickets_status ON repair_tickets(status);
CREATE INDEX IF NOT EXISTS idx_repair_tickets_created_at ON repair_tickets(created_at);
CREATE INDEX IF NOT EXISTS idx_repair_tickets_ticket_no ON repair_tickets(ticket_no);
CREATE INDEX IF NOT EXISTS idx_repair_status_history_ticket_id ON repair_status_history(ticket_id);
CREATE INDEX IF NOT EXISTS idx_repair_status_history_created_at ON repair_status_history(created_at);
CREATE INDEX IF NOT EXISTS idx_repair_payments_ticket_id ON repair_payments(ticket_id);
CREATE INDEX IF NOT EXISTS idx_repair_payments_created_at ON repair_payments(created_at);
CREATE INDEX IF NOT EXISTS idx_repair_events_ticket_id ON repair_events(ticket_id);
CREATE INDEX IF NOT EXISTS idx_repair_events_created_at ON repair_events(created_at);
CREATE INDEX IF NOT EXISTS idx_repair_events_event_type ON repair_events(event_type);
`;

// ═══════════════════════════════════════════════════════════════════
// أدوات الفروع — تُستخدم من Migration 135 وما بعدها
// ═══════════════════════════════════════════════════════════════════
/**
 * بيضيف عمود `branch_id` على جدول موجود، ويعمل الفهرس، ويرجّع الداتا القديمة
 * كلها للفرع 1. آمن للتشغيل أكتر من مرة (بيتخطى لو العمود موجود).
 *
 * ⚠️ **من غير `REFERENCES branches(id)` بقصد.** SQLite مابيسمحش بإضافة عمود
 *    بمفتاح أجنبي إلا لو الافتراضي `NULL`، وإحنا محتاجينه `NOT NULL DEFAULT 1`
 *    عشان الترحيل يبقى غير مدمّر. التكامل بيتفرض من حارس الملكية في
 *    `db/middleware.js` مش من قاعدة البيانات.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} table اسم الجدول — لازم يكون من فئة «ف» في
 *   docs/multi-branch-table-classification.md. **ممنوع** يتنادى على جدول من
 *   فئة «محلي» (زي `audit_log`) أو «إد» أو «مش».
 * @returns {boolean} true لو العمود اتضاف دلوقتي، false لو كان موجود أو الجدول مش موجود
 */
function addBranchColumn(db, table) {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) {
    throw new Error(`[DB] addBranchColumn: اسم جدول غير صالح «${table}»`);
  }

  const exists = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
  ).get(table);
  if (!exists) return false;

  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (cols.includes('branch_id')) return false;

  db.exec(`ALTER TABLE ${table} ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_branch ON ${table}(branch_id)`);
  return true;
}

/**
 * بيجهّز صفوف العدّادات لفرع جديد: بينسخ أنواع العدّادات من الفرع 1، بيحقن رمز
 * الفرع في البادئة، وبيبدأ العدّ من الصفر. **لازم تتنادى عند إنشاء أي فرع جديد**
 * وإلا الفرع هيفضل من غير عدّادات وأول فاتورة فيه هتفشل.
 *
 * البادئة: `SAL-` → `SAL-B02-` · `RP` → `RPB02`
 * (لو البادئة منتهية بشرطة بنحط الرمز جوّه الشرطات، غير كده بنلزقه في الآخر —
 * عشان الشكل يفضل مقروء في الحالتين.)
 *
 * ⚠️ **الفرع 1 مستثنى بقصد** — بيفضل ببادئته الأصلية عشان الترقيم المحاسبي
 *    القديم يكمّل والملصقات المطبوعة تفضل صالحة. راجع تعليق Migration 137.
 *
 * 🔴 الرمز مشتق من `id` (`B02`) **مش من `branches.code`** — نفس سبب
 *    `branchToken` في db.js: `code` نص بيكتبه المستخدم، ولو اتبنى عليه ترقيم
 *    يبقى فرعين بكودين شكلهم مختلف ممكن يدّوا نفس الأرقام بعد شيل الحروف.
 *    `code` = اسم للعرض بس. **لازم يفضل مطابق لـ`branchToken` في db.js.**
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} branchId
 * @returns {{invoice: number, barcode: number}} عدد الصفوف اللي اتعملت
 */
/**
 * فرع الجهاز، أو 1 لو `sync_control` لسه ماتعملش.
 * ⚠️ بلوك المخازن الافتراضية بيشتغل **قبل** Migration 135 اللي بتعمل
 * `sync_control`، فأي استعلام مباشر عليه من هناك بيرمي «no such table»
 * والـ`catch` المحيط بيبلعه وتضيع خطوات بعده بصمت.
 */
function currentBranchOrDefault(db) {
  try {
    const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return (r && r.branch_id) || 1;
  } catch (_) { return 1; }
}

/**
 * المخازن الافتراضية لفرع معيّن — **مصدر واحد** لمسارين:
 *   • الإقلاع (Migration 146) — بيزرع مخازن **فرع الجهاز**
 *   • `branches-add` — بيزرع مخازن **الفرع الجديد** ساعة إنشائه
 *
 * 🔑 الإنشاء من الفرع الرئيسي **مسموح**: حارس الملكية (M141) بيمنع
 *    UPDATE/DELETE على صف فرع تاني، لكن الـINSERT بـ`branch_id` صريح
 *    عدّي — وده اللي بيخلّي الفرع يبان كامل من أول لحظة بدل ما يستنى
 *    جهازه يفتح (اللي ممكن يكون مقفول لأيام).
 *
 * ⚠️ `branch_id` **صريح** مش متسايب للـtrigger: العمود افتراضيه 1
 *    وtrigger الختم `AFTER INSERT`، فالصف بيتقدّم بـ1 والاسم محجوز عند
 *    الفرع 1 → `UNIQUE(branch_id, name)` يرفض قبل ما الختم يتصحّح.
 */
function provisionBranchWarehouses(db, branchId) {
  const id = Number(branchId);
  if (!Number.isInteger(id) || id < 1) return 0;
  if (!hasBranchColumn(db, 'warehouses')) return 0;
  const DEFAULTS = [
    ['الأجهزة', 'devices', '📱', 'مخزن الموبايلات والأجهزة الإلكترونية', '#10b981', 'inventory.html', 0],
    ['الإكسسوارات', 'accessories', '🎧', 'مخزن إكسسوارات الموبايل', '#8b5cf6', 'warehouse-accessories.html', 0],
    ['قطع غيار الصيانة', 'repair_parts', '🔧', 'مخزن قطع غيار الصيانة', '#f59e0b', 'repairs.html', 0],
    ['الأصول الثابتة', 'fixed_assets', '🏛️', 'أثاث وعدة الشغل والأجهزة الثابتة', '#0ea5e9', 'inventory.html', 1],
  ];
  const ins = db.prepare(`INSERT OR IGNORE INTO warehouses
    (name, type, icon, description, color, target_page, is_storage_only, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const has = db.prepare('SELECT id FROM warehouses WHERE type = ? AND branch_id = ?');
  let made = 0;
  for (const d of DEFAULTS) if (!has.get(d[1], id)) made += ins.run(...d, id).changes;
  return made;
}

/** هل الجدول أخد `branch_id` لسه؟ (Migration 136 بتضيفه متأخر) */
function hasBranchColumn(db, table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'branch_id');
  } catch (_) { return false; }
}

function provisionBranchCounters(db, branchId) {
  const id = Number(branchId);
  if (!Number.isInteger(id) || id < 1) {
    throw new Error(`[DB] provisionBranchCounters: رقم فرع غير صالح «${branchId}»`);
  }
  if (id === 1) return { invoice: 0, barcode: 0 };

  const branch = db.prepare('SELECT id FROM branches WHERE id = ?').get(id);
  if (!branch) throw new Error(`[DB] provisionBranchCounters: الفرع ${id} مش موجود`);

  const code = `B${String(id).padStart(2, '0')}`;

  const brand = (p) => {
    const base = String(p == null ? '' : p);
    return base.endsWith('-') ? `${base}${code}-` : `${base}${code}`;
  };

  const out = { invoice: 0, barcode: 0 };

  const tx = db.transaction(() => {
    const invSrc = db.prepare('SELECT * FROM invoice_counters WHERE branch_id = 1').all();
    const insInv = db.prepare(`
      INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
      VALUES (?, ?, ?, 0, ?)
    `);
    for (const r of invSrc) {
      out.invoice += insInv.run(id, r.type, brand(r.prefix), r.padding || 6).changes;
    }

    const bcSrc = db.prepare('SELECT * FROM barcode_config WHERE branch_id = 1').all();
    const insBc = db.prepare(`
      INSERT OR IGNORE INTO barcode_config
        (branch_id, type, prefix, start_from, length, numeric_length, encoding,
         last_number, auto_generate, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `);
    for (const r of bcSrc) {
      out.barcode += insBc.run(
        id, r.type, brand(r.prefix), r.start_from, r.length, r.numeric_length,
        r.encoding, r.auto_generate, r.is_active
      ).changes;
    }
  });
  tx();

  return out;
}

// الجداول المملوكة للفرع (فئة «ف» — 52 جدول) —
// docs/multi-branch-table-classification.md. **مصدر واحد** بتستخدمه
// Migration 136 (إضافة العمود) و141 (ختم الملكية وحراستها)؛ لو اتفرقوا
// يبقى فيه جدول بعمود من غير حارس، أو حارس على جدول من غير عمود.
const BRANCH_OWNED_TABLES = [
  'devices', 'accessories', 'accessory_movements', 'repair_parts',
  'repair_parts_movements', 'warehouses', 'warehouse_items',
  'warehouse_movements', 'damaged_items', 'sales', 'sales_commissions',
  'repair_parts_pos_sales', 'purchase_returns', 'purchases',
  'purchase_invoices', 'purchase_invoice_items', 'payment_wallets',
  'safe_transactions', 'safe_transaction_edits', 'cash_ledger',
  'wallet_transactions', 'wallet_sms_transfers', 'money_transfers',
  'transfer_wallets', 'transfer_wallet_movements', 'repair_tickets',
  'repair_events', 'repair_status_history', 'repair_ticket_parts',
  'repair_payments', 'repair_invoices', 'repair_invoice_items',
  'repair_day_closings', 'repair_shift_closings', 'technician_commissions',
  'employees', 'employee_advances', 'employee_attendance',
  'attendance_sessions', 'employee_bonuses', 'employee_deductions',
  'employee_salaries', 'employee_salary_deductions', 'employee_targets',
  'employee_vacations', 'user_shifts', 'shift_closings', 'safe_month_closings', 'stocktakes',
  'stocktake_items', 'stocktake_adjustments', 'installment_plans', 'reminders',
  // شحنات التحويل يملكها الفرع المرسل، وإيصالات الاستلام يملكها المستلم —
  // كل طرف بيكتب في صفوفه بس، فالتعارض مستحيل (Migration 143).
  'warehouse_transfers', 'warehouse_transfer_receipts',
  // طلبات البضاعة بين الفروع: الطلب يملكه الطالب والرد يملكه المطلوب منه.
  'branch_item_requests', 'branch_item_request_replies',
  // العملاء ودفترهم — كل فرع عملاؤه لوحده (قرار صاحب المشروع).
  'clients', 'client_adjustments', 'loyalty_transactions',
  'installment_payments', 'installment_collections',
  'suppliers', 'supplier_transactions',
  // توزيع تحصيل الكشف على تذاكر الصيانة — بيمشي مع التذكرة والتحصيل (2026-11-01)
  'client_payment_allocations',
  // سجل «تغيير أسعار المخزون» للموقف المالي (2026-11-01)
  'inventory_cost_changes',
  // يومية التحويلات: تقفيلات الشفت وسطور محافظها (Migration 200 — db/transfer-closings.js)
  'transfer_shift_closings', 'transfer_shift_closing_lines',
];

// الجداول المشتركة «إضافة فقط»: أي فرع بيضيف، محدش بيعدّل، والرصيد مشتق.
// ده اللي بيخلّي عميل يشتري من فرع ويدفع في فرع تاني من غير أي تعارض.
// ⚠️ **قرار صاحب المشروع: كل فرع عملاؤه لوحده** (مش دفتر مشترك).
//    فالعملاء اتنقلوا لـ`BRANCH_OWNED_TABLES`، **ومعاهم دفترهم كله** — قيود
//    التسوية والنقاط والأقساط. لو العميل تبع فرع وقيوده مشتركة يبقى عندك
//    عميل عند فرع ورصيده متكوّن من حركات فروع مايشوفهاش.
//    والموردون كمان (نفس القرار) بدفترهم.
//    الوحيد اللي فضل مشترك: `device_blacklist` — IMEI مسروق **لازم** يتحظر
//    في كل الفروع، وده الاستثناء الوحيد اللي الفصل فيه بيبقى خطر مش ميزة.
const SHARED_APPEND_TABLES = [
  'device_blacklist',
];

// جداول الإدارة: HQ بيكتب والفروع بتاخد نسخة قراءة فقط.
// ⚠️ `users` و`user_permissions` **لازم** يوصلوا لكل فرع عشان الدخول يشتغل
//    أوفلاين — من غيرهم الفرع مايقدرش يسجّل دخول لو النت قاطع.
const HQ_OWNED_TABLES = [
  'users', 'user_permissions', 'partners', 'partner_transactions',
  'partner_profit_distributions', 'expense_categories',
  'safe_transaction_templates', 'bank_accounts',
];

// حجم نطاق المفاتيح لكل فرع، و**عدد النطاقات في الدورة الواحدة**.
//
// كل جهاز بيولّد مفاتيحه من نطاق (Block) بيملكه هو لوحده، وملكية النطاق
// بتتحدد بالباقي: `blockIndex % 100`. يعني الفرع 2 بيملك النطاقات
// 2, 102, 202, 302 … والفرع 1 بيملك 1, 101, 201 … **بالإضافة للنطاق 0**
// (المدى القديم [1, 10¹²) بتاع المحلات الشغالة قبل الفروع).
//
// ⚠️ الحد العملي هو `Number.MAX_SAFE_INTEGER` (9.007×10¹⁵) مش حد SQLite،
//    لأن المفاتيح بتعدي على JavaScript. يعني ~9007 نطاق، ÷100 = ~90 دورة
//    لكل فرع. الدورة بتتقدم **بس** لما مفاتيح جاية من فرع أعلى تلوّث العدّاد
//    المحلي، وده بيحصل مرة لكل فرع أعلى ويقف — فالـ90 أوسع من أي احتياج.
const BRANCH_ID_BLOCK = 1000000000000;
const BRANCH_BLOCK_MOD = 100;
const MAX_SAFE_ID = Number.MAX_SAFE_INTEGER;

/** الفرع اللي بيملك نطاق رقم كذا — النطاق 0 للفرع 1 (بيانات ما قبل الفروع) */
function blockOwner(blockIndex) {
  if (blockIndex === 0) return 1;
  return blockIndex % BRANCH_BLOCK_MOD;
}

/** هل المفتاح ده من صنع الفرع ده؟ */
function idBelongsToBranch(id, branchId) {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return false;
  return blockOwner(Math.floor(n / BRANCH_ID_BLOCK)) === Number(branchId);
}

/** بداية أول نطاق يملكه الفرع وأعلى من `base` */
function nextOwnedBlockStart(base, branchId) {
  const id = Number(branchId);
  let idx = Math.floor(Number(base) / BRANCH_ID_BLOCK) + 1;
  const wanted = id % BRANCH_BLOCK_MOD;
  const gap = ((wanted - (idx % BRANCH_BLOCK_MOD)) % BRANCH_BLOCK_MOD + BRANCH_BLOCK_MOD) % BRANCH_BLOCK_MOD;
  idx += gap;
  return idx * BRANCH_ID_BLOCK;
}

/** اسم المفتاح الأساسي — مش دايماً `id` */
function _pkOf(db, table) {
  try {
    const pks = db.prepare(`PRAGMA table_info(${table})`).all().filter(c => c.pk > 0);
    return pks.length === 1 ? pks[0].name : null;
  } catch (_) { return null; }
}

/**
 * 🔑 **الجهاز بيحجز نطاق مفاتيح يملكه قبل ما يولّد أي مفتاح جديد.**
 *
 * المشكلة اللي بيحلها (SYNC-012): `AUTOINCREMENT` في SQLite بيحسب المفتاح
 * التالي بـ`max(sqlite_sequence.seq, أكبر rowid في الجدول) + 1`. أول ما صف
 * جاي من فرع تاني بمفتاح أعلى ينزل في الجدول، الجهاز يبدأ يولّد **جوه نطاق
 * الفرع التاني**، وبعد شوية الاتنين بيولّدوا نفس المفتاح ويدهسوا بعض.
 *
 * تخفيض العدّاد **مالوش أي أثر** (متقاس بالتجربة: SQLite بياخد أكبر rowid
 * موجود). لكن **رفعه بيشتغل**. فبدل ما نحاول نرجّع الجهاز لنطاقه الأصلي،
 * بيحجز **النطاق التالي اللي يملكه** فوق كل المفاتيح الموجودة. الملكية
 * محسوبة بالباقي، فأي مفتاح بيتولّد بعد كده **مستحيل** يكون من نصيب فرع تاني.
 *
 * آمنة للتكرار: مابترجّعش عدّاد لورا أبداً، ومابتعملش حاجة طالما الجهاز
 * لسه بيولّد من نطاق يملكه.
 *
 * @returns {{seeded: number, tables: number, exhausted: string[]}}
 */
function claimIdBlocks(db, branchId, onlyTables) {
  const id = Number(branchId);
  if (!Number.isInteger(id) || id < 1) {
    throw new Error(`[DB] claimIdBlocks: رقم فرع غير صالح «${branchId}»`);
  }

  const tables = onlyTables && onlyTables.length
    ? [...onlyTables]
    : db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type='table' AND name NOT LIKE 'sqlite_%' AND sql LIKE '%AUTOINCREMENT%'
      `).all().map(r => r.name);

  let seeded = 0;
  const exhausted = [];

  const tx = db.transaction(() => {
    const getSeq = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?');
    const updSeq = db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?');
    const insSeq = db.prepare('INSERT INTO sqlite_sequence(name, seq) VALUES(?, ?)');

    for (const table of tables) {
      const pk = _pkOf(db, table);
      if (!pk) continue;

      let maxId = 0;
      try { maxId = Number(db.prepare(`SELECT COALESCE(MAX(${pk}), 0) AS m FROM ${table}`).get().m) || 0; }
      catch (_) { continue; }          // الجدول اتغيّر تحت رجلينا

      const row = getSeq.get(table);
      const base = Math.max(maxId, row ? Number(row.seq) || 0 : 0);

      // لسه بنولّد من نطاق بنملكه؟ مفيش حاجة تتعمل.
      if (base > 0 && idBelongsToBranch(base, id)) continue;
      // فرع 1 على قاعدة فاضية بيفضل في النطاق 0 (المدى القديم).
      if (base === 0 && id === 1) continue;

      const target = nextOwnedBlockStart(base, id);
      if (target >= MAX_SAFE_ID) { exhausted.push(table); continue; }

      if (row) updSeq.run(target, table);
      else insSeq.run(table, target);
      seeded++;
    }
  });
  tx();

  return { seeded, tables: tables.length, exhausted };
}

/**
 * بيحجز نطاق مفاتيح الجهاز عند الإقلاع وعند ربطه بفرع.
 * الاسم اتساب زي ما هو لأن مساراته متعددة في `db.js`.
 */
function seedBranchIdRanges(db, branchId) {
  const result = claimIdBlocks(db, branchId);
  if (result.exhausted.length) {
    console.error(
      `[DB] ⛔ نطاقات المفاتيح خلصت للفرع ${branchId} في: ${result.exhausted.join(', ')} — ` +
      `لازم تدخّل قبل أي كتابة جديدة`
    );
  }
  return { seeded: result.seeded, tables: result.tables };
}

// ═══════════════════════════════════════════════════════════════════
// 🔴 سجل فشل الترقية — كل ميجريشن ملفوفة بـ`try/catch` بتطبع وتكمل، فالقاعدة
//    كانت بتخلص الإقلاع «بنجاح» وهي **ناقصة ترقية** والمستخدم مش عارف
//    (اتمسك في UPG-003). الطباعة لوحدها مش كفاية: لازم المستدعي يعرف.
//    كل فشل بيتسجل هنا و`initDb` بترجّعه في `migrationFailures`.
// ═══════════════════════════════════════════════════════════════════
let _migrationFailures = [];

function resetMigrationFailures() { _migrationFailures = []; }

function recordMigrationFailure(label, err) {
  const message = err && err.message ? err.message : String(err);
  _migrationFailures.push({ step: String(label).replace(/^\[DB\]\s*/, '').replace(/:$/, ''), error: message });
  console.error(label, message);
}

/** نسخة من قائمة الفشل — فاضية = الترقية اكتملت */
function getMigrationFailures() { return _migrationFailures.slice(); }

function initSchema(dataPath, hashPassword) {
  resetMigrationFailures();
  if (!dataPath) {
    throw new Error('[DB] dataPath is required!');
  }

  let db;

  console.time('[DB] Total database initialization');
  console.log('[DB] Initializing database...');
  const dbPath = path.join(dataPath, 'elos.db');
  console.log('[DB] Database path:', dbPath);
  
  console.time('[DB] Database connection & schema');
  db = new Database(dbPath);
  
  // ⚡ تحسينات الأداء القصوى
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL'); // أسرع من FULL
  db.pragma('cache_size = -64000'); // 64MB cache
  db.pragma('temp_store = MEMORY'); // استخدام الذاكرة للـ temp
  db.pragma('mmap_size = 268435456'); // 256MB memory-mapped I/O for faster reads
  db.pragma('busy_timeout = 5000'); // انتظر حتى 5 ثوانٍ بدل رمي SQLITE_BUSY فوراً
                                    // (اتصال المزامنة/النسخ/الـ checkpoint قد يحجز الكتابة لحظياً)
  
  // ✅ إنشاء/التحقق من الـ schema
  db.exec(schema);
  console.timeEnd('[DB] Database connection & schema');

  // ═══════════════════════════════════════════════════════════════════
  // 🛡️ الترقيات كتابة **نظام** مش كتابة مستخدم — الحرّاس يسكتوا طولها
  // ───────────────────────────────────────────────────────────────────
  // حادثة (أغسطس 2026): جهاز مربوط بفرع، وصلته صفوف فروع تانية بالمزامنة،
  // وMigration 42 (بتظبّط short_code كل إقلاع) حاولت تعدّلها → حارس ملكية
  // الفروع (M141) رمى «هذا السجل يخص فرعاً آخر» → «الترقية ما اكتملتش» في
  // وش المستخدم مع كل تشغيلة. `applying = 1` بيسكّت حارس الملكية وصندوق
  // الصادر طول الترقيات — وده صح مبدئياً كمان: كل جهاز بيشغّل نفس الترقية
  // على نسخته، فقيود الإصلاح ماتتزامنش أصلاً (وإلا تتطبّق مرتين).
  // بيترجّع لصفر قبل نهاية الدالة؛ ولو العملية وقعت في النص، الإقلاع الجاي
  // بيعيد الضبط والتصفير — بيصحّح نفسه.
  // (قاعدة جديدة: sync_control لسه متعملش — المحاولة بتتبلع، ومفيش حرّاس
  //  وقتها أصلاً. M135 بترفع الفلاج بنفسها أول ما تعمل الصف.)
  //
  // 🔴 **كشف «الفلاج عالق من تشغيلة سابقة» هنا وبس** — قبل ما نرفعه إحنا.
  //    الفلاج متخزّن في جدول، فلو البرنامج مات في نص دورة مزامنة بيفضل
  //    مرفوع بعد إعادة التشغيل: كل صف جديد بياخد `branch_id = 1` بدل فرع
  //    الجهاز، وولا تغيير بيدخل صندوق الصادر — عطل صامت مزدوج (اتكشف من
  //    قاعدة حقيقية: دفعة صيانة 500 ج مختومة «فرع 1» وتذكرتها بتاعة فرع 2).
  //    الإقلاع نقطة آمنة بالتعريف (مفيش دورة تطبيق شغالة)، فبنحذّر ونكمّل —
  //    النافذة بتتفتح على طول وبتتقفل آخر الدالة، فالتصفير بيحصل تلقائياً.
  //    الكشف كان جوّه M135، بس هناك النافذة بتبقى مفتوحة أصلاً (= 1 دايماً)
  //    فكان التحذير بيطلع كل إقلاع وM135 كانت بتقفل النافذة على 136–167.
  try {
    const stuck = db.prepare('SELECT applying FROM sync_control WHERE id = 1').get();
    if (stuck && Number(stuck.applying) === 1) {
      console.warn(
        '[DB] ⚠️ `applying` كان مرفوع من تشغيلة سابقة (البرنامج اتقفل في نص مزامنة) — هيتصفّر بعد الترقيات. ' +
        'الصفوف اللي اتكتبت في الفترة دي ممكن تكون مختومة على الفرع الغلط أو ما دخلتش المزامنة.'
      );
    }
  } catch (_) { /* قاعدة جديدة: الجدول لسه متعملش */ }
  try { db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run(); } catch (_) {}

  // ═══════════════════════════════════════════════════════════════════
  // 🔒 HIDE DATA FOLDER - إخفاء مجلد البيانات
  // ═══════════════════════════════════════════════════════════════════
  try {
    // إخفاء المجلد (Hidden + System) — ويندوز بس
    if (require('../main/platform').hideFolder(dataPath)) console.log(`[DB] 🔒 Data folder hidden: ${dataPath}`);
  } catch (hideErr) {
    console.warn('[DB] Could not hide data folder:', hideErr.message);
  }

  // DATABASE MIGRATIONS
  // ═══════════════════════════════════════════════════════════════════
  // These migrations ensure backward compatibility with older databases
  // by adding missing columns and updating constraints as needed.
  
  // ⚠️ تشغيل الـ migrations في كل الحالات لضمان وجود كل الـ columns
  console.log('[DB] 🔄 Running migrations to ensure complete schema...');
  
  console.time('[DB] All migrations');
  
  // ===== Migration 1: Add missing columns to devices table =====
  console.time('[DB] Migration 1');
  
  try {
    const cols = db.prepare("PRAGMA table_info(devices)").all();
    const colNames = cols.map(c => c.name);
    const migrations = [];

    if (!colNames.includes('battery_health')) {
      migrations.push("ALTER TABLE devices ADD COLUMN battery_health INTEGER");
    }
    if (!colNames.includes('has_box')) {
      migrations.push("ALTER TABLE devices ADD COLUMN has_box INTEGER NOT NULL DEFAULT 0");
    }
    if (!colNames.includes('source')) {
      migrations.push("ALTER TABLE devices ADD COLUMN source TEXT");
    }
    if (!colNames.includes('color')) {
      migrations.push("ALTER TABLE devices ADD COLUMN color TEXT");
    }
    if (!colNames.includes('notes')) {
      migrations.push("ALTER TABLE devices ADD COLUMN notes TEXT");
    }
    if (!colNames.includes('created_at')) {
      migrations.push("ALTER TABLE devices ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))");
    }
    if (!colNames.includes('updated_at')) {
      migrations.push("ALTER TABLE devices ADD COLUMN updated_at TEXT");
    }

    if (migrations.length > 0) {
      // ✅ استخدام transaction للسرعة
      const migTrans = db.transaction(() => {
        for (const sql of migrations) {
          db.prepare(sql).run();
        }
      });
      migTrans();
      console.log('[DB] ✅ Migration 1: Added', migrations.length, 'columns to devices table');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 1 error (devices columns):', e);
  }
  console.timeEnd('[DB] Migration 1');

  // ===== Migration 2: Add payment_method to sales table =====
  try {
    const salesCols = db.prepare("PRAGMA table_info(sales)").all();
    const salesColNames = salesCols.map(c => c.name);
    
    if (!salesColNames.includes('payment_method')) {
      console.log('[DB] Migration 2: Adding payment_method column to sales...');
      db.prepare("ALTER TABLE sales ADD COLUMN payment_method TEXT DEFAULT 'cash'").run();
      console.log('[DB] Migration 2: payment_method column added successfully');
    }

    // إضافة عمود payment_methods لحفظ تفاصيل الدفع المقسم (JSON)
    if (!salesColNames.includes('payment_methods')) {
      console.log('[DB] Migration 2.1: Adding payment_methods column to sales...');
      db.prepare("ALTER TABLE sales ADD COLUMN payment_methods TEXT").run();
      console.log('[DB] Migration 2.1: payment_methods column added successfully');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 2 error (sales payment_method):', e);
  }

  // ===== Migration 2.2: Add payment_methods to accessory_movements & repair_parts_pos_sales =====
  try {
    const amCols = db.prepare("PRAGMA table_info(accessory_movements)").all().map(c => c.name);
    if (!amCols.includes('payment_methods')) {
      console.log('[DB] Migration 2.2: Adding payment_methods column to accessory_movements...');
      db.prepare("ALTER TABLE accessory_movements ADD COLUMN payment_methods TEXT").run();
      console.log('[DB] Migration 2.2: payment_methods column added to accessory_movements');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 2.2 error (accessory_movements payment_methods):', e);
  }
  try {
    // ⚠️ الميجريشن دي بترتيبها **قبل** Migration 47 اللي بتنشئ الجدول أصلاً، يعني
    //    على أي قاعدة جديدة الجدول لسه مش موجود وقت تنفيذها فالـALTER كان بيرمي
    //    "no such table" ويتسجل كخطأ ميجريشن في كل تهيئة (وبوابة Go/No-Go بتعتبر
    //    أي خطأ ميجريشن مانع اعتماد). الجدول لما بيتعمل في M47 بيتعمل بالأعمدة
    //    دي كلها، فالتخطي هنا سليم ومش بيسيب عمود ناقص.
    //    ⛔ ممنوع `return` هنا — إحنا جوه `initSchema` نفسها، والخروج بيوقف
    //       باقي الـschema والميجريشنز كلها.
    const rpTableExists = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'repair_parts_pos_sales'"
    ).get();
    if (!rpTableExists) {
      console.log('[DB] Migration 2.2: repair_parts_pos_sales not created yet — handled by Migration 47');
    } else {
      const rpCols = db.prepare("PRAGMA table_info(repair_parts_pos_sales)").all().map(c => c.name);
      if (!rpCols.includes('payment_methods')) {
        db.prepare("ALTER TABLE repair_parts_pos_sales ADD COLUMN payment_methods TEXT").run();
        console.log('[DB] Migration 2.2: payment_methods column added to repair_parts_pos_sales');
      }
      if (!rpCols.includes('discount')) {
        db.prepare("ALTER TABLE repair_parts_pos_sales ADD COLUMN discount REAL NOT NULL DEFAULT 0").run();
        console.log('[DB] Migration 2.2: discount column added to repair_parts_pos_sales');
      }
      if (!rpCols.includes('extra_fees')) {
        db.prepare("ALTER TABLE repair_parts_pos_sales ADD COLUMN extra_fees REAL NOT NULL DEFAULT 0").run();
        console.log('[DB] Migration 2.2: extra_fees column added to repair_parts_pos_sales');
      }
      if (!rpCols.includes('status')) {
        db.prepare("ALTER TABLE repair_parts_pos_sales ADD COLUMN status TEXT DEFAULT 'completed'").run();
        console.log('[DB] Migration 2.2: status column added to repair_parts_pos_sales');
      }
      if (!rpCols.includes('user_id')) {
        db.prepare("ALTER TABLE repair_parts_pos_sales ADD COLUMN user_id INTEGER").run();
        console.log('[DB] Migration 2.2: user_id column added to repair_parts_pos_sales');
      }
      if (!rpCols.includes('username')) {
        db.prepare("ALTER TABLE repair_parts_pos_sales ADD COLUMN username TEXT").run();
        console.log('[DB] Migration 2.2: username column added to repair_parts_pos_sales');
      }
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 2.2 error (repair_parts_pos_sales):', e);
  }

  // ===== Migration 2.5: Update last_login for existing users =====
  try {
    const usersWithoutLogin = db.prepare("SELECT COUNT(*) as count FROM users WHERE last_login IS NULL").get();
    
    if (usersWithoutLogin.count > 0) {
      console.log(`[DB] Migration 2.5: Updating last_login for ${usersWithoutLogin.count} users...`);
      db.prepare("UPDATE users SET last_login = created_at WHERE last_login IS NULL").run();
      console.log('[DB] Migration 2.5: last_login updated successfully');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 2.5 error (users last_login):', e);
  }

  // ===== Migration 3: Update type CHECK constraint to support more brands =====
  try {
    const tableSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='devices'").get();
    // Check if constraint needs updating (looking for the old constraint pattern)
    if (tableSchema && tableSchema.sql && tableSchema.sql.includes("IN ('iPhone','Android')") && !tableSchema.sql.includes("'Samsung'")) {
      console.log('[DB] Updating type constraint to support more device brands...');
      
      db.exec(`
        -- Create new table with updated constraint
        CREATE TABLE IF NOT EXISTS devices_new(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL,
          model TEXT NOT NULL,
          storage TEXT,
          condition TEXT CHECK(condition IN ('new','like_new','used','faulty')) NOT NULL DEFAULT 'used',
          color TEXT,
          imei1 TEXT,
          imei2 TEXT,
          purchase_cost REAL NOT NULL DEFAULT 0,
          expected_price REAL NOT NULL DEFAULT 0,
          ntra_tax REAL NOT NULL DEFAULT 0,
          status TEXT CHECK(status IN ('in_stock','sold','reserved','returned','scrapped','archived')) NOT NULL DEFAULT 'in_stock',
          battery_health INTEGER,
          has_box INTEGER NOT NULL DEFAULT 0,
          source TEXT,
          notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          updated_at TEXT
        );
        
        -- Copy data from old table
        INSERT INTO devices_new(id, type, model, storage, condition, color, imei1, imei2, purchase_cost, expected_price, status, battery_health, has_box, source, notes, created_at, updated_at)
        SELECT id, type, model, storage, condition, color, imei1, imei2, purchase_cost, expected_price, status, battery_health, has_box, source, notes, created_at, updated_at
        FROM devices;
        
        -- Drop old table
        DROP TABLE devices;
        
        -- Rename new table
        ALTER TABLE devices_new RENAME TO devices;
      `);
      
      console.log('[DB] Type constraint updated successfully!');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 3 error (type constraint):', e);
  }

  // ===== Migration 4: Add ntra_tax and purchase_date columns =====
  try {
    const cols = db.prepare("PRAGMA table_info(devices)").all();
    const colNames = cols.map(c => c.name);
    if (!colNames.includes('ntra_tax')) {
      console.log('[DB] Migration 4: Adding ntra_tax column...');
      db.exec("ALTER TABLE devices ADD COLUMN ntra_tax REAL NOT NULL DEFAULT 0");
    }
    
    // Add purchase_date if missing
    if (!colNames.includes('purchase_date')) {
      console.log('[DB] Migration 4: Adding purchase_date column...');
      db.exec("ALTER TABLE devices ADD COLUMN purchase_date TEXT DEFAULT (datetime('now', 'localtime'))");
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 4 error (ntra_tax, purchase_date):', e);
  }


// ═══════════════════════════════════════════════════════════════════
// CLEANUP: Legacy devices_old table and related objects
// ═══════════════════════════════════════════════════════════════════
// This cleanup removes any leftover objects from previous migrations
// that still reference the old devices_old table (views, indexes, etc)
try {
  const badObjects = db.prepare(`
    SELECT name, type FROM sqlite_master
    WHERE sql LIKE '%devices_old%'
  `).all();

  for (const obj of badObjects) {
    console.log('[DB] Dropping legacy object referencing devices_old:', obj.type, obj.name);
    const ddl = `DROP ${obj.type.toUpperCase()} IF EXISTS "${obj.name}"`;
    db.exec(ddl);
  }

  db.exec('DROP TABLE IF EXISTS devices_old');
  console.log('[DB] devices_old cleanup completed');
} catch (cleanupErr) {
  console.warn('[DB] devices_old cleanup warning:', cleanupErr.message || cleanupErr);
}

// ===== Migration 4: Rename password column to password_hash with hashing =====
try {
  const usersCols = db.prepare("PRAGMA table_info(users)").all();
  const usersColNames = usersCols.map(c => c.name);
  
  if (usersColNames.includes('password') && !usersColNames.includes('password_hash')) {
    console.log('[DB] Migration 4: Migrating password to password_hash with hashing...');
    
    // حذف users_new لو موجود من محاولة سابقة
    try {
      db.exec(`DROP TABLE IF EXISTS users_new`);
    } catch (e) {
      console.warn('[DB] Could not drop users_new:', e.message);
    }
    
    // إنشاء جدول جديد بالـ schema الصحيح
    db.exec(`
      CREATE TABLE users_new(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        display_name TEXT,
        role TEXT CHECK(role IN ('admin','cashier','viewer')) NOT NULL DEFAULT 'cashier',
        is_active INTEGER NOT NULL DEFAULT 1,
        last_login TEXT,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT
      );
    `);
    
    // نقل وتشفير البيانات
    const users = db.prepare("SELECT * FROM users").all();
    for (const user of users) {
      let passwordHash;
      
      // إذا كان password يحتوي على ":" فهو مشفر بالفعل
      if (user.password && user.password.includes(':')) {
        passwordHash = user.password;
        console.log(`[DB] ✅ User ${user.username}: password already hashed`);
      } else if (user.password) {
        // تشفير كلمات المرور النصية
        passwordHash = hashPassword(user.password);
        console.log(`[DB] ✅ User ${user.username}: password hashed`);
      } else {
        // إذا لم يكن هناك password، نضع hash للقيمة الافتراضية
        passwordHash = hashPassword('admin123');
        console.log(`[DB] ⚠️ User ${user.username}: no password, using default`);
      }
      
      db.prepare(`
        INSERT INTO users_new 
        (id, username, password_hash, display_name, role, is_active, 
         last_login, failed_attempts, locked_until, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        user.id, user.username, passwordHash, user.display_name, user.role, 
        user.is_active, user.last_login, user.failed_attempts, 
        user.locked_until, user.created_at, user.updated_at
      );
    }
    
    // حذف الجدول القديم وإعادة تسمية
    db.exec(`
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
    
    console.log('[DB] Migration 4: password migrated to password_hash successfully');
  } else if (usersColNames.includes('password_hash')) {
    console.log('[DB] Migration 4: password_hash column already exists, skipping...');
  }

  // ✅ إضافة updated_at لو مش موجود (إعادة قراءة الأعمدة بعد الـ migration)
  const usersColsAfter = db.prepare("PRAGMA table_info(users)").all();
  const usersColNamesAfter = usersColsAfter.map(c => c.name);

  if (!usersColNamesAfter.includes('updated_at')) {
    console.log('[DB] Migration 4b: Adding updated_at to users...');
    db.prepare("ALTER TABLE users ADD COLUMN updated_at TEXT").run();
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 4 error (users password_hash):', e);
  recordMigrationFailure('[DB] Migration 4 stack:', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 5: إضافة warehouse_id, code, condition للـ accessories
// ═════════════════════════════════════════════════════════════════
try {
  const accessoriesCols = db.prepare("PRAGMA table_info(accessories)").all();
  const accessoriesColNames = accessoriesCols.map(c => c.name);
  
  if (!accessoriesColNames.includes('warehouse_id')) {
    console.log('[DB] Migration 5: Adding warehouse_id to accessories...');
    db.prepare("ALTER TABLE accessories ADD COLUMN warehouse_id INTEGER").run();
  }
  
  if (!accessoriesColNames.includes('code')) {
    console.log('[DB] Migration 5: Adding code to accessories...');
    db.prepare("ALTER TABLE accessories ADD COLUMN code TEXT").run();
  }
  
  if (!accessoriesColNames.includes('condition')) {
    console.log('[DB] Migration 5: Adding condition to accessories...');
    db.prepare("ALTER TABLE accessories ADD COLUMN condition TEXT DEFAULT 'جديد'").run();
  }
  
  if (!accessoriesColNames.includes('sale_price')) {
    console.log('[DB] Migration 5: Adding sale_price to accessories...');
    db.prepare("ALTER TABLE accessories ADD COLUMN sale_price REAL DEFAULT 0").run();
  }
  
  console.log('[DB] ✅ Migration 5: accessories table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 5 error (accessories):', e);
  recordMigrationFailure('[DB] Migration 5 stack:', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 6: إضافة warehouse_id, quantity, sale_price للـ devices
// ═════════════════════════════════════════════════════════════════
try {
  const devicesCols = db.prepare("PRAGMA table_info(devices)").all();
  const devicesColNames = devicesCols.map(c => c.name);
  
  if (!devicesColNames.includes('warehouse_id')) {
    console.log('[DB] Migration 6: Adding warehouse_id to devices...');
    db.prepare("ALTER TABLE devices ADD COLUMN warehouse_id INTEGER").run();
  }
  
  if (!devicesColNames.includes('quantity')) {
    console.log('[DB] Migration 6: Adding quantity to devices...');
    db.prepare("ALTER TABLE devices ADD COLUMN quantity INTEGER DEFAULT 1").run();
  }
  
  if (!devicesColNames.includes('sale_price')) {
    console.log('[DB] Migration 6: Adding sale_price to devices...');
    db.prepare("ALTER TABLE devices ADD COLUMN sale_price REAL DEFAULT 0").run();
  }
  
  console.log('[DB] ✅ Migration 6: devices table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 6 error (devices):', e);
  recordMigrationFailure('[DB] Migration 6 stack:', e);
}

// Migration 7: إضافة حقول تفاصيل الجهاز للـ purchases
try {
  const purchasesCols = db.prepare("PRAGMA table_info(purchases)").all();
  const purchasesColNames = purchasesCols.map(c => c.name);
  
  if (!purchasesColNames.includes('device_type')) {
    console.log('[DB] Migration 7: Adding device details columns to purchases...');
    db.prepare("ALTER TABLE purchases ADD COLUMN device_type TEXT").run();
  }
  if (!purchasesColNames.includes('device_model')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN device_model TEXT").run();
  }
  if (!purchasesColNames.includes('device_color')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN device_color TEXT").run();
  }
  if (!purchasesColNames.includes('device_storage')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN device_storage TEXT").run();
  }
  if (!purchasesColNames.includes('device_condition')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN device_condition TEXT").run();
  }
  if (!purchasesColNames.includes('imei1')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN imei1 TEXT").run();
  }
  if (!purchasesColNames.includes('imei2')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN imei2 TEXT").run();
  }
  if (!purchasesColNames.includes('battery_health')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN battery_health TEXT").run();
  }
  if (!purchasesColNames.includes('has_box')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN has_box TEXT").run();
  }
  if (!purchasesColNames.includes('ntra_tax')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN ntra_tax REAL DEFAULT 0").run();
  }
  if (!purchasesColNames.includes('expected_price')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN expected_price REAL DEFAULT 0").run();
  }
  if (!purchasesColNames.includes('purchase_type')) {
    db.prepare("ALTER TABLE purchases ADD COLUMN purchase_type TEXT DEFAULT 'quick'").run();
  }
  
  console.log('[DB] ✅ Migration 7: purchases table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 7 error (purchases):', e);
}

// ═══════════════════════════════════════════════════════════════════
// MIGRATION 8: إضافة أعمدة الدفع لجدول accessory_movements
// ═══════════════════════════════════════════════════════════════════
try {
  const accMovCols = db.prepare("PRAGMA table_info(accessory_movements)").all();
  const accMovColNames = accMovCols.map(c => c.name);
  
  if (!accMovColNames.includes('paid_amount')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN paid_amount REAL DEFAULT 0").run();
    console.log('[DB] ✅ Added paid_amount column to accessory_movements');
  }
  if (!accMovColNames.includes('payment_method')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN payment_method TEXT DEFAULT 'cash'").run();
    console.log('[DB] ✅ Added payment_method column to accessory_movements');
  }
  if (!accMovColNames.includes('status')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN status TEXT DEFAULT 'completed'").run();
    console.log('[DB] ✅ Added status column to accessory_movements');
  }
  if (!accMovColNames.includes('return_reason')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN return_reason TEXT").run();
    console.log('[DB] ✅ Added return_reason column to accessory_movements');
  }
  if (!accMovColNames.includes('refund_amount')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN refund_amount REAL DEFAULT 0").run();
    console.log('[DB] ✅ Added refund_amount column to accessory_movements');
  }
  if (!accMovColNames.includes('returned_at')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN returned_at TEXT").run();
    console.log('[DB] ✅ Added returned_at column to accessory_movements');
  }

  console.log('[DB] ✅ Migration 8: accessory_movements table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 8 error (accessory_movements):', e);
}

// ═══════════════════════════════════════════════════════════════════
// MIGRATION 8.5: إضافة invoice_number لربط المبيعات بفاتورة موحدة
// ═══════════════════════════════════════════════════════════════════
try {
  // Add invoice_number to sales table
  const salesCols = db.prepare("PRAGMA table_info(sales)").all();
  const salesColNames = salesCols.map(c => c.name);

  if (!salesColNames.includes('invoice_number')) {
    db.prepare("ALTER TABLE sales ADD COLUMN invoice_number TEXT").run();
    console.log('[DB] ✅ Added invoice_number column to sales');
  }

  // Add invoice_number to accessory_movements table
  const accMovCols2 = db.prepare("PRAGMA table_info(accessory_movements)").all();
  const accMovColNames2 = accMovCols2.map(c => c.name);

  if (!accMovColNames2.includes('invoice_number')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN invoice_number TEXT").run();
    console.log('[DB] ✅ Added invoice_number column to accessory_movements');
  }

  // Create index for faster invoice lookups
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sales_invoice_number ON sales(invoice_number);
    CREATE INDEX IF NOT EXISTS idx_accessory_movements_invoice_number ON accessory_movements(invoice_number);
  `);

  console.log('[DB] ✅ Migration 8.5: invoice_number columns added successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 8.5 error (invoice_number):', e);
}

// ═══════════════════════════════════════════════════════════════════
// MIGRATION 8.6: إضافة أعمدة اسم العميل لجدول حركات الإكسسوارات
// ═══════════════════════════════════════════════════════════════════
try {
  const accMovCols3 = db.prepare("PRAGMA table_info(accessory_movements)").all();
  const accMovColNames3 = accMovCols3.map(c => c.name);

  if (!accMovColNames3.includes('client_name')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN client_name TEXT").run();
    console.log('[DB] ✅ Added client_name column to accessory_movements');
  }
  if (!accMovColNames3.includes('client_phone')) {
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN client_phone TEXT").run();
    console.log('[DB] ✅ Added client_phone column to accessory_movements');
  }

  console.log('[DB] ✅ Migration 8.6: client_name/phone columns added to accessory_movements');
} catch (e) {
  recordMigrationFailure('[DB] Migration 8.6 error:', e);
}

// ═══════════════════════════════════════════════════════════════════
// MIGRATION 9: إضافة أعمدة الدفع لجدول purchase_invoices
// ═══════════════════════════════════════════════════════════════════
try {
  const invCols = db.prepare("PRAGMA table_info(purchase_invoices)").all();
  const invColNames = invCols.map(c => c.name);

  if (!invColNames.includes('invoice_date')) {
    db.prepare("ALTER TABLE purchase_invoices ADD COLUMN invoice_date TEXT DEFAULT (date('now'))").run();
    console.log('[DB] ✅ Added invoice_date column to purchase_invoices');
  }
  if (!invColNames.includes('paid_amount')) {
    db.prepare("ALTER TABLE purchase_invoices ADD COLUMN paid_amount REAL DEFAULT 0").run();
    console.log('[DB] ✅ Added paid_amount column to purchase_invoices');
  }
  if (!invColNames.includes('payment_method')) {
    db.prepare("ALTER TABLE purchase_invoices ADD COLUMN payment_method TEXT DEFAULT 'cash'").run();
    console.log('[DB] ✅ Added payment_method column to purchase_invoices');
  }

  console.log('[DB] ✅ Migration 9: purchase_invoices table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 9 error (purchase_invoices):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 10: إضافة الحقول الجديدة لجدول الشركاء (partners)
// ═════════════════════════════════════════════════════════════════
try {
  const partnersCols = db.prepare("PRAGMA table_info(partners)").all();
  const partnersColNames = partnersCols.map(c => c.name);
  
  if (!partnersColNames.includes('partnership_type')) {
    console.log('[DB] Migration 10: Adding partnership_type to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN partnership_type TEXT DEFAULT 'both'").run();
  }
  
  if (!partnersColNames.includes('profit_share_devices')) {
    console.log('[DB] Migration 10: Adding profit_share_devices to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN profit_share_devices REAL NOT NULL DEFAULT 0").run();
  }
  
  if (!partnersColNames.includes('profit_share_accessories')) {
    console.log('[DB] Migration 10: Adding profit_share_accessories to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN profit_share_accessories REAL NOT NULL DEFAULT 0").run();
  }
  
  if (!partnersColNames.includes('agreement_start_date')) {
    console.log('[DB] Migration 10: Adding agreement_start_date to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN agreement_start_date TEXT").run();
  }
  
  if (!partnersColNames.includes('agreement_end_date')) {
    console.log('[DB] Migration 10: Adding agreement_end_date to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN agreement_end_date TEXT").run();
  }
  
  if (!partnersColNames.includes('agreement_terms')) {
    console.log('[DB] Migration 10: Adding agreement_terms to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN agreement_terms TEXT").run();
  }
  
  if (!partnersColNames.includes('status')) {
    console.log('[DB] Migration 10: Adding status to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN status TEXT DEFAULT 'active'").run();
  }
  
  // Add index for status after column is added
  try {
    db.exec("CREATE INDEX IF NOT EXISTS idx_partners_status ON partners(status)");
  } catch (e) { /* Index might already exist */ }
  
  console.log('[DB] ✅ Migration 10: partners table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 10 error (partners):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 11: إضافة حقل distribution_id لجدول partner_transactions
// ═════════════════════════════════════════════════════════════════
try {
  const transCols = db.prepare("PRAGMA table_info(partner_transactions)").all();
  const transColNames = transCols.map(c => c.name);
  
  if (!transColNames.includes('distribution_id')) {
    console.log('[DB] Migration 11: Adding distribution_id to partner_transactions...');
    db.prepare("ALTER TABLE partner_transactions ADD COLUMN distribution_id INTEGER").run();
  }
  
  console.log('[DB] ✅ Migration 11: partner_transactions table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 11 error (partner_transactions):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 12: إنشاء جدول توزيعات أرباح الشركاء
// ═════════════════════════════════════════════════════════════════
try {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='partner_profit_distributions'").get();
  
  if (!tableExists) {
    console.log('[DB] Migration 12: Creating partner_profit_distributions table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS partner_profit_distributions(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        partner_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        devices_sales_count INTEGER NOT NULL DEFAULT 0,
        devices_profit REAL NOT NULL DEFAULT 0,
        accessories_sales_count INTEGER NOT NULL DEFAULT 0,
        accessories_profit REAL NOT NULL DEFAULT 0,
        partner_devices_share REAL NOT NULL DEFAULT 0,
        partner_accessories_share REAL NOT NULL DEFAULT 0,
        total_share REAL NOT NULL DEFAULT 0,
        status TEXT CHECK(status IN ('pending','paid','cancelled')) DEFAULT 'pending',
        paid_at TEXT,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(partner_id) REFERENCES partners(id),
        UNIQUE(partner_id, month)
      );
      CREATE INDEX IF NOT EXISTS idx_partner_distributions_partner ON partner_profit_distributions(partner_id);
      CREATE INDEX IF NOT EXISTS idx_partner_distributions_month ON partner_profit_distributions(month);
      CREATE INDEX IF NOT EXISTS idx_partner_distributions_status ON partner_profit_distributions(status);
    `);
    console.log('[DB] ✅ Created partner_profit_distributions table');
  }
  
  console.log('[DB] ✅ Migration 12: partner_profit_distributions ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 12 error (partner_profit_distributions):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration: شركاء قطع الغيار والصيانة (profit_share_repair_parts, profit_share_repairs)
// ═════════════════════════════════════════════════════════════════
try {
  const partnersCols = db.prepare("PRAGMA table_info(partners)").all().map(c => c.name);
  if (!partnersCols.includes('profit_share_repair_parts')) {
    console.log('[DB] Migration: Adding profit_share_repair_parts to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN profit_share_repair_parts REAL NOT NULL DEFAULT 0").run();
  }
  if (!partnersCols.includes('profit_share_repairs')) {
    console.log('[DB] Migration: Adding profit_share_repairs to partners...');
    db.prepare("ALTER TABLE partners ADD COLUMN profit_share_repairs REAL NOT NULL DEFAULT 0").run();
  }

  // Expand partnership_type CHECK: recreate table to allow 'repair_parts','repairs'
  const tableInfo = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='partners'").get();
  if (tableInfo && tableInfo.sql && !tableInfo.sql.includes("'repair_parts'")) {
    console.log('[DB] Migration: Recreating partners table with expanded partnership_type...');
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`
      CREATE TABLE partners_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        share_percentage REAL NOT NULL DEFAULT 0,
        partnership_type TEXT CHECK(partnership_type IN ('devices','accessories','both','repair_parts','repairs','all')) DEFAULT 'both',
        profit_share_devices REAL NOT NULL DEFAULT 0,
        profit_share_accessories REAL NOT NULL DEFAULT 0,
        profit_share_repair_parts REAL NOT NULL DEFAULT 0,
        profit_share_repairs REAL NOT NULL DEFAULT 0,
        investment_amount REAL NOT NULL DEFAULT 0,
        total_withdrawals REAL NOT NULL DEFAULT 0,
        status TEXT CHECK(status IN ('active','paused','ended')) DEFAULT 'active',
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        agreement_start_date TEXT,
        agreement_end_date TEXT,
        agreement_terms TEXT
      )
    `);
    const hasNewCols = partnersCols.includes('profit_share_repair_parts');
    if (hasNewCols) {
      db.exec(`
        INSERT INTO partners_new (id, name, phone, email, share_percentage, partnership_type,
          profit_share_devices, profit_share_accessories, profit_share_repair_parts, profit_share_repairs,
          investment_amount, total_withdrawals, status, notes, created_at,
          agreement_start_date, agreement_end_date, agreement_terms)
        SELECT id, name, phone, email, share_percentage, partnership_type,
          profit_share_devices, profit_share_accessories,
          COALESCE(profit_share_repair_parts, 0), COALESCE(profit_share_repairs, 0),
          investment_amount, total_withdrawals, status, notes, created_at,
          agreement_start_date, agreement_end_date, agreement_terms
        FROM partners
      `);
    } else {
      db.exec(`
        INSERT INTO partners_new (id, name, phone, email, share_percentage, partnership_type,
          profit_share_devices, profit_share_accessories, profit_share_repair_parts, profit_share_repairs,
          investment_amount, total_withdrawals, status, notes, created_at,
          agreement_start_date, agreement_end_date, agreement_terms)
        SELECT id, name, phone, email, share_percentage, partnership_type,
          profit_share_devices, profit_share_accessories, 0, 0,
          investment_amount, total_withdrawals, status, notes, created_at,
          agreement_start_date, agreement_end_date, agreement_terms
        FROM partners
      `);
    }
    db.exec("DROP TABLE partners");
    db.exec("ALTER TABLE partners_new RENAME TO partners");
    db.exec("CREATE INDEX IF NOT EXISTS idx_partners_name ON partners(name)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_partners_status ON partners(status)");
    db.exec("PRAGMA foreign_keys = ON");
    console.log('[DB] ✅ Partners table recreated with repair_parts/repairs support');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration error (partners repair_parts/repairs):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration: partner_profit_distributions — أعمدة قطع الغيار والصيانة
// ═════════════════════════════════════════════════════════════════
try {
  const distCols = db.prepare("PRAGMA table_info(partner_profit_distributions)").all().map(c => c.name);
  const addCol = (name, def) => {
    if (!distCols.includes(name)) {
      db.prepare(`ALTER TABLE partner_profit_distributions ADD COLUMN ${name} ${def}`).run();
      console.log('[DB] Added column partner_profit_distributions.' + name);
    }
  };
  addCol('repair_parts_sales_count', 'INTEGER NOT NULL DEFAULT 0');
  addCol('repair_parts_profit', 'REAL NOT NULL DEFAULT 0');
  addCol('repairs_count', 'INTEGER NOT NULL DEFAULT 0');
  addCol('repairs_profit', 'REAL NOT NULL DEFAULT 0');
  addCol('partner_repair_parts_share', 'REAL NOT NULL DEFAULT 0');
  addCol('partner_repairs_share', 'REAL NOT NULL DEFAULT 0');
} catch (e) {
  recordMigrationFailure('[DB] Migration error (partner_profit_distributions columns):', e);
}

// ═════════════════════════════════════════════════════════════════
// تصحيح مرة واحدة: فواتير توريد إكسسوارات المُسجّلة بالخطأ كمشتريات قطع صيانة
// ═════════════════════════════════════════════════════════════════
try {
  const fixResult = db.prepare(`
    UPDATE safe_transactions
    SET category = 'مشتريات إكسسوارات',
        description = 'فاتورة توريد إكسسوارات ' || COALESCE((SELECT invoice_number FROM purchase_invoices WHERE id = safe_transactions.reference_id), '')
    WHERE reference_type = 'purchase_invoice'
      AND reference_id IN (SELECT DISTINCT invoice_id FROM purchase_invoice_items WHERE accessory_id IS NOT NULL)
      AND category = 'مشتريات قطع صيانة'
  `).run();
  if (fixResult.changes > 0) {
    console.log('[DB] ✅ Corrected', fixResult.changes, 'safe_transaction(s) to مشتريات إكسسوارات');
  }
} catch (e) {
  recordMigrationFailure('[DB] Fix safe_transactions category:', e);
}

// Detect if sales table exists (for optional joins)
try {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sales'").get();
  hasSalesTable = !!row;
  console.log('[DB] hasSalesTable =', hasSalesTable);
} catch (e) {
  console.warn('[DB] Failed to detect sales table:', e.message || e);
  hasSalesTable = false;
}

  console.log('[DB] Schema executed successfully');
  
// ═════════════════════════════════════════════════════════════════
// Migration 13: إضافة حقول جديدة لجدول الموظفين
// ═════════════════════════════════════════════════════════════════
try {
  const empCols = db.prepare("PRAGMA table_info(employees)").all();
  const empColNames = empCols.map(c => c.name);
  
  if (!empColNames.includes('allowances')) {
    console.log('[DB] Migration 13: Adding allowances to employees...');
    db.prepare("ALTER TABLE employees ADD COLUMN allowances REAL DEFAULT 0").run();
  }
  
  if (!empColNames.includes('vacation_balance')) {
    console.log('[DB] Migration 13: Adding vacation_balance to employees...');
    db.prepare("ALTER TABLE employees ADD COLUMN vacation_balance INTEGER DEFAULT 21").run();
  }
  
  console.log('[DB] ✅ Migration 13: employees table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 13 error (employees):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 14: إضافة حقول جديدة لجدول رواتب الموظفين
// ═════════════════════════════════════════════════════════════════
try {
  const salCols = db.prepare("PRAGMA table_info(employee_salaries)").all();
  const salColNames = salCols.map(c => c.name);
  
  if (!salColNames.includes('allowances')) {
    console.log('[DB] Migration 14: Adding allowances to employee_salaries...');
    db.prepare("ALTER TABLE employee_salaries ADD COLUMN allowances REAL DEFAULT 0").run();
  }
  
  if (!salColNames.includes('overtime')) {
    console.log('[DB] Migration 14: Adding overtime to employee_salaries...');
    db.prepare("ALTER TABLE employee_salaries ADD COLUMN overtime REAL DEFAULT 0").run();
  }
  
  if (!salColNames.includes('absence_deduction')) {
    console.log('[DB] Migration 14: Adding absence_deduction to employee_salaries...');
    db.prepare("ALTER TABLE employee_salaries ADD COLUMN absence_deduction REAL DEFAULT 0").run();
  }
  
  if (!salColNames.includes('advance_deduction')) {
    console.log('[DB] Migration 14: Adding advance_deduction to employee_salaries...');
    db.prepare("ALTER TABLE employee_salaries ADD COLUMN advance_deduction REAL DEFAULT 0").run();
  }
  
  if (!salColNames.includes('insurance')) {
    console.log('[DB] Migration 14: Adding insurance to employee_salaries...');
    db.prepare("ALTER TABLE employee_salaries ADD COLUMN insurance REAL DEFAULT 0").run();
  }
  
  // Rename payment_status to status if needed
  if (salColNames.includes('payment_status') && !salColNames.includes('status')) {
    console.log('[DB] Migration 14: status column will use payment_status');
  }
  
  console.log('[DB] ✅ Migration 14: employee_salaries table updated successfully');
} catch (e) {
  recordMigrationFailure('[DB] Migration 14 error (employee_salaries):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 15: إنشاء جدول سلف الموظفين
// ═════════════════════════════════════════════════════════════════
try {
  const advTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='employee_advances'").get();
  
  if (!advTableExists) {
    console.log('[DB] Migration 15: Creating employee_advances table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS employee_advances(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        amount REAL NOT NULL,
        installments_count INTEGER NOT NULL DEFAULT 1,
        installment_amount REAL NOT NULL,
        paid_amount REAL NOT NULL DEFAULT 0,
        paid_installments INTEGER NOT NULL DEFAULT 0,
        start_date TEXT,
        reason TEXT,
        status TEXT CHECK(status IN ('pending','approved','active','paid','rejected')) DEFAULT 'pending',
        approved_at TEXT,
        approved_by INTEGER,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      );
      CREATE INDEX IF NOT EXISTS idx_employee_advances_employee ON employee_advances(employee_id);
      CREATE INDEX IF NOT EXISTS idx_employee_advances_status ON employee_advances(status);
    `);
    console.log('[DB] ✅ Created employee_advances table');
  }
  
  console.log('[DB] ✅ Migration 15: employee_advances ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 15 error (employee_advances):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 16: إنشاء جدول إجازات الموظفين
// ═════════════════════════════════════════════════════════════════
try {
  const vacTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='employee_vacations'").get();
  
  if (!vacTableExists) {
    console.log('[DB] Migration 16: Creating employee_vacations table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS employee_vacations(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        vacation_type TEXT CHECK(vacation_type IN ('annual','sick','emergency','unpaid')) DEFAULT 'annual',
        from_date TEXT NOT NULL,
        to_date TEXT NOT NULL,
        days_count INTEGER NOT NULL,
        reason TEXT,
        status TEXT CHECK(status IN ('pending','approved','rejected')) DEFAULT 'pending',
        approved_at TEXT,
        approved_by INTEGER,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      );
      CREATE INDEX IF NOT EXISTS idx_employee_vacations_employee ON employee_vacations(employee_id);
      CREATE INDEX IF NOT EXISTS idx_employee_vacations_status ON employee_vacations(status);
    `);
    console.log('[DB] ✅ Created employee_vacations table');
  }
  
  console.log('[DB] ✅ Migration 16: employee_vacations ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 16 error (employee_vacations):', e);
}

// ═════════════════════════════════════════════════════════════════
// Migration 17: تحديث جدول الحضور
// ═════════════════════════════════════════════════════════════════
try {
  const attCols = db.prepare("PRAGMA table_info(employee_attendance)").all();
  const attColNames = attCols.map(c => c.name);
  
  // Check if date column exists but attendance_date doesn't
  if (attColNames.includes('date') && !attColNames.includes('attendance_date')) {
    console.log('[DB] Migration 17: attendance table uses date column');
  }
  
  console.log('[DB] ✅ Migration 17: employee_attendance ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 17 error (employee_attendance):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 18: إضافة أعمدة التصنيف المالي لجدول safe_transactions
// ═══════════════════════════════════════════════════════════════════
try {
  const safeCols = db.prepare("PRAGMA table_info(safe_transactions)").all();
  const safeColNames = safeCols.map(c => c.name);

  if (!safeColNames.includes('sub_type')) {
    console.log('[DB] Migration 18: Adding sub_type to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN sub_type TEXT").run();
  }

  if (!safeColNames.includes('affects_capital')) {
    console.log('[DB] Migration 18: Adding affects_capital to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN affects_capital INTEGER DEFAULT 0").run();
  }

  if (!safeColNames.includes('affects_profit')) {
    console.log('[DB] Migration 18: Adding affects_profit to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN affects_profit INTEGER DEFAULT 0").run();
  }

  console.log('[DB] ✅ Migration 18: safe_transactions financial categorization ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 18 error (safe_transactions):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 19: نظام المحافظ الموحد (Unified Wallet System)
// ═══════════════════════════════════════════════════════════════════
try {
  const safeCols = db.prepare("PRAGMA table_info(safe_transactions)").all();
  const safeColNames = safeCols.map(c => c.name);

  // إضافة عمود نوع المحفظة (cash, mobile_wallet, bank)
  if (!safeColNames.includes('wallet_type')) {
    console.log('[DB] Migration 19: Adding wallet_type to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN wallet_type TEXT DEFAULT 'cash'").run();
    // تحديث السجلات القديمة بناءً على payment_method
    db.prepare(`
      UPDATE safe_transactions
      SET wallet_type = CASE
        WHEN payment_method = 'cash' THEN 'cash'
        WHEN payment_method = 'card' THEN 'mobile_wallet'
        WHEN payment_method = 'transfer' THEN 'bank'
        ELSE 'cash'
      END
      WHERE wallet_type IS NULL
    `).run();
  }

  // إضافة عمود المحفظة المستهدفة للتحويلات الداخلية
  if (!safeColNames.includes('target_wallet')) {
    console.log('[DB] Migration 19: Adding target_wallet to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN target_wallet TEXT").run();
  }

  console.log('[DB] ✅ Migration 19: Unified wallet system ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 19 error (wallet system):', e);
}

// Migration 20: Add wallet_type to cash_ledger for POS drawer wallet tracking
try {
  const cashLedgerCols = db.prepare("PRAGMA table_info(cash_ledger)").all().map(c => c.name);
  console.log('[DB] Migration 20: cash_ledger columns:', cashLedgerCols.join(', '));
  if (!cashLedgerCols.includes('wallet_type')) {
    console.log('[DB] Migration 20: Adding wallet_type to cash_ledger...');
    db.prepare("ALTER TABLE cash_ledger ADD COLUMN wallet_type TEXT DEFAULT 'cash'").run();
    console.log('[DB] ✅ Migration 20: cash_ledger.wallet_type added');
  } else {
    console.log('[DB] ✅ Migration 20: wallet_type already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 20 error (cash_ledger wallet_type):', e);
}

// Migration 21: Add client_id to purchases table for linking customer purchases
try {
  const purchasesCols = db.prepare("PRAGMA table_info(purchases)").all().map(c => c.name);
  console.log('[DB] Migration 21: purchases columns:', purchasesCols.join(', '));
  if (!purchasesCols.includes('client_id')) {
    console.log('[DB] Migration 21: Adding client_id to purchases...');
    db.prepare("ALTER TABLE purchases ADD COLUMN client_id INTEGER REFERENCES clients(id)").run();
    console.log('[DB] ✅ Migration 21: purchases.client_id added');
  } else {
    console.log('[DB] ✅ Migration 21: client_id already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 21 error (purchases client_id):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 22: نظام الحضور المتعدد الفترات والراتب بالساعة
// ═══════════════════════════════════════════════════════════════════
try {
  const empCols = db.prepare("PRAGMA table_info(employees)").all().map(c => c.name);
  console.log('[DB] Migration 22: employees columns:', empCols.join(', '));
  
  // إضافة salary_type
  if (!empCols.includes('salary_type')) {
    console.log('[DB] Migration 22: Adding salary_type to employees...');
    db.prepare("ALTER TABLE employees ADD COLUMN salary_type TEXT CHECK(salary_type IN ('monthly','hourly')) DEFAULT 'monthly'").run();
    console.log('[DB] ✅ Migration 22: employees.salary_type added');
  }
  
  // إضافة hourly_rate
  if (!empCols.includes('hourly_rate')) {
    console.log('[DB] Migration 22: Adding hourly_rate to employees...');
    db.prepare("ALTER TABLE employees ADD COLUMN hourly_rate REAL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 22: employees.hourly_rate added');
  }
  
  // إضافة vacation_balance إذا لم يكن موجود
  if (!empCols.includes('vacation_balance')) {
    console.log('[DB] Migration 22: Adding vacation_balance to employees...');
    db.prepare("ALTER TABLE employees ADD COLUMN vacation_balance INTEGER DEFAULT 21").run();
    console.log('[DB] ✅ Migration 22: employees.vacation_balance added');
  }
  
  // إضافة allowances إذا لم يكن موجود
  if (!empCols.includes('allowances')) {
    console.log('[DB] Migration 22: Adding allowances to employees...');
    db.prepare("ALTER TABLE employees ADD COLUMN allowances REAL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 22: employees.allowances added');
  }
  
  console.log('[DB] ✅ Migration 22: Multi-session attendance and hourly salary ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 22 error (multi-session attendance):', e);
}

// Migration 22: Update supplier_transactions CHECK constraint to include 'return' type
try {
  // SQLite لا يدعم ALTER TABLE لتعديل CHECK constraints مباشرة
  // لذلك نحتاج إعادة إنشاء الجدول
  const tableInfo = db.prepare("PRAGMA table_info(supplier_transactions)").all();
  const hasReturnType = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type='table' AND name='supplier_transactions'
  `).get();

  if (hasReturnType && hasReturnType.sql && !hasReturnType.sql.includes("'return'")) {
    console.log('[DB] Migration 22: Updating supplier_transactions to support return type...');

    // 1. إنشاء جدول مؤقت جديد مع CHECK constraint محدث
    db.exec(`
      CREATE TABLE IF NOT EXISTS supplier_transactions_new(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        supplier_id INTEGER NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('purchase','payment','opening_balance','adjustment','return')),
        amount REAL NOT NULL DEFAULT 0,
        balance_before REAL DEFAULT 0,
        balance_after REAL DEFAULT 0,
        reference_type TEXT,
        reference_id INTEGER,
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_by TEXT DEFAULT 'system',
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(supplier_id) REFERENCES suppliers(id)
      )
    `);

    // 2. نسخ البيانات من الجدول القديم
    db.exec(`
      INSERT INTO supplier_transactions_new
      SELECT * FROM supplier_transactions
    `);

    // 3. حذف الجدول القديم
    db.exec(`DROP TABLE supplier_transactions`);

    // 4. إعادة تسمية الجدول الجديد
    db.exec(`ALTER TABLE supplier_transactions_new RENAME TO supplier_transactions`);

    // 5. إعادة إنشاء الـ index
    db.exec(`CREATE INDEX IF NOT EXISTS idx_supplier_transactions_supplier ON supplier_transactions(supplier_id)`);

    console.log('[DB] ✅ Migration 22: supplier_transactions updated to support return type');
  } else {
    console.log('[DB] ✅ Migration 22: supplier_transactions already supports return type');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 22 error (supplier_transactions return type):', e);
}

// ===== Migration 23: Add credit_limit and category to clients =====
try {
  const clientsCols = db.prepare("PRAGMA table_info(clients)").all();
  const clientsColNames = clientsCols.map(c => c.name);
  const clientMigrations = [];

  if (!clientsColNames.includes('credit_limit')) {
    clientMigrations.push("ALTER TABLE clients ADD COLUMN credit_limit REAL DEFAULT 0"); // 0 = no limit
  }
  if (!clientsColNames.includes('category')) {
    clientMigrations.push("ALTER TABLE clients ADD COLUMN category TEXT DEFAULT 'regular'"); // regular, vip, new
  }
  if (!clientsColNames.includes('last_visit')) {
    clientMigrations.push("ALTER TABLE clients ADD COLUMN last_visit TEXT");
  }
  if (!clientsColNames.includes('visit_count')) {
    clientMigrations.push("ALTER TABLE clients ADD COLUMN visit_count INTEGER DEFAULT 0");
  }

  if (clientMigrations.length > 0) {
    const migTrans = db.transaction(() => {
      for (const sql of clientMigrations) {
        db.prepare(sql).run();
      }
    });
    migTrans();
    console.log('[DB] ✅ Migration 23: Added', clientMigrations.length, 'columns to clients table');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 23 error (clients credit_limit/category):', e);
}

// ===== Migration 24: Remove CHECK constraint from devices.type to allow any brand =====
try {
  // FORCED: Always check and fix the constraint
  console.log('[DB] Migration 24: === STARTING TYPE CONSTRAINT FIX ===');

  // Get current table schema
  const tableInfo = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='devices'`).get();
  const tableSql = tableInfo ? tableInfo.sql : '';

  console.log('[DB] Migration 24: Current devices table SQL:');
  console.log(tableSql);

  // Check if there's ANY type-related CHECK constraint in the schema
  const hasTypeInSchema = tableSql.includes("'iPhone'") || tableSql.includes("'Android'") || tableSql.includes("'Other'");

  // PRACTICAL TEST: Try to insert a custom brand
  let constraintBlocks = false;
  try {
    db.prepare(`INSERT INTO devices(type, model, purchase_cost) VALUES ('__NOKIA_TEST__', '__MIGRATION_TEST__', 0)`).run();
    db.prepare(`DELETE FROM devices WHERE model = '__MIGRATION_TEST__'`).run();
    console.log('[DB] Migration 24: Test insert PASSED - custom brands work');
  } catch (testErr) {
    console.log('[DB] Migration 24: Test insert FAILED:', testErr.message);
    if (testErr.message.includes('CHECK')) {
      constraintBlocks = true;
    }
  }

  console.log('[DB] Migration 24: Schema has type values:', hasTypeInSchema);
  console.log('[DB] Migration 24: Constraint blocks inserts:', constraintBlocks);

  // If constraint blocks OR schema shows the constraint, fix it
  if (constraintBlocks || hasTypeInSchema) {
    console.log('[DB] Migration 24: FIXING - Recreating devices table without type CHECK...');

    // SQLite doesn't support ALTER COLUMN, so we need to recreate the table
    db.exec(`
      -- Create new table without the CHECK constraint on type
      CREATE TABLE IF NOT EXISTS devices_new(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        model TEXT NOT NULL,
        storage TEXT,
        condition TEXT CHECK(condition IN ('new','like_new','used','faulty')) NOT NULL DEFAULT 'used',
        color TEXT,
        imei1 TEXT,
        imei2 TEXT,
        purchase_cost REAL NOT NULL DEFAULT 0,
        expected_price REAL NOT NULL DEFAULT 0,
        status TEXT CHECK(status IN ('in_stock','sold','reserved','returned','scrapped','archived')) NOT NULL DEFAULT 'in_stock',
        battery_health INTEGER,
        has_box INTEGER NOT NULL DEFAULT 0,
        warehouse_id INTEGER,
        source TEXT,
        notes TEXT,
        ntra_tax REAL DEFAULT 0,
        purchase_date TEXT,
        quantity INTEGER DEFAULT 1,
        sale_price REAL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT
      );

      -- Copy data from old table
      INSERT INTO devices_new SELECT
        id, type, model, storage, condition, color, imei1, imei2,
        purchase_cost, expected_price, status, battery_health, has_box,
        warehouse_id, source, notes,
        COALESCE(ntra_tax, 0), purchase_date,
        COALESCE(quantity, 1), COALESCE(sale_price, 0),
        created_at, updated_at
      FROM devices;

      -- Drop old table
      DROP TABLE devices;

      -- Rename new table
      ALTER TABLE devices_new RENAME TO devices;

      -- Recreate indexes
      CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);
      CREATE INDEX IF NOT EXISTS idx_devices_type ON devices(type);
      CREATE INDEX IF NOT EXISTS idx_devices_imei1 ON devices(imei1);
      CREATE INDEX IF NOT EXISTS idx_devices_warehouse ON devices(warehouse_id);
    `);

    console.log('[DB] ✅ Migration 24: devices.type CHECK constraint removed - any brand is now allowed');
    console.log('[DB] ✅ Migration 24: Nokia, Tecno, Honor, and any custom brand can now be added!');
  } else {
    console.log('[DB] ✅ Migration 24: devices.type already allows any brand (Nokia, Tecno, etc.)');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 24 error (remove type CHECK):', e);
  recordMigrationFailure('[DB] Migration 24 error details:', e);
}

// ===== Migration 25: Add returned_quantity to accessory_movements for partial returns =====
try {
  const amCols = db.prepare("PRAGMA table_info(accessory_movements)").all().map(c => c.name);
  console.log('[DB] Migration 25: accessory_movements columns:', amCols.join(', '));

  if (!amCols.includes('returned_quantity')) {
    console.log('[DB] Migration 25: Adding returned_quantity to accessory_movements...');
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN returned_quantity INTEGER DEFAULT 0").run();
    console.log('[DB] ✅ Migration 25: accessory_movements.returned_quantity added');
  } else {
    console.log('[DB] ✅ Migration 25: returned_quantity already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 25 error (returned_quantity):', e);
}

// ===== Migration 26: Fix UTC timestamps to localtime =====
// التواريخ القديمة كانت تُخزن بتوقيت UTC، نحتاج تحويلها للتوقيت المحلي
try {
  // نتحقق إذا تم تطبيق هذه الـ migration من قبل
  const migrationFlag = db.prepare(`
    SELECT value FROM app_settings WHERE key = 'migration_26_utc_fix'
  `).get();

  if (!migrationFlag) {
    console.log('[DB] Migration 26: Fixing UTC timestamps to localtime...');

    // احسب فرق التوقيت المحلي بالساعات
    const now = new Date();
    const offsetMinutes = -now.getTimezoneOffset(); // offset بالدقائق (موجب = شرق UTC)
    const offsetHours = offsetMinutes / 60;

    // نحتاج نضيف الـ offset للتواريخ القديمة
    // مثلاً: مصر UTC+2، فنضيف ساعتين
    const offsetStr = offsetHours >= 0 ? `+${offsetHours} hours` : `${offsetHours} hours`;

    console.log(`[DB] Migration 26: Timezone offset is ${offsetHours} hours`);

    // تحديث التواريخ في الجداول الرئيسية
    const tablesToFix = [
      { table: 'sales', columns: ['created_at'] },
      { table: 'devices', columns: ['created_at', 'updated_at'] },
      { table: 'purchases', columns: ['created_at'] },
      { table: 'cash_ledger', columns: ['created_at'] },
      { table: 'safe_transactions', columns: ['created_at'] },
      { table: 'accessory_movements', columns: ['created_at'] },
      { table: 'clients', columns: ['created_at', 'last_visit'] },
      { table: 'suppliers', columns: ['created_at'] }
    ];

    const fixTrans = db.transaction(() => {
      for (const { table, columns } of tablesToFix) {
        for (const col of columns) {
          try {
            // تحديث فقط التواريخ اللي في اليوم الحالي (لتجنب مشاكل مع بيانات قديمة)
            db.prepare(`
              UPDATE ${table}
              SET ${col} = datetime(${col}, '${offsetStr}')
              WHERE date(${col}) = date('now')
                AND ${col} IS NOT NULL
                AND ${col} != ''
            `).run();
          } catch (tableErr) {
            // تجاهل الأخطاء للجداول غير الموجودة
          }
        }
      }

      // حفظ علامة أن الـ migration تمت
      db.prepare(`
        INSERT OR REPLACE INTO app_settings (key, value, updated_at)
        VALUES ('migration_26_utc_fix', '1', datetime('now', 'localtime'))
      `).run();
    });

    fixTrans();
    console.log('[DB] ✅ Migration 26: UTC timestamps fixed to localtime');
  } else {
    console.log('[DB] ✅ Migration 26: UTC fix already applied');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 26 error (UTC fix):', e);
}

// ===== Migration 27: Add repair payment method and total_cost columns =====
try {
  // Add method column to repair_payments (matching POS payment methods)
  const repairPaymentsCols = db.prepare("PRAGMA table_info(repair_payments)").all().map(c => c.name);
  if (!repairPaymentsCols.includes('method')) {
    console.log('[DB] Migration 27: Adding method column to repair_payments...');
    db.prepare("ALTER TABLE repair_payments ADD COLUMN method TEXT CHECK(method IN ('cash','mobile_wallet','bank','card','transfer')) DEFAULT 'cash'").run();
    // Map existing wallet_type to method
    db.prepare(`
      UPDATE repair_payments
      SET method = CASE
        WHEN wallet_type = 'cash' THEN 'cash'
        WHEN wallet_type = 'mobile_wallet' THEN 'mobile_wallet'
        WHEN wallet_type = 'bank' THEN 'bank'
        ELSE 'cash'
      END
      WHERE method IS NULL
    `).run();
    console.log('[DB] ✅ Migration 27: repair_payments.method added');
  } else {
    console.log('[DB] ✅ Migration 27: repair_payments.method already exists');
  }

  // Add total_cost and delivered_at to repair_tickets
  const repairTicketsCols = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
  if (!repairTicketsCols.includes('total_cost')) {
    console.log('[DB] Migration 27: Adding total_cost to repair_tickets...');
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN total_cost REAL DEFAULT 0").run();
    // Copy package_price to total_cost if package_price exists
    db.prepare(`
      UPDATE repair_tickets
      SET total_cost = COALESCE(package_price, 0)
      WHERE total_cost IS NULL OR total_cost = 0
    `).run();
    console.log('[DB] ✅ Migration 27: repair_tickets.total_cost added');
  } else {
    console.log('[DB] ✅ Migration 27: repair_tickets.total_cost already exists');
  }

  if (!repairTicketsCols.includes('delivered_at')) {
    console.log('[DB] Migration 27: Adding delivered_at to repair_tickets...');
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN delivered_at TEXT NULL").run();
    console.log('[DB] ✅ Migration 27: repair_tickets.delivered_at added');
  } else {
    console.log('[DB] ✅ Migration 27: repair_tickets.delivered_at already exists');
  }

  // 🆕 P2.3: التقاط موافقة العميل على التقدير — مين وافق وإمتى وبكام (دليل ضد نزاعات السعر)
  if (!repairTicketsCols.includes('approved_amount')) {
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN approved_amount REAL NULL").run();
    console.log('[DB] ✅ P2.3: repair_tickets.approved_amount added');
  }
  if (!repairTicketsCols.includes('approved_at')) {
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN approved_at TEXT NULL").run();
    console.log('[DB] ✅ P2.3: repair_tickets.approved_at added');
  }
  if (!repairTicketsCols.includes('approved_by')) {
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN approved_by TEXT NULL").run();
    console.log('[DB] ✅ P2.3: repair_tickets.approved_by added');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 27 error (repair payments):', e);
}

// ===== Migration 28: Add repair parts inventory tables =====
try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('repair_parts', 'repair_ticket_parts', 'repair_parts_movements')").all();
  const tableNames = tables.map(t => t.name);

  if (!tableNames.includes('repair_parts')) {
    console.log('[DB] Migration 28: Creating repair_parts table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_parts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT,
        sku TEXT,
        unit_cost REAL NOT NULL DEFAULT 0,
        qty REAL NOT NULL DEFAULT 0,
        min_qty REAL NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      )
    `);
    console.log('[DB] ✅ Migration 28: repair_parts table created');
  } else {
    console.log('[DB] ✅ Migration 28: repair_parts table already exists');
  }

  if (!tableNames.includes('repair_ticket_parts')) {
    console.log('[DB] Migration 28: Creating repair_ticket_parts table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_ticket_parts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        part_id INTEGER NOT NULL,
        qty REAL NOT NULL,
        unit_cost REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'reserved',
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE,
        FOREIGN KEY(part_id) REFERENCES repair_parts(id) ON DELETE CASCADE
      )
    `);
    console.log('[DB] ✅ Migration 28: repair_ticket_parts table created');
  } else {
    console.log('[DB] ✅ Migration 28: repair_ticket_parts table already exists');
  }

  if (!tableNames.includes('repair_parts_movements')) {
    console.log('[DB] Migration 28: Creating repair_parts_movements table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_parts_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        part_id INTEGER NOT NULL,
        ticket_id INTEGER,
        type TEXT NOT NULL,
        qty REAL NOT NULL,
        unit_cost REAL NOT NULL DEFAULT 0,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(part_id) REFERENCES repair_parts(id) ON DELETE CASCADE,
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE SET NULL
      )
    `);
    
    // Create indexes
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_repair_parts_category ON repair_parts(category);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_sku ON repair_parts(sku);
      CREATE INDEX IF NOT EXISTS idx_repair_ticket_parts_ticket ON repair_ticket_parts(ticket_id);
      CREATE INDEX IF NOT EXISTS idx_repair_ticket_parts_part ON repair_ticket_parts(part_id);
      CREATE INDEX IF NOT EXISTS idx_repair_ticket_parts_status ON repair_ticket_parts(status);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_movements_part ON repair_parts_movements(part_id);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_movements_ticket ON repair_parts_movements(ticket_id);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_movements_type ON repair_parts_movements(type);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_movements_created ON repair_parts_movements(created_at);
    `);
    
    console.log('[DB] ✅ Migration 28: repair_parts_movements table created');
  } else {
    console.log('[DB] ✅ Migration 28: repair_parts_movements table already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 28 error (repair parts):', e);
}

// ===== Migration 29: Add updated_at column to repair_ticket_parts =====
try {
  const repairTicketPartsCols = db.prepare("PRAGMA table_info(repair_ticket_parts)").all().map(col => col.name);
  if (!repairTicketPartsCols.includes('updated_at')) {
    console.log('[DB] Migration 29: Adding updated_at column to repair_ticket_parts...');
    db.prepare("ALTER TABLE repair_ticket_parts ADD COLUMN updated_at TEXT").run();
    // Set initial value for existing rows
    db.prepare("UPDATE repair_ticket_parts SET updated_at = created_at WHERE updated_at IS NULL").run();
    console.log('[DB] ✅ Migration 29: repair_ticket_parts.updated_at added');
  } else {
    console.log('[DB] ✅ Migration 29: repair_ticket_parts.updated_at already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 29 error (repair_ticket_parts.updated_at):', e);
}

// ===== Migration 30: Create repair_invoices, repair_invoice_items, and repair_shift_closings tables =====
try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('repair_invoices', 'repair_invoice_items', 'repair_shift_closings')").all();
  const tableNames = tables.map(t => t.name);

  if (!tableNames.includes('repair_invoices')) {
    console.log('[DB] Migration 30: Creating repair_invoices table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_no TEXT NOT NULL UNIQUE,
        ticket_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        delivered_at TEXT,
        subtotal_labor REAL NOT NULL DEFAULT 0,
        subtotal_parts REAL NOT NULL DEFAULT 0,
        discount REAL NOT NULL DEFAULT 0,
        tax REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,
        paid_total REAL NOT NULL DEFAULT 0,
        remaining REAL NOT NULL DEFAULT 0,
        payment_summary_json TEXT,
        created_by TEXT,
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_invoices_ticket ON repair_invoices(ticket_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_invoices_invoice_no ON repair_invoices(invoice_no)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_invoices_created_at ON repair_invoices(created_at)`);
    console.log('[DB] ✅ Migration 30: repair_invoices table created');
  } else {
    console.log('[DB] ✅ Migration 30: repair_invoices table already exists');
  }

  // 🔒 P0.5: فاتورة واحدة لكل تذكرة — unique index على ticket_id يمنع التكرار
  // من double-click / race (الفحص-ثم-الإدراج لوحده مش كافي). idempotent، ويتعمل بس
  // لو مفيش تكرار قائم عشان مايفشلش.
  try {
    const dupInv = db.prepare(`SELECT ticket_id FROM repair_invoices GROUP BY ticket_id HAVING COUNT(*) > 1 LIMIT 1`).get();
    if (!dupInv) {
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_repair_invoices_ticket_unique ON repair_invoices(ticket_id)`);
    } else {
      console.warn('[DB] P0.5: repair_invoices فيه ticket_id مكرر — تم تخطّي الـunique index');
    }
  } catch(e) {
    recordMigrationFailure('[DB] P0.5 unique-index error:', e);
  }

  if (!tableNames.includes('repair_invoice_items')) {
    console.log('[DB] Migration 30: Creating repair_invoice_items table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_invoice_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        type TEXT CHECK(type IN ('labor', 'part')) NOT NULL,
        ref_id INTEGER,
        name TEXT NOT NULL,
        qty REAL NOT NULL DEFAULT 1,
        unit_price REAL NOT NULL DEFAULT 0,
        line_total REAL NOT NULL DEFAULT 0,
        FOREIGN KEY(invoice_id) REFERENCES repair_invoices(id) ON DELETE CASCADE
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_invoice_items_invoice ON repair_invoice_items(invoice_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_invoice_items_type ON repair_invoice_items(type)`);
    console.log('[DB] ✅ Migration 30: repair_invoice_items table created');
  } else {
    console.log('[DB] ✅ Migration 30: repair_invoice_items table already exists');
  }

  if (!tableNames.includes('repair_shift_closings')) {
    console.log('[DB] Migration 30: Creating repair_shift_closings table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_shift_closings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        closed_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        from_time TEXT NOT NULL,
        to_time TEXT NOT NULL,
        expected_cash REAL NOT NULL DEFAULT 0,
        actual_cash REAL NOT NULL DEFAULT 0,
        diff REAL NOT NULL DEFAULT 0,
        by_wallet_json TEXT,
        notes TEXT,
        created_by TEXT
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_shift_closings_closed_at ON repair_shift_closings(closed_at)`);
    console.log('[DB] ✅ Migration 30: repair_shift_closings table created');
  } else {
    console.log('[DB] ✅ Migration 30: repair_shift_closings table already exists');
  }

  // Add repair invoice counter if not exists
  const repairCounter = db.prepare(`SELECT * FROM invoice_counters WHERE type = 'repair'`).get();
  if (!repairCounter) {
    console.log('[DB] Migration 30: Adding repair invoice counter...');
    db.prepare(`
      INSERT OR IGNORE INTO invoice_counters (type, prefix, last_number, padding)
      VALUES ('repair', 'REP-', 0, 6)
    `).run();
    console.log('[DB] ✅ Migration 30: repair invoice counter added');
  } else {
    console.log('[DB] ✅ Migration 30: repair invoice counter already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 30 error (repair invoices/shift closings):', e);
}

// ===== Migration 31: Create payment_wallets and bank_accounts tables =====
try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('bank_accounts', 'payment_wallets')").all();
  const tableNames = tables.map(t => t.name);

  if (!tableNames.includes('bank_accounts')) {
    console.log('[DB] Migration 31: Creating bank_accounts table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS bank_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bank_name TEXT NOT NULL,
        account_number TEXT NOT NULL,
        account_name TEXT,
        branch_name TEXT,
        iban TEXT,
        swift_code TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_default INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_bank_accounts_active ON bank_accounts(is_active)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_bank_accounts_default ON bank_accounts(is_default)`);
    console.log('[DB] ✅ Migration 31: bank_accounts table created');
  } else {
    console.log('[DB] ✅ Migration 31: bank_accounts table already exists');
  }

  if (!tableNames.includes('payment_wallets')) {
    console.log('[DB] Migration 31: Creating payment_wallets table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS payment_wallets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('cash', 'mobile_wallet', 'bank')),
        provider TEXT,
        account_number TEXT,
        bank_id INTEGER,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_default INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT,
        FOREIGN KEY(bank_id) REFERENCES bank_accounts(id)
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_wallets_type ON payment_wallets(type)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_wallets_active ON payment_wallets(is_active)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_wallets_default ON payment_wallets(is_default)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_wallets_bank ON payment_wallets(bank_id)`);
    console.log('[DB] ✅ Migration 31: payment_wallets table created');
  } else {
    console.log('[DB] ✅ Migration 31: payment_wallets table already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 31 error (payment wallets):', e);
}

// ===== Migration 32: Add wallet_id columns and migrate existing data =====
try {
  // Add wallet_id to cash_ledger
  const cashLedgerCols = db.prepare("PRAGMA table_info(cash_ledger)").all().map(c => c.name);
  if (!cashLedgerCols.includes('wallet_id')) {
    console.log('[DB] Migration 32: Adding wallet_id to cash_ledger...');
    db.prepare("ALTER TABLE cash_ledger ADD COLUMN wallet_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cash_ledger_wallet_id ON cash_ledger(wallet_id)`);
    console.log('[DB] ✅ Migration 32: cash_ledger.wallet_id added');
  } else {
    console.log('[DB] ✅ Migration 32: cash_ledger.wallet_id already exists');
  }

  // Add wallet_id to repair_payments
  const repairPaymentsCols = db.prepare("PRAGMA table_info(repair_payments)").all().map(c => c.name);
  if (!repairPaymentsCols.includes('wallet_id')) {
    console.log('[DB] Migration 32: Adding wallet_id to repair_payments...');
    db.prepare("ALTER TABLE repair_payments ADD COLUMN wallet_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_payments_wallet_id ON repair_payments(wallet_id)`);
    console.log('[DB] ✅ Migration 32: repair_payments.wallet_id added');
  } else {
    console.log('[DB] ✅ Migration 32: repair_payments.wallet_id already exists');
  }

  // Add wallet_id to safe_transactions
  const safeTransCols = db.prepare("PRAGMA table_info(safe_transactions)").all().map(c => c.name);
  if (!safeTransCols.includes('wallet_id')) {
    console.log('[DB] Migration 32: Adding wallet_id to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN wallet_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_safe_transactions_wallet_id ON safe_transactions(wallet_id)`);
    console.log('[DB] ✅ Migration 32: safe_transactions.wallet_id added');
  } else {
    console.log('[DB] ✅ Migration 32: safe_transactions.wallet_id already exists');
  }

  // ✅ Always create the 3 default wallets (cash, mobile_wallet, bank)
  const defaultWalletTypes = ['cash', 'mobile_wallet', 'bank'];
  const walletTypeNames = {
    'cash': 'كاش سائل - افتراضي',
    'mobile_wallet': 'محفظة إلكترونية - افتراضي',
    'bank': 'حساب بنكي - افتراضي'
  };

  for (const walletType of defaultWalletTypes) {
    // Check if default wallet for this type already exists
    const existingWallet = db.prepare(`
      SELECT id FROM payment_wallets
      WHERE type = ? AND is_default = 1
    `).get(walletType);

    if (!existingWallet) {
      console.log(`[DB] Migration 32: Creating default wallet for type: ${walletType}`);
      const walletName = walletTypeNames[walletType] || `${walletType} - افتراضي`;

      const result = db.prepare(`
        INSERT INTO payment_wallets (name, type, is_default, is_active)
        VALUES (?, ?, 1, 1)
      `).run(walletName, walletType);

      const walletId = result.lastInsertRowid;

      // Update cash_ledger records
      db.prepare(`
        UPDATE cash_ledger
        SET wallet_id = ?
        WHERE wallet_type = ? AND wallet_id IS NULL
      `).run(walletId, walletType);

      // Update repair_payments records
      db.prepare(`
        UPDATE repair_payments
        SET wallet_id = ?
        WHERE wallet_type = ? AND wallet_id IS NULL
      `).run(walletId, walletType);

      // Update safe_transactions records
      db.prepare(`
        UPDATE safe_transactions
        SET wallet_id = ?
        WHERE wallet_type = ? AND wallet_id IS NULL
      `).run(walletId, walletType);

      console.log(`[DB] ✅ Migration 32: Created and linked default wallet for ${walletType}`);
    }
  }

  console.log('[DB] ✅ Migration 32: Data migration completed');
} catch (e) {
  recordMigrationFailure('[DB] Migration 32 error (wallet_id migration):', e);
}

// ===== Migration 33: Add pricing columns to repair parts tables =====
// This migration adds pricing support for repair parts:
// - sell_price: Selling price for each part in repair_parts table
// - unit_price: Price per unit for parts linked to repair tickets in repair_ticket_parts table
try {
  // Add sell_price column to repair_parts table
  const repairPartsCols = db.prepare("PRAGMA table_info(repair_parts)").all().map(col => col.name);
  if (!repairPartsCols.includes('sell_price')) {
    console.log('[DB] Migration 33: Adding sell_price column to repair_parts...');
    db.prepare("ALTER TABLE repair_parts ADD COLUMN sell_price REAL NOT NULL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 33: repair_parts.sell_price added');
  } else {
    console.log('[DB] ✅ Migration 33: repair_parts.sell_price already exists');
  }

  // Add unit_price column to repair_ticket_parts table
  const repairTicketPartsCols = db.prepare("PRAGMA table_info(repair_ticket_parts)").all().map(col => col.name);
  if (!repairTicketPartsCols.includes('unit_price')) {
    console.log('[DB] Migration 33: Adding unit_price column to repair_ticket_parts...');
    db.prepare("ALTER TABLE repair_ticket_parts ADD COLUMN unit_price REAL NOT NULL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 33: repair_ticket_parts.unit_price added');
  } else {
    console.log('[DB] ✅ Migration 33: repair_ticket_parts.unit_price already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 33 error (repair parts pricing):', e);
}

// ===== Migration 34: Add adjustment ticket columns to repair_tickets =====
try {
  const repairTicketsCols = db.prepare("PRAGMA table_info(repair_tickets)").all().map(col => col.name);
  
  if (!repairTicketsCols.includes('is_adjustment')) {
    console.log('[DB] Migration 34: Adding is_adjustment column to repair_tickets...');
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN is_adjustment INTEGER NOT NULL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 34: repair_tickets.is_adjustment added');
  } else {
    console.log('[DB] ✅ Migration 34: repair_tickets.is_adjustment already exists');
  }

  if (!repairTicketsCols.includes('original_repair_id')) {
    console.log('[DB] Migration 34: Adding original_repair_id column to repair_tickets...');
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN original_repair_id INTEGER NULL").run();
    console.log('[DB] ✅ Migration 34: repair_tickets.original_repair_id added');
  } else {
    console.log('[DB] ✅ Migration 34: repair_tickets.original_repair_id already exists');
  }

  if (!repairTicketsCols.includes('adjustment_reason')) {
    console.log('[DB] Migration 34: Adding adjustment_reason column to repair_tickets...');
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN adjustment_reason TEXT NULL").run();
    console.log('[DB] ✅ Migration 34: repair_tickets.adjustment_reason added');
  } else {
    console.log('[DB] ✅ Migration 34: repair_tickets.adjustment_reason already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 34 error (adjustment tickets):', e);
}

// ===== Migration 35: Add is_storage_only column to warehouses =====
try {
  const warehousesCols = db.prepare("PRAGMA table_info(warehouses)").all().map(c => c.name);
  if (!warehousesCols.includes('is_storage_only')) {
    console.log('[DB] Migration 35: Adding is_storage_only column to warehouses...');
    db.prepare("ALTER TABLE warehouses ADD COLUMN is_storage_only INTEGER DEFAULT 0").run();
    console.log('[DB] ✅ Migration 35: warehouses.is_storage_only added');
  } else {
    console.log('[DB] ✅ Migration 35: warehouses.is_storage_only already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 35 error (warehouses storage flag):', e);
}

// ===== Migration 36: Add storage_type column to warehouses =====
try {
  const warehousesCols36 = db.prepare("PRAGMA table_info(warehouses)").all().map(c => c.name);
  if (!warehousesCols36.includes('storage_type')) {
    console.log('[DB] Migration 36: Adding storage_type column to warehouses...');
    db.prepare("ALTER TABLE warehouses ADD COLUMN storage_type TEXT NULL").run();
    console.log('[DB] ✅ Migration 36: warehouses.storage_type added');
  } else {
    console.log('[DB] ✅ Migration 36: warehouses.storage_type already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 36 error (warehouses storage_type):', e);
}

// ===== Migration 37: Add warehouse_id column to repair_parts =====
try {
  const repairPartsCols37 = db.prepare("PRAGMA table_info(repair_parts)").all().map(col => col.name);
  if (!repairPartsCols37.includes('warehouse_id')) {
    console.log('[DB] Migration 37: Adding warehouse_id column to repair_parts...');
    db.prepare("ALTER TABLE repair_parts ADD COLUMN warehouse_id INTEGER NULL").run();
    console.log('[DB] ✅ Migration 37: repair_parts.warehouse_id added');
  } else {
    console.log('[DB] ✅ Migration 37: repair_parts.warehouse_id already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 37 error (repair_parts warehouse_id):', e);
}

// ===== Migration 38: Add part_id column to purchase_invoice_items and make accessory_id nullable =====
try {
  const purchaseInvoiceItemsCols = db.prepare("PRAGMA table_info(purchase_invoice_items)").all().map(col => col.name);
  if (!purchaseInvoiceItemsCols.includes('part_id')) {
    console.log('[DB] Migration 38: Adding part_id column to purchase_invoice_items...');
    db.prepare("ALTER TABLE purchase_invoice_items ADD COLUMN part_id INTEGER NULL").run();
    console.log('[DB] ✅ Migration 38: purchase_invoice_items.part_id added');
  } else {
    console.log('[DB] ✅ Migration 38: purchase_invoice_items.part_id already exists');
  }
  
  // ✅ Migration 38.1: إزالة NOT NULL constraint من accessory_id
  // SQLite لا يدعم ALTER COLUMN مباشرة، لذلك نحتاج إلى إعادة إنشاء الجدول
  const tableInfo = db.prepare("PRAGMA table_info(purchase_invoice_items)").all();
  const accessoryIdCol = tableInfo.find(col => col.name === 'accessory_id');
  
  if (accessoryIdCol && accessoryIdCol.notnull === 1) {
    console.log('[DB] Migration 38.1: Making accessory_id nullable in purchase_invoice_items...');
    
    // حفظ البيانات الموجودة
    const existingData = db.prepare("SELECT * FROM purchase_invoice_items").all();
    
    // إعادة إنشاء الجدول بدون NOT NULL constraint على accessory_id
    db.exec(`
      CREATE TABLE IF NOT EXISTS purchase_invoice_items_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        accessory_id INTEGER NULL,
        part_id INTEGER NULL,
        quantity INTEGER NOT NULL,
        unit_price REAL NOT NULL,
        total_price REAL NOT NULL,
        notes TEXT,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (invoice_id) REFERENCES purchase_invoices(id) ON DELETE CASCADE,
        FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE CASCADE,
        FOREIGN KEY (part_id) REFERENCES repair_parts(id) ON DELETE CASCADE
      )
    `);
    
    // نسخ البيانات
    if (existingData.length > 0) {
      const insertStmt = db.prepare(`
        INSERT INTO purchase_invoice_items_new 
        (id, invoice_id, accessory_id, part_id, quantity, unit_price, total_price, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      
      existingData.forEach(row => {
        insertStmt.run(
          row.id,
          row.invoice_id,
          row.accessory_id,
          row.part_id || null,
          row.quantity,
          row.unit_price,
          row.total_price,
          row.notes,
          row.created_at
        );
      });
    }
    
    // حذف الجدول القديم وإنشاء الجديد
    db.exec("DROP TABLE purchase_invoice_items");
    db.exec("ALTER TABLE purchase_invoice_items_new RENAME TO purchase_invoice_items");
    
    console.log('[DB] ✅ Migration 38.1: accessory_id is now nullable');
  } else {
    console.log('[DB] ✅ Migration 38.1: accessory_id is already nullable');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 38 error (purchase_invoice_items):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 39: Add barcode column to repair_tickets =====
// ═════════════════════════════════════════════════════════════════════
try {
  const repairTicketsCols = db.prepare("PRAGMA table_info(repair_tickets)").all().map(col => col.name);
  if (!repairTicketsCols.includes('barcode')) {
    console.log('[DB] Migration 39: Adding barcode column to repair_tickets...');
    db.prepare("ALTER TABLE repair_tickets ADD COLUMN barcode TEXT").run();

    // إنشاء index للبحث السريع
    db.prepare("CREATE INDEX IF NOT EXISTS idx_repair_tickets_barcode ON repair_tickets(barcode)").run();

    console.log('[DB] ✅ Migration 39: repair_tickets.barcode added with index');
  } else {
    console.log('[DB] ✅ Migration 39: repair_tickets.barcode already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 39 error (repair_tickets barcode):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 40: Create barcode_config table =====
// ═════════════════════════════════════════════════════════════════════
try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'barcode_config'").all();

  if (tables.length === 0) {
    console.log('[DB] Migration 40: Creating barcode_config table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS barcode_config (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL UNIQUE,
        prefix TEXT DEFAULT '',
        start_from INTEGER DEFAULT 1,
        length INTEGER DEFAULT 8,
        numeric_length INTEGER DEFAULT 6,
        encoding TEXT DEFAULT 'CODE128C',
        last_number INTEGER DEFAULT 0,
        auto_generate INTEGER DEFAULT 1,
        is_active INTEGER DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT
      )
    `);

    // إضافة البيانات الافتراضية
    db.exec(`
      INSERT OR IGNORE INTO barcode_config (type, prefix, start_from, length, numeric_length, encoding, last_number)
      VALUES
        ('device', 'DV', 1, 8, 6, 'CODE128C', 0),
        ('accessory', 'AC', 1001, 6, 6, 'CODE128C', 0),
        ('repair', 'RP', 1, 8, 6, 'CODE128C', 0)
    `);

    // إنشاء index
    db.prepare("CREATE INDEX IF NOT EXISTS idx_barcode_config_type ON barcode_config(type)").run();

    console.log('[DB] ✅ Migration 40: barcode_config table created with defaults');
  } else {
    console.log('[DB] ✅ Migration 40: barcode_config table already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 40 error (barcode_config):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 41: Add short_code to devices and accessories =====
// ═════════════════════════════════════════════════════════════════════
// نظام الباركود القصير: كود فريد 6-8 أرقام لكل جهاز/صنف
// يحل مشكلة الباركود الطويل (IMEI) الذي لا يطبع كاملاً على الملصق
// ═════════════════════════════════════════════════════════════════════
try {
  // إضافة short_code للأجهزة
  const deviceCols = db.prepare("PRAGMA table_info(devices)").all().map(col => col.name);
  if (!deviceCols.includes('short_code')) {
    console.log('[DB] Migration 41: Adding short_code column to devices...');
    db.prepare("ALTER TABLE devices ADD COLUMN short_code TEXT").run();

    // إنشاء index للبحث السريع
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_short_code ON devices(short_code) WHERE short_code IS NOT NULL").run();

    // توليد short_code للأجهزة الموجودة
    console.log('[DB] Migration 41: Generating short_codes for existing devices...');
    const devices = db.prepare("SELECT id FROM devices WHERE short_code IS NULL").all();
    const updateStmt = db.prepare("UPDATE devices SET short_code = ? WHERE id = ?");

    devices.forEach((device, index) => {
      // DV + 6 أرقام (مثال: DV000001)
      const shortCode = 'DV' + String(index + 1).padStart(6, '0');
      updateStmt.run(shortCode, device.id);
    });

    console.log(`[DB] ✅ Migration 41: devices.short_code added, ${devices.length} codes generated`);
  } else {
    console.log('[DB] ✅ Migration 41: devices.short_code already exists');
  }

  // إضافة short_code للإكسسوارات
  const accessoryCols = db.prepare("PRAGMA table_info(accessories)").all().map(col => col.name);
  if (!accessoryCols.includes('short_code')) {
    console.log('[DB] Migration 41: Adding short_code column to accessories...');
    db.prepare("ALTER TABLE accessories ADD COLUMN short_code TEXT").run();

    // إنشاء index للبحث السريع
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_accessories_short_code ON accessories(short_code) WHERE short_code IS NOT NULL").run();

    // توليد short_code للإكسسوارات الموجودة
    console.log('[DB] Migration 41: Generating short_codes for existing accessories...');
    const accessories = db.prepare("SELECT id FROM accessories WHERE short_code IS NULL").all();
    const updateAccStmt = db.prepare("UPDATE accessories SET short_code = ? WHERE id = ?");

    accessories.forEach((acc, index) => {
      // AC + 6 أرقام (مثال: AC000001)
      const shortCode = 'AC' + String(index + 1).padStart(6, '0');
      updateAccStmt.run(shortCode, acc.id);
    });

    console.log(`[DB] ✅ Migration 41: accessories.short_code added, ${accessories.length} codes generated`);
  } else {
    console.log('[DB] ✅ Migration 41: accessories.short_code already exists');
  }

  // تحديث barcode_config بالقيم الصحيحة
  db.prepare(`
    UPDATE barcode_config
    SET length = 8, numeric_length = 6, encoding = 'CODE128B'
    WHERE type IN ('device', 'accessory')
  `).run();
  console.log('[DB] ✅ Migration 41: barcode_config updated for short codes');

} catch (e) {
  recordMigrationFailure('[DB] Migration 41 error (short_code):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 42: Update short_code to numeric-only (4 digits) =====
// ═════════════════════════════════════════════════════════════════════
// تحديث نظام الباركود القصير لاستخدام أرقام فقط (4 أرقام) - سريع للقراءة
// أجهزة: 1000-4999
// إكسسوارات: 5000-8999
// ═════════════════════════════════════════════════════════════════════
try {
  console.log('[DB] Migration 42: Updating short_code to numeric-only format...');

  // 🛡️ صفوف **فرع الجهاز بس**: الترقية دي بتتنفذ كل إقلاع، وعلى جهاز مربوط
  //    بفرع الجدول فيه نُسخ قراءة لفروع تانية — تصليحها هنا يولّد أكواد من
  //    ترقيم فرعنا لصفوف مش بتاعتنا (تتصادم مع الفهرس المتفرّع وتتداس عند
  //    أول رفعة من صاحبها). صاحب الصف بيشغّل نفس الترقية عنده وبيبعته جاهز.
  //    قاعدة قديمة (قبل الفروع) مافيهاش العمود → النطاق فاضي = زي الأول.
  let OWN42 = '';
  try {
    const hasBranchCol = db.prepare('PRAGMA table_info(devices)').all().some(c => c.name === 'branch_id');
    const sc42 = hasBranchCol ? db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get() : null;
    if (sc42 && sc42.branch_id) OWN42 = ` AND branch_id = ${Number(sc42.branch_id)}`;
  } catch (_) {}

  // 🔴 الكود الجديد لازم يكون **فاضي فعلاً**: التخصيص القديم كان ترتيبي أعمى
  //    (1000+الترتيب للتحويل، والقص على 499999 عند النفاد بيكرر نفس الكود) —
  //    فأي جهاز واخد الكود خلاص بيفجّر UNIQUE(branch_id, short_code)،
  //    والميجريشن بتشتغل كل إقلاع فالعميل بياخد «الترقية ما اكتملتش» **كل
  //    فتحة** لحد ما حد يتدخل يدوي (حصلت فعلاً عند عميل). المجموعة دي بتتملي
  //    بأكواد فرعنا الحالية وبنعدّي على المشغول بدل ما نصطدم بيه.
  const usedDevCodes = new Set(db.prepare(`
    SELECT short_code FROM devices WHERE short_code IS NOT NULL AND short_code != '' ${OWN42}
  `).all().map(r => String(r.short_code)));

  // تحديث الأجهزة: تحويل من DV000001 إلى أول كود رقمي فاضي (بدءاً من 1000)
  const devicesWithOldCode = db.prepare(`
    SELECT id, short_code FROM devices
    WHERE short_code IS NOT NULL AND short_code LIKE 'DV%' ${OWN42}
  `).all();

  if (devicesWithOldCode.length > 0) {
    console.log(`[DB] Migration 42: Converting ${devicesWithOldCode.length} device codes...`);
    const updateDeviceStmt = db.prepare("UPDATE devices SET short_code = ? WHERE id = ?");

    let devConvertCandidate = 1000;
    devicesWithOldCode.forEach((device) => {
      while (usedDevCodes.has(String(devConvertCandidate))) devConvertCandidate++;
      const newCode = String(devConvertCandidate++);
      usedDevCodes.add(newCode);
      updateDeviceStmt.run(newCode, device.id);
    });
    console.log(`[DB] ✅ Migration 42: ${devicesWithOldCode.length} device codes converted`);
  }
  
  // نفس حصانة الأجهزة للإكسسوارات (فهرسها الفريد متفرّع على الصفوف النشطة —
  // بنحمّل أكواد كل الصفوف برضه: كود صف موقوف مايتعادش استخدامه أنضف)
  const usedAccCodes = new Set(db.prepare(`
    SELECT short_code FROM accessories WHERE short_code IS NOT NULL AND short_code != '' ${OWN42}
  `).all().map(r => String(r.short_code)));

  // تحديث الإكسسوارات: تحويل من AC000001 إلى أول كود رقمي فاضي (بدءاً من 5000)
  const accessoriesWithOldCode = db.prepare(`
    SELECT id, short_code FROM accessories
    WHERE short_code IS NOT NULL AND short_code LIKE 'AC%' ${OWN42}
  `).all();

  if (accessoriesWithOldCode.length > 0) {
    console.log(`[DB] Migration 42: Converting ${accessoriesWithOldCode.length} accessory codes...`);
    const updateAccStmt = db.prepare("UPDATE accessories SET short_code = ? WHERE id = ?");

    let accConvertCandidate = 5000;
    accessoriesWithOldCode.forEach((acc) => {
      while (usedAccCodes.has(String(accConvertCandidate))) accConvertCandidate++;
      const newCode = String(accConvertCandidate++);
      usedAccCodes.add(newCode);
      updateAccStmt.run(newCode, acc.id);
    });
    console.log(`[DB] ✅ Migration 42: ${accessoriesWithOldCode.length} accessory codes converted`);
  }
  
  // توليد باركود للأجهزة بدون short_code
  const devicesWithoutCode = db.prepare(`
    SELECT id FROM devices WHERE (short_code IS NULL OR short_code = '') ${OWN42}
  `).all();
  
  if (devicesWithoutCode.length > 0) {
    // الحصول على آخر باركود للأجهزة
    const lastDeviceCode = db.prepare(`
      SELECT MAX(CAST(short_code AS INTEGER)) as max_code
      FROM devices
      WHERE short_code IS NOT NULL AND short_code != ''
      AND CAST(short_code AS INTEGER) >= 100000
      AND CAST(short_code AS INTEGER) < 500000 ${OWN42}
    `).get();
    
    let nextDeviceCode = (lastDeviceCode?.max_code || 99999) + 1;
    if (nextDeviceCode < 100000) nextDeviceCode = 100000;

    // ⚠️ القص القديم عند النفاد (nextDeviceCode = 499999 جوه اللوب) كان بيدّي
    //    **نفس الكود** لكل الأجهزة الباقية → UNIQUE constraint مضمونة من تاني
    //    جهاز. دلوقتي بنعدّي على المشغول، ولو النطاق خلص فعلاً الجهاز بيفضل
    //    من غير كود (الفهرس جزئي فده مسموح) بدل ما نفجّر الترقية كلها.
    const updateDeviceStmt = db.prepare("UPDATE devices SET short_code = ? WHERE id = ?");
    let generatedDev = 0;
    devicesWithoutCode.forEach((device) => {
      while (nextDeviceCode < 500000 && usedDevCodes.has(String(nextDeviceCode).padStart(6, '0'))) nextDeviceCode++;
      if (nextDeviceCode >= 500000) {
        console.warn('[DB] ⚠️ Migration 42: Device code range exhausted — device left without code');
        return;
      }
      const newCode = String(nextDeviceCode++).padStart(6, '0');
      usedDevCodes.add(newCode);
      updateDeviceStmt.run(newCode, device.id);
      generatedDev++;
    });
    console.log(`[DB] ✅ Migration 42: Generated ${generatedDev} new device codes`);
  }
  
  // توليد باركود للإكسسوارات بدون short_code
  const accessoriesWithoutCode = db.prepare(`
    SELECT id FROM accessories WHERE (short_code IS NULL OR short_code = '') ${OWN42}
  `).all();
  
  if (accessoriesWithoutCode.length > 0) {
    // الحصول على آخر باركود للإكسسوارات
    const lastAccCode = db.prepare(`
      SELECT MAX(CAST(short_code AS INTEGER)) as max_code
      FROM accessories
      WHERE short_code IS NOT NULL AND short_code != ''
      AND CAST(short_code AS INTEGER) >= 500000
      AND CAST(short_code AS INTEGER) < 900000 ${OWN42}
    `).get();
    
    let nextAccCode = (lastAccCode?.max_code || 499999) + 1;
    if (nextAccCode < 500000) nextAccCode = 500000;

    // نفس علاج نفاد نطاق الأجهزة فوق: تخطّي المشغول، والنفاد بيسيب الصف بلا كود
    const updateAccStmt = db.prepare("UPDATE accessories SET short_code = ? WHERE id = ?");
    let generatedAcc = 0;
    accessoriesWithoutCode.forEach((acc) => {
      while (nextAccCode < 900000 && usedAccCodes.has(String(nextAccCode).padStart(6, '0'))) nextAccCode++;
      if (nextAccCode >= 900000) {
        console.warn('[DB] ⚠️ Migration 42: Accessory code range exhausted — accessory left without code');
        return;
      }
      const newCode = String(nextAccCode++).padStart(6, '0');
      usedAccCodes.add(newCode);
      updateAccStmt.run(newCode, acc.id);
      generatedAcc++;
    });
    console.log(`[DB] ✅ Migration 42: Generated ${generatedAcc} new accessory codes`);
  }
  
  console.log('[DB] ✅ Migration 42: short_code updated to numeric-only format');
} catch (e) {
  recordMigrationFailure('[DB] Migration 42 error (numeric short_code):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 43: Add barcode column to repair_parts =====
// ═════════════════════════════════════════════════════════════════════
// نظام الباركود لقطع الصيانة: كود فريد 5 أرقام (نطاق 90000-99999)
// ═════════════════════════════════════════════════════════════════════
try {
  const repairPartsCols43 = db.prepare("PRAGMA table_info(repair_parts)").all().map(col => col.name);
  if (!repairPartsCols43.includes('barcode')) {
    console.log('[DB] Migration 43: Adding barcode column to repair_parts...');
    db.prepare("ALTER TABLE repair_parts ADD COLUMN barcode TEXT").run();

    // إنشاء index للبحث السريع
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_repair_parts_barcode ON repair_parts(barcode) WHERE barcode IS NOT NULL").run();

    // توليد barcode للقطع الموجودة (نطاق 90000-99999)
    console.log('[DB] Migration 43: Generating barcodes for existing repair parts...');
    const existingParts = db.prepare("SELECT id FROM repair_parts WHERE barcode IS NULL ORDER BY id").all();
    const updatePartStmt = db.prepare("UPDATE repair_parts SET barcode = ? WHERE id = ?");

    let nextPartCode = 90000; // بداية النطاق
    existingParts.forEach((part) => {
      const barcode = String(nextPartCode).padStart(5, '0');
      updatePartStmt.run(barcode, part.id);
      nextPartCode++;
      if (nextPartCode > 99999) {
        console.warn('[DB] ⚠️ Migration 43: Repair parts barcode range exhausted!');
        nextPartCode = 99999;
      }
    });

    console.log(`[DB] ✅ Migration 43: repair_parts.barcode added, ${existingParts.length} codes generated`);
  } else {
    console.log('[DB] ✅ Migration 43: repair_parts.barcode already exists');
  }

  // إضافة نوع 'repair_part' لجدول barcode_config إن لم يكن موجوداً
  const existingConfig = db.prepare("SELECT * FROM barcode_config WHERE type = 'repair_part'").get();
  if (!existingConfig) {
    db.prepare(`
      INSERT INTO barcode_config (type, prefix, start_from, length, numeric_length, encoding, last_number, auto_generate)
      VALUES ('repair_part', '', 90000, 5, 5, 'CODE128', 0, 1)
    `).run();
    console.log('[DB] ✅ Migration 43: barcode_config for repair_part added');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 43 error (repair_parts barcode):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 44: Create Stocktake System Tables =====
// ═════════════════════════════════════════════════════════════════════
try {
  const stocktakeTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('stocktakes', 'stocktake_items', 'stocktake_adjustments')").all();
  const existingTables = stocktakeTables.map(t => t.name);

  // 1. جدول جلسات الجرد
  if (!existingTables.includes('stocktakes')) {
    console.log('[DB] Migration 44: Creating stocktakes table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS stocktakes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stocktake_no TEXT UNIQUE NOT NULL,
        warehouse_id INTEGER NOT NULL,
        warehouse_type TEXT NOT NULL CHECK(warehouse_type IN ('devices', 'accessories', 'spare_parts', 'mixed')),
        status TEXT CHECK(status IN ('draft', 'in_progress', 'pending_review', 'completed', 'cancelled')) DEFAULT 'draft',

        total_items INTEGER DEFAULT 0,
        counted_items INTEGER DEFAULT 0,
        variance_items INTEGER DEFAULT 0,
        total_variance_value REAL DEFAULT 0,

        started_at TEXT,
        completed_at TEXT,

        created_by TEXT NOT NULL,
        counted_by TEXT,
        approved_by TEXT,

        notes TEXT,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT DEFAULT (datetime('now', 'localtime')),

        FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktakes_warehouse ON stocktakes(warehouse_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktakes_status ON stocktakes(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktakes_created_at ON stocktakes(created_at)`);
    console.log('[DB] ✅ Migration 44: stocktakes table created');
  } else {
    console.log('[DB] ✅ Migration 44: stocktakes table already exists');
  }

  // 2. جدول تفاصيل الجرد
  if (!existingTables.includes('stocktake_items')) {
    console.log('[DB] Migration 44: Creating stocktake_items table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS stocktake_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stocktake_id INTEGER NOT NULL,

        item_type TEXT NOT NULL CHECK(item_type IN ('device', 'accessory', 'spare_part')),
        item_id INTEGER NOT NULL,
        item_name TEXT,
        barcode TEXT,

        system_quantity INTEGER NOT NULL DEFAULT 0,
        counted_quantity INTEGER,

        unit_cost REAL DEFAULT 0,

        variance_reason TEXT,
        counted_at TEXT,
        counted_by TEXT,

        notes TEXT,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),

        FOREIGN KEY (stocktake_id) REFERENCES stocktakes(id) ON DELETE CASCADE
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktake_items_stocktake ON stocktake_items(stocktake_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktake_items_item ON stocktake_items(item_type, item_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktake_items_barcode ON stocktake_items(barcode)`);
    console.log('[DB] ✅ Migration 44: stocktake_items table created');
  } else {
    console.log('[DB] ✅ Migration 44: stocktake_items table already exists');
  }

  // 3. جدول تاريخ تعديلات الجرد
  if (!existingTables.includes('stocktake_adjustments')) {
    console.log('[DB] Migration 44: Creating stocktake_adjustments table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS stocktake_adjustments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stocktake_id INTEGER NOT NULL,
        stocktake_item_id INTEGER NOT NULL,

        item_type TEXT NOT NULL,
        item_id INTEGER NOT NULL,

        adjustment_type TEXT CHECK(adjustment_type IN ('increase', 'decrease')) NOT NULL,
        quantity INTEGER NOT NULL,

        old_quantity INTEGER NOT NULL,
        new_quantity INTEGER NOT NULL,

        reason TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),

        FOREIGN KEY (stocktake_id) REFERENCES stocktakes(id),
        FOREIGN KEY (stocktake_item_id) REFERENCES stocktake_items(id)
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktake_adjustments_stocktake ON stocktake_adjustments(stocktake_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktake_adjustments_item ON stocktake_adjustments(stocktake_item_id)`);
    console.log('[DB] ✅ Migration 44: stocktake_adjustments table created');
  } else {
    console.log('[DB] ✅ Migration 44: stocktake_adjustments table already exists');
  }

  // 4. إضافة عداد أرقام الجرد
  const stocktakeCounter = db.prepare(`SELECT * FROM invoice_counters WHERE type = 'stocktake'`).get();
  if (!stocktakeCounter) {
    console.log('[DB] Migration 44: Adding stocktake counter...');
    db.prepare(`
      INSERT OR IGNORE INTO invoice_counters (type, prefix, last_number, padding)
      VALUES ('stocktake', 'ST-', 0, 4)
    `).run();
    console.log('[DB] ✅ Migration 44: stocktake counter added');
  }

} catch (e) {
  recordMigrationFailure('[DB] Migration 44 error (stocktake tables):', e);
}

// ===== Migration 45: Add target_wallet_id for proper wallet-to-wallet transfer tracking =====
try {
  const safeTxCols = db.prepare("PRAGMA table_info(safe_transactions)").all().map(c => c.name);
  console.log('[DB] Migration 45: safe_transactions columns:', safeTxCols.join(', '));

  if (!safeTxCols.includes('target_wallet_id')) {
    console.log('[DB] Migration 45: Adding target_wallet_id column to safe_transactions...');
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN target_wallet_id INTEGER REFERENCES payment_wallets(id)").run();
    console.log('[DB] ✅ Migration 45: safe_transactions.target_wallet_id added');

    // ✅ تحديث التحويلات الموجودة: ربط target_wallet بـ target_wallet_id
    console.log('[DB] Migration 45: Updating existing transfers with target_wallet_id...');
    const transfers = db.prepare(`
      SELECT st.id, st.target_wallet, pw.id as wallet_id
      FROM safe_transactions st
      LEFT JOIN payment_wallets pw ON pw.type = st.target_wallet AND pw.is_default = 1
      WHERE st.type = 'transfer' AND st.target_wallet IS NOT NULL AND st.target_wallet_id IS NULL
    `).all();

    for (const t of transfers) {
      if (t.wallet_id) {
        db.prepare(`UPDATE safe_transactions SET target_wallet_id = ? WHERE id = ?`).run(t.wallet_id, t.id);
      }
    }
    console.log(`[DB] ✅ Migration 45: Updated ${transfers.length} existing transfers with target_wallet_id`);
  } else {
    console.log('[DB] ✅ Migration 45: safe_transactions.target_wallet_id already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 45 error (target_wallet_id):', e);
}

// ===== Migration 46: Add is_active column to clients for soft delete =====
try {
  const clientsCols = db.prepare("PRAGMA table_info(clients)").all().map(c => c.name);
  console.log('[DB] Migration 46: clients columns:', clientsCols.join(', '));

  if (!clientsCols.includes('is_active')) {
    console.log('[DB] Migration 46: Adding is_active column to clients...');
    db.prepare("ALTER TABLE clients ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1").run();
    console.log('[DB] ✅ Migration 46: clients.is_active added');
  } else {
    console.log('[DB] ✅ Migration 46: clients.is_active already exists');
  }

  if (!clientsCols.includes('deleted_at')) {
    console.log('[DB] Migration 46: Adding deleted_at column to clients...');
    db.prepare("ALTER TABLE clients ADD COLUMN deleted_at TEXT").run();
    console.log('[DB] ✅ Migration 46: clients.deleted_at added');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 46 error (clients soft delete):', e);
}

// ===== Migration 47: Create repair_parts_pos_sales table for POS sales =====
try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'repair_parts_pos_sales'").all();

  if (tables.length === 0) {
    console.log('[DB] Migration 47: Creating repair_parts_pos_sales table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_parts_pos_sales (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        part_id INTEGER NOT NULL,
        movement_id INTEGER,
        quantity INTEGER NOT NULL DEFAULT 1,
        quantity_before INTEGER,
        quantity_after INTEGER,
        unit_price REAL NOT NULL DEFAULT 0,
        total_price REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        cost_price REAL NOT NULL DEFAULT 0,
        profit REAL NOT NULL DEFAULT 0,
        discount REAL NOT NULL DEFAULT 0,
        extra_fees REAL NOT NULL DEFAULT 0,
        client_id INTEGER,
        client_name TEXT,
        client_phone TEXT,
        payment_method TEXT DEFAULT 'cash',
        payment_methods TEXT,
        notes TEXT,
        invoice_number TEXT,
        status TEXT DEFAULT 'completed',
        user_id INTEGER,
        username TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(part_id) REFERENCES repair_parts(id) ON DELETE CASCADE,
        FOREIGN KEY(movement_id) REFERENCES repair_parts_movements(id) ON DELETE SET NULL,
        FOREIGN KEY(client_id) REFERENCES clients(id) ON DELETE SET NULL
      )
    `);

    // Create indexes
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_repair_parts_pos_sales_part ON repair_parts_pos_sales(part_id);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_pos_sales_client ON repair_parts_pos_sales(client_id);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_pos_sales_date ON repair_parts_pos_sales(created_at);
      CREATE INDEX IF NOT EXISTS idx_repair_parts_pos_sales_invoice ON repair_parts_pos_sales(invoice_number);
    `);

    console.log('[DB] ✅ Migration 47: repair_parts_pos_sales table created');
  } else {
    console.log('[DB] ✅ Migration 47: repair_parts_pos_sales table already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 47 error (repair_parts_pos_sales):', e);
}

// ===== Migration 48: Add discount column to repair_parts_pos_sales =====
try {
  const cols = db.prepare("PRAGMA table_info(repair_parts_pos_sales)").all().map(c => c.name);

  if (!cols.includes('discount')) {
    console.log('[DB] Migration 48: Adding discount column to repair_parts_pos_sales...');
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN discount REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 48: discount column added');
  } else {
    console.log('[DB] ✅ Migration 48: discount column already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 48 error (repair_parts_pos_sales discount):', e);
}

// ===== Migration 49: Add discount column to accessory_movements =====
try {
  const cols = db.prepare("PRAGMA table_info(accessory_movements)").all().map(c => c.name);

  if (!cols.includes('discount')) {
    console.log('[DB] Migration 49: Adding discount column to accessory_movements...');
    db.exec(`ALTER TABLE accessory_movements ADD COLUMN discount REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 49: discount column added to accessory_movements');
  } else {
    console.log('[DB] ✅ Migration 49: discount column already exists in accessory_movements');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 49 error (accessory_movements discount):', e);
}

// ===== Migration 50: Add opening_balance column to clients =====
// هذا العمود يُستخدم لحفظ الرصيد الافتتاحي للعميل (ديون قبل استخدام النظام)
try {
  const cols = db.prepare("PRAGMA table_info(clients)").all().map(c => c.name);

  if (!cols.includes('opening_balance')) {
    console.log('[DB] Migration 50: Adding opening_balance column to clients...');
    db.exec(`ALTER TABLE clients ADD COLUMN opening_balance REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 50: opening_balance column added to clients');
  } else {
    console.log('[DB] ✅ Migration 50: opening_balance column already exists in clients');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 50 error (clients opening_balance):', e);
}

// ===== Migration 51: Add opening_balance column to suppliers =====
// هذا العمود يُستخدم لحفظ الرصيد الافتتاحي للمورد (ديون قبل استخدام النظام)
try {
  const cols = db.prepare("PRAGMA table_info(suppliers)").all().map(c => c.name);

  if (!cols.includes('opening_balance')) {
    console.log('[DB] Migration 51: Adding opening_balance column to suppliers...');
    db.exec(`ALTER TABLE suppliers ADD COLUMN opening_balance REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 51: opening_balance column added to suppliers');
  } else {
    console.log('[DB] ✅ Migration 51: opening_balance column already exists in suppliers');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 51 error (suppliers opening_balance):', e);
}

// ===== Migration 52: Add ram column to devices =====
// إضافة حقل الرام للأجهزة
try {
  const cols = db.prepare("PRAGMA table_info(devices)").all().map(c => c.name);

  if (!cols.includes('ram')) {
    console.log('[DB] Migration 52: Adding ram column to devices...');
    db.exec(`ALTER TABLE devices ADD COLUMN ram TEXT`);
    console.log('[DB] ✅ Migration 52: ram column added to devices');
  } else {
    console.log('[DB] ✅ Migration 52: ram column already exists in devices');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 52 error (devices ram):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 53: Multi-User Cash Drawer System =====
// ═════════════════════════════════════════════════════════════════════
// إضافة user_id لـ cash_ledger و shift_closings
// كل كاشير له درج كاش خاص به - التقفيل يكون per-user
// ═════════════════════════════════════════════════════════════════════
try {
  console.log('[DB] Migration 53: Adding multi-user cash drawer support...');

  // 1. إضافة user_id لجدول cash_ledger
  const cashLedgerCols53 = db.prepare("PRAGMA table_info(cash_ledger)").all().map(c => c.name);
  if (!cashLedgerCols53.includes('user_id')) {
    console.log('[DB] Migration 53: Adding user_id column to cash_ledger...');
    db.prepare("ALTER TABLE cash_ledger ADD COLUMN user_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cash_ledger_user_id ON cash_ledger(user_id)`);
    console.log('[DB] ✅ Migration 53: cash_ledger.user_id added');
  } else {
    console.log('[DB] ✅ Migration 53: cash_ledger.user_id already exists');
  }

  // 2. إضافة username لجدول cash_ledger (للعرض السريع)
  if (!cashLedgerCols53.includes('username')) {
    console.log('[DB] Migration 53: Adding username column to cash_ledger...');
    db.prepare("ALTER TABLE cash_ledger ADD COLUMN username TEXT").run();
    console.log('[DB] ✅ Migration 53: cash_ledger.username added');
  } else {
    console.log('[DB] ✅ Migration 53: cash_ledger.username already exists');
  }

  // 3. إضافة user_id لجدول shift_closings
  const shiftClosingsCols = db.prepare("PRAGMA table_info(shift_closings)").all().map(c => c.name);
  if (!shiftClosingsCols.includes('user_id')) {
    console.log('[DB] Migration 53: Adding user_id column to shift_closings...');
    db.prepare("ALTER TABLE shift_closings ADD COLUMN user_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_shift_closings_user_id ON shift_closings(user_id)`);
    console.log('[DB] ✅ Migration 53: shift_closings.user_id added');
  } else {
    console.log('[DB] ✅ Migration 53: shift_closings.user_id already exists');
  }

  // 4. إضافة حقل is_open لتتبع حالة الشفت (مفتوح/مغلق)
  if (!shiftClosingsCols.includes('is_open')) {
    console.log('[DB] Migration 53: Adding is_open column to shift_closings...');
    db.prepare("ALTER TABLE shift_closings ADD COLUMN is_open INTEGER DEFAULT 0").run();
    console.log('[DB] ✅ Migration 53: shift_closings.is_open added');
  } else {
    console.log('[DB] ✅ Migration 53: shift_closings.is_open already exists');
  }

  // 5. إضافة shift_id لجدول cash_ledger (ربط الحركة بالشفت)
  if (!cashLedgerCols53.includes('shift_id')) {
    console.log('[DB] Migration 53: Adding shift_id column to cash_ledger...');
    db.prepare("ALTER TABLE cash_ledger ADD COLUMN shift_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cash_ledger_shift_id ON cash_ledger(shift_id)`);
    console.log('[DB] ✅ Migration 53: cash_ledger.shift_id added');
  } else {
    console.log('[DB] ✅ Migration 53: cash_ledger.shift_id already exists');
  }

  // 6. إنشاء جدول user_shifts لتتبع شفتات المستخدمين النشطة
  const userShiftsExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_shifts'").get();
  if (!userShiftsExists) {
    console.log('[DB] Migration 53: Creating user_shifts table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_shifts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        opened_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        closed_at TEXT,
        opening_balance REAL NOT NULL DEFAULT 0,
        closing_balance REAL,
        status TEXT CHECK(status IN ('open', 'closed')) DEFAULT 'open',
        shift_closing_id INTEGER,
        notes TEXT,
        UNIQUE(user_id, status) -- مستخدم واحد = شفت مفتوح واحد فقط
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_user_shifts_user_id ON user_shifts(user_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_user_shifts_status ON user_shifts(status)`);
    console.log('[DB] ✅ Migration 53: user_shifts table created');
  } else {
    console.log('[DB] ✅ Migration 53: user_shifts table already exists');
  }

  console.log('[DB] ✅ Migration 53: Multi-user cash drawer system completed');
} catch (e) {
  recordMigrationFailure('[DB] Migration 53 error (multi-user cash drawer):', e);
}

// ═════════════════════════════════════════════════════════════════════
// ===== Migration 54: Add user_id to sales table =====
// ═════════════════════════════════════════════════════════════════════
// تتبع من قام بالبيع (للتقارير وتقفيل الشفتات)
// ═════════════════════════════════════════════════════════════════════
try {
  const salesCols = db.prepare("PRAGMA table_info(sales)").all().map(c => c.name);

  if (!salesCols.includes('user_id')) {
    console.log('[DB] Migration 54: Adding user_id column to sales...');
    db.prepare("ALTER TABLE sales ADD COLUMN user_id INTEGER").run();
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_user_id ON sales(user_id)`);
    console.log('[DB] ✅ Migration 54: sales.user_id added');
  } else {
    console.log('[DB] ✅ Migration 54: sales.user_id already exists');
  }

  if (!salesCols.includes('username')) {
    console.log('[DB] Migration 54: Adding username column to sales...');
    db.prepare("ALTER TABLE sales ADD COLUMN username TEXT").run();
    console.log('[DB] ✅ Migration 54: sales.username added');
  } else {
    console.log('[DB] ✅ Migration 54: sales.username already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 54 error (sales user_id):', e);
}

// ===== Migration 55: Add username to accessory_movements =====
// ✅ v1.2.3: لتتبع مبيعات الإكسسوارات حسب المستخدم
try {
  const hasUsernameCol = db.prepare(`PRAGMA table_info(accessory_movements)`).all().some(c => c.name === 'username');
  if (!hasUsernameCol) {
    console.log('[DB] Migration 55: Adding username column to accessory_movements...');
    db.prepare("ALTER TABLE accessory_movements ADD COLUMN username TEXT").run();
    console.log('[DB] ✅ Migration 55: accessory_movements.username added');
  } else {
    console.log('[DB] ✅ Migration 55: accessory_movements.username already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 55 error (accessory_movements username):', e);
}

// ===== Migration 56: Money Transfers (تحويلات الأموال) =====
// خدمة تحويل الأموال (فودافون كاش، اتصالات كاش، إلخ) مع عمولة
try {
  const hasMoneyTransfers = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='money_transfers'`).get();
  if (!hasMoneyTransfers) {
    console.log('[DB] Migration 56: Creating money_transfers table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS money_transfers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transfer_type TEXT NOT NULL,
        direction TEXT NOT NULL DEFAULT 'deposit',
        transfer_amount REAL NOT NULL,
        commission REAL NOT NULL DEFAULT 0,
        commission_rate REAL,
        customer_name TEXT,
        customer_phone TEXT,
        from_wallet_id INTEGER,
        to_wallet_id INTEGER,
        notes TEXT,
        user_id INTEGER,
        username TEXT,
        shift_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_money_transfers_type ON money_transfers(transfer_type);
      CREATE INDEX IF NOT EXISTS idx_money_transfers_date ON money_transfers(created_at);
      CREATE INDEX IF NOT EXISTS idx_money_transfers_user ON money_transfers(user_id);
    `);
    console.log('[DB] ✅ Migration 56: money_transfers table created');
  } else {
    console.log('[DB] ✅ Migration 56: money_transfers table already exists');
  }

  // إعدادات عمولة التحويلات الافتراضية
  const transferSettings = [
    ['transferCommissionRate_vodafone_cash', '10', 'transfers', 'عمولة تحويل فودافون كاش (لكل 1000 ج.م)'],
    ['transferCommissionRate_etisalat_cash', '10', 'transfers', 'عمولة تحويل اتصالات كاش (لكل 1000 ج.م)'],
    ['transferCommissionRate_orange_cash', '10', 'transfers', 'عمولة تحويل اورنج كاش (لكل 1000 ج.م)'],
    ['transferCommissionRate_we_pay', '10', 'transfers', 'عمولة تحويل وي باي (لكل 1000 ج.م)'],
    ['transferCommissionRate_instapay', '5', 'transfers', 'عمولة تحويل انستاباي (لكل 1000 ج.م)'],
    ['transferCommissionRate_other', '10', 'transfers', 'عمولة تحويل أخرى (لكل 1000 ج.م)'],
    ['transferCommissionType', 'per_1000', 'transfers', 'نوع حساب العمولة: per_1000 أو percentage أو fixed'],
    ['transferEnabled', 'true', 'transfers', 'تفعيل خدمة التحويلات']
  ];
  const insertSetting = db.prepare(`INSERT OR IGNORE INTO settings (key, value, category, description) VALUES (?, ?, ?, ?)`);
  for (const s of transferSettings) {
    insertSetting.run(s[0], s[1], s[2], s[3]);
  }
  console.log('[DB] ✅ Migration 56: Transfer settings inserted');
} catch (e) {
  recordMigrationFailure('[DB] Migration 56 error (money_transfers):', e);
}

// ===== Migration 56b: client_id في تحويلات الأموال (تحويل آجل لعميل مسجل) =====
try {
  const mtCols = db.prepare('PRAGMA table_info(money_transfers)').all().map(c => c.name);
  if (!mtCols.includes('client_id')) {
    console.log('[DB] Migration 56b: Adding client_id to money_transfers...');
    db.prepare('ALTER TABLE money_transfers ADD COLUMN client_id INTEGER NULL REFERENCES clients(id)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_money_transfers_client ON money_transfers(client_id)').run();
    console.log('[DB] ✅ Migration 56b: money_transfers.client_id added');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 56b error:', e);
}

// ===== Migration 57: Add 'refunded' to repair_tickets status CHECK constraint =====
try {
  // SQLite مش بيسمح بتعديل CHECK constraint مباشرة
  // الحل: نعمل recreate للـ table مع الـ constraint الجديدة
  const tableInfo = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='repair_tickets'").get();
  if (tableInfo && tableInfo.sql && !tableInfo.sql.includes("'refunded'")) {
    console.log('[DB] Migration 57: Adding refunded status to repair_tickets...');

    // 1. إنشاء table مؤقت بنفس البيانات
    db.exec(`CREATE TABLE IF NOT EXISTS repair_tickets_backup AS SELECT * FROM repair_tickets`);

    // 2. حذف الـ table الأصلي
    db.exec(`DROP TABLE repair_tickets`);

    // 3. إعادة إنشاء الـ table مع الـ constraint الجديدة
    const newSql = tableInfo.sql.replace(
      "('received','diagnosing','waiting_approval','in_repair','ready','delivered','cancelled')",
      "('received','diagnosing','waiting_approval','in_repair','ready','delivered','cancelled','refunded')"
    );
    db.exec(newSql);

    // 4. نقل البيانات من الـ backup
    const backupCols = db.prepare("PRAGMA table_info(repair_tickets_backup)").all().map(c => c.name);
    const targetCols = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    const commonCols = backupCols.filter(c => targetCols.includes(c)).join(', ');
    db.exec(`INSERT INTO repair_tickets (${commonCols}) SELECT ${commonCols} FROM repair_tickets_backup`);

    // 5. حذف الـ backup
    db.exec(`DROP TABLE repair_tickets_backup`);

    // 6. إعادة إنشاء الـ indexes
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_status ON repair_tickets(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_customer ON repair_tickets(customer_phone)`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_repair_tickets_barcode ON repair_tickets(barcode) WHERE barcode IS NOT NULL`);

    console.log('[DB] ✅ Migration 57: refunded status added to repair_tickets');
  } else {
    console.log('[DB] ✅ Migration 57: refunded status already exists in repair_tickets');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 57 error (refunded status):', e);
}

// ⚡ P3.2: إندكسات مفقودة على مسارات ساخنة (كانت full-scan):
//   - repair_tickets(client_id): استعلام القائمة + كشوف حساب العميل
//   - repair_tickets(original_repair_id): دمج تذاكر التعديل (self-join + WHERE)
//   - repair_parts_movements(status): مسارات المرتجعات/الإرجاع
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_client_id ON repair_tickets(client_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_original_repair_id ON repair_tickets(original_repair_id)`);
  // ⚠️ عمود `repair_parts_movements.status` بتضيفه Migration 63 اللي ترتيبها **بعد**
  //    الكتلة دي، فعلى أي قاعدة جديدة الإندكس كان بيفشل بـ"no such column: status"
  //    ويتسجل كخطأ ميجريشن، والإندكس نفسه يفضل ناقص طول الجلسة الأولى (المسار
  //    يفضل full-scan) وما يتعملش غير في التشغيلة اللي بعدها. الإندكس دلوقتي
  //    بيتعمل هنا لو العمود موجود، و M63 بتعمله بنفسها أول ما تضيف العمود.
  const rpmStatusExists = db.prepare(`PRAGMA table_info(repair_parts_movements)`).all().some(c => c.name === 'status');
  if (rpmStatusExists) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_parts_movements_status ON repair_parts_movements(status)`);
  }
  console.log('[DB] ✅ P3.2: hot-path repair indexes ensured');
} catch (e) {
  recordMigrationFailure('[DB] P3.2 index error:', e);
}

// ===== Migration 58: Remove repair refund entries from cash_ledger =====
try {
  const hasRepairRefundInCashLedger = db.prepare(`
    SELECT COUNT(*) as cnt FROM cash_ledger
    WHERE (ref = 'repair_refund') OR (ref = 'safe_withdraw' AND note LIKE '%مرتجع صيانة%')
  `).get();
  if (hasRepairRefundInCashLedger.cnt > 0) {
    console.log('[DB] Migration 58: Removing repair refund entries from cash_ledger...');
    db.prepare(`DELETE FROM cash_ledger WHERE ref = 'repair_refund'`).run();
    db.prepare(`DELETE FROM cash_ledger WHERE ref = 'safe_withdraw' AND note LIKE '%مرتجع صيانة%'`).run();
    console.log('[DB] ✅ Migration 58: Removed repair refund entries from cash_ledger');
  } else {
    console.log('[DB] ✅ Migration 58: No repair refund entries in cash_ledger');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 58 error:', e);
}

// ===== Migration 59: Add return/refund columns to repair_parts_pos_sales =====
try {
  const cols59 = db.prepare("PRAGMA table_info(repair_parts_pos_sales)").all().map(c => c.name);

  if (!cols59.includes('status')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'`);
    console.log('[DB] Migration 59: status column added');
  }
  if (!cols59.includes('refund_amount')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN refund_amount REAL NOT NULL DEFAULT 0`);
    console.log('[DB] Migration 59: refund_amount column added');
  }
  if (!cols59.includes('return_reason')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN return_reason TEXT`);
    console.log('[DB] Migration 59: return_reason column added');
  }
  if (!cols59.includes('returned_at')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN returned_at TEXT`);
    console.log('[DB] Migration 59: returned_at column added');
  }
  if (!cols59.includes('returned_quantity')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN returned_quantity INTEGER NOT NULL DEFAULT 0`);
    console.log('[DB] Migration 59: returned_quantity column added');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 59 error:', e);
}

// ===== Migration 60: Fix NULL wallet_id in safe_transactions =====
// السجلات القديمة اللي اتسجلت بدون wallet_id بتظهر في كل المحافظ من نفس النوع
// الحل: ربطها بالمحفظة الافتراضية لنوعها
//
// 🔴 **بفرع الصف.** النسخة القديمة كانت بتاخد أول محفظة افتراضية من النوع **في أي
//    فرع** وبتشتغل مع كل إقلاع — وتقفيل يوم الصيانة لسه بيكتب من غير wallet_id
//    (اتصلح في نفس اليوم)، فصفوف فرع طنطا كانت بتتربط بكاش الفرع الرئيسي وتقع من
//    تفصيل محافظ طنطا (الداتابيز التجريبية 2026-11-10: 5,100 ج). دلوقتي:
//    1) الصف من غير wallet_id → الافتراضية **من نوعه في فرعه** (لو مفيش، يفضل NULL:
//       الأرصدة بتحسبه أصلاً للافتراضية من نوعه في فرعه، والإقلاع الجاي يربطه).
//    2) إصلاح اللي اتعمل قبل كده: صف على محفظة **فرع تاني** → محفظة من نفس النوع في
//       فرعه. ده عمره ما يحصل في محل بفرع واحد (كل المحافظ فرع 1).
//    3) بقايا ensureWalletId القديمة: صف نوعه بنك/محفظة إلكترونية وهو على **محفظة
//       كاش** من فرعه، والفرع فيه محفظة من نوعه → تتنقل لها. إجمالي الفرع ثابت،
//       والفلوس بترجع للمحفظة اللي اتقبضت عليها فعلاً.
//    نفس الكلام على cash_ledger (الدرج) — نفس البجين كتبوا فيه.
//    إحنا جوّه نافذة الترقيات (applying = 1) فحارس ملكية الفروع ساكت، وكل جهاز
//    بيوصل لنفس النتيجة على نسخته (أرقام المحافظ واحدة على كل الأجهزة).
const _m60HasBranch = (t) => {
  try { return db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === 'branch_id'); } catch (_) { return false; }
};
if (_m60HasBranch('safe_transactions') && _m60HasBranch('payment_wallets')) try {
  const OWN = (t) => `(SELECT w.id FROM payment_wallets w WHERE w.branch_id = ${t}.branch_id AND w.type = ${t}.wallet_type
                        AND w.is_active = 1 ORDER BY w.is_default DESC, w.id LIMIT 1)`;
  for (const t of ['safe_transactions', 'cash_ledger']) {
    if (!_m60HasBranch(t)) continue;
    const linked = db.prepare(`UPDATE ${t} SET wallet_id = ${OWN(t)}
      WHERE wallet_id IS NULL AND wallet_type IN ('cash','mobile_wallet','bank') AND ${OWN(t)} IS NOT NULL`).run().changes;
    const foreign = db.prepare(`UPDATE ${t} SET wallet_id = ${OWN(t)}
      WHERE wallet_type IN ('cash','mobile_wallet','bank')
        AND EXISTS (SELECT 1 FROM payment_wallets w WHERE w.id = ${t}.wallet_id AND w.branch_id <> ${t}.branch_id)`).run().changes;
    const mixed = db.prepare(`UPDATE ${t} SET wallet_id = ${OWN(t)}
      WHERE wallet_type IN ('mobile_wallet','bank')
        AND EXISTS (SELECT 1 FROM payment_wallets w WHERE w.id = ${t}.wallet_id AND w.branch_id = ${t}.branch_id AND w.type = 'cash')
        AND ${OWN(t)} IS NOT NULL`).run().changes;
    if (linked || foreign || mixed) {
      console.log(`[DB] ✅ Migration 60 (${t}): ربط ${linked} صف بمحفظة فرعه · ${foreign} كانوا على محفظة فرع تاني · ${mixed} كانوا على كاش وهم بنك/محفظة`);
    }
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 60 error (branch-aware wallet_id):', e);
}
else try {
  // قاعدة قبل أعمدة الفروع (M136): فرع واحد — السلوك القديم
  const nullWalletCount = db.prepare(`
    SELECT COUNT(*) as cnt FROM safe_transactions WHERE wallet_id IS NULL AND wallet_type IS NOT NULL
  `).get().cnt;

  if (nullWalletCount > 0) {
    console.log(`[DB] Migration 60: Fixing ${nullWalletCount} safe_transactions with NULL wallet_id...`);

    const walletTypes = ['cash', 'mobile_wallet', 'bank'];
    for (const wType of walletTypes) {
      const defaultWallet = db.prepare(`
        SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND is_active = 1 LIMIT 1
      `).get(wType);

      if (defaultWallet) {
        const updated = db.prepare(`
          UPDATE safe_transactions SET wallet_id = ? WHERE wallet_id IS NULL AND wallet_type = ?
        `).run(defaultWallet.id, wType);
        if (updated.changes > 0) {
          console.log(`[DB] ✅ Migration 60: Updated ${updated.changes} records for wallet_type='${wType}' → wallet_id=${defaultWallet.id}`);
        }
      }
    }

    console.log('[DB] ✅ Migration 60: NULL wallet_id fix completed');
  } else {
    console.log('[DB] ✅ Migration 60: No NULL wallet_id records to fix');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 60 error (fix NULL wallet_id):', e);
}

// ===== Migration 61: Fix shift closings that incorrectly recorded client payments as sales revenue =====
// المشكلة: تحصيلات العملاء من POS كانت بتتحسب مرتين:
// 1. مرة كـ "إيرادات مبيعات نقدي" (غلط - التحصيلات مش مبيعات)
// 2. مرة كـ "عجز كاش" (بسبب الحساب المزدوج)
// الإصلاح: تحويل المبلغ الزيادة من "إيرادات مبيعات" إلى "تحصيل ديون" + إلغاء العجز الوهمي
try {
  // جلب كل الشفتات المقفلة
  const allClosings = db.prepare(`
    SELECT id, shift_date, closed_at, closed_by, user_id,
           sales_cash, sales_card, sales_transfer, sales_total,
           expected_cash, actual_cash, cash_difference, total_to_safe
    FROM shift_closings
    WHERE status = 'completed'
    ORDER BY closed_at ASC
  `).all();

  let fixedCount = 0;

  for (let i = 0; i < allClosings.length; i++) {
    const closing = allClosings[i];
    const prevClosing = i > 0 ? allClosings[i - 1] : null;

    // جلب تحصيلات العملاء من cash_ledger لهذا الشفت
    let clientPaymentsQuery = `
      SELECT
        COALESCE(SUM(CASE WHEN wallet_type = 'cash' OR wallet_type IS NULL THEN amount ELSE 0 END), 0) as cash_total,
        COALESCE(SUM(CASE WHEN wallet_type = 'mobile_wallet' THEN amount ELSE 0 END), 0) as mobile_total,
        COALESCE(SUM(CASE WHEN wallet_type = 'bank' THEN amount ELSE 0 END), 0) as bank_total,
        COALESCE(SUM(amount), 0) as total
      FROM cash_ledger
      WHERE kind = 'in' AND ref LIKE 'client_payment_%'
    `;
    const params = [];

    // فلترة حسب المستخدم لو موجود
    if (closing.user_id) {
      clientPaymentsQuery += ` AND user_id = ?`;
      params.push(closing.user_id);
    }

    // فلترة حسب الفترة الزمنية
    if (prevClosing) {
      clientPaymentsQuery += ` AND datetime(created_at) > datetime(?)`;
      params.push(prevClosing.closed_at);
    }
    clientPaymentsQuery += ` AND datetime(created_at) <= datetime(?)`;
    params.push(closing.closed_at);

    const clientPayments = db.prepare(clientPaymentsQuery).get(...params);

    if (!clientPayments || clientPayments.total <= 0) continue;

    // تحقق: هل فيه قيد "تحصيل ديون" مسجل بالفعل لهذا الشفت؟ (يعني الإصلاح اتطبق قبل كده)
    const existingDebtCollection = db.prepare(`
      SELECT COUNT(*) as cnt FROM safe_transactions
      WHERE reference_type = 'shift_closing' AND reference_id = ?
        AND category LIKE 'تحصيل ديون%'
    `).get(closing.id).cnt;

    if (existingDebtCollection > 0) continue; // ✅ الشفت ده مصلح بالفعل

    console.log(`[DB] Migration 61: Fixing shift #${closing.id} (${closing.shift_date}) - client payments: ${clientPayments.total}`);

    // ---- إصلاح قيود الخزنة ----
    const fixTransaction = db.transaction(() => {
      // 1. تخفيض "إيرادات مبيعات نقدي" بمبلغ التحصيلات الكاش
      if (clientPayments.cash_total > 0) {
        const salesCashEntry = db.prepare(`
          SELECT id, amount FROM safe_transactions
          WHERE reference_type = 'shift_closing' AND reference_id = ?
            AND type = 'deposit' AND (
              category LIKE 'إيرادات مبيعات أجهزة (نقدي)%'
              OR category = 'إيرادات مبيعات نقدي'
            )
          ORDER BY amount DESC LIMIT 1
        `).get(closing.id);

        if (salesCashEntry) {
          const newAmount = salesCashEntry.amount - clientPayments.cash_total;
          if (newAmount > 0) {
            db.prepare(`UPDATE safe_transactions SET amount = ? WHERE id = ?`).run(newAmount, salesCashEntry.id);
          } else if (newAmount === 0) {
            db.prepare(`DELETE FROM safe_transactions WHERE id = ?`).run(salesCashEntry.id);
          } else {
            // المبلغ أكبر من المبيعات (يعني كل المبلغ تحصيلات)
            db.prepare(`DELETE FROM safe_transactions WHERE id = ?`).run(salesCashEntry.id);
          }
        }
      }

      // 2. تخفيض "إيرادات مبيعات محفظة" بمبلغ التحصيلات المحفظة
      if (clientPayments.mobile_total > 0) {
        const salesMobileEntry = db.prepare(`
          SELECT id, amount FROM safe_transactions
          WHERE reference_type = 'shift_closing' AND reference_id = ?
            AND type = 'deposit' AND (
              category LIKE 'إيرادات مبيعات أجهزة (محفظة)%'
              OR category = 'إيرادات مبيعات محفظة'
            )
          ORDER BY amount DESC LIMIT 1
        `).get(closing.id);

        if (salesMobileEntry) {
          const newAmount = salesMobileEntry.amount - clientPayments.mobile_total;
          if (newAmount > 0) {
            db.prepare(`UPDATE safe_transactions SET amount = ? WHERE id = ?`).run(newAmount, salesMobileEntry.id);
          } else {
            db.prepare(`DELETE FROM safe_transactions WHERE id = ?`).run(salesMobileEntry.id);
          }
        }
      }

      // 3. تخفيض "إيرادات مبيعات تحويل" بمبلغ التحصيلات البنكية
      if (clientPayments.bank_total > 0) {
        const salesBankEntry = db.prepare(`
          SELECT id, amount FROM safe_transactions
          WHERE reference_type = 'shift_closing' AND reference_id = ?
            AND type = 'deposit' AND (
              category LIKE 'إيرادات مبيعات أجهزة (تحويل)%'
              OR category = 'إيرادات مبيعات تحويل'
            )
          ORDER BY amount DESC LIMIT 1
        `).get(closing.id);

        if (salesBankEntry) {
          const newAmount = salesBankEntry.amount - clientPayments.bank_total;
          if (newAmount > 0) {
            db.prepare(`UPDATE safe_transactions SET amount = ? WHERE id = ?`).run(newAmount, salesBankEntry.id);
          } else {
            db.prepare(`DELETE FROM safe_transactions WHERE id = ?`).run(salesBankEntry.id);
          }
        }
      }

      // 4. إنشاء قيد "تحصيل ديون" صحيح
      const getDefaultWallet = (type) => db.prepare(
        `SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
      ).get(type);

      if (clientPayments.cash_total > 0) {
        const w = getDefaultWallet('cash');
        db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'تحصيل ديون (نقدي)', ?, 'cash', 'cash', ?, 'shift_closing', ?, ?)
        `).run(clientPayments.cash_total, `إصلاح تقفيل شفت ${closing.shift_date} - تحصيل ديون عملاء كاش`, w?.id || null, closing.id, closing.closed_by);
      }
      if (clientPayments.mobile_total > 0) {
        const w = getDefaultWallet('mobile_wallet');
        db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'تحصيل ديون (محفظة)', ?, 'card', 'mobile_wallet', ?, 'shift_closing', ?, ?)
        `).run(clientPayments.mobile_total, `إصلاح تقفيل شفت ${closing.shift_date} - تحصيل ديون عملاء محفظة`, w?.id || null, closing.id, closing.closed_by);
      }
      if (clientPayments.bank_total > 0) {
        const w = getDefaultWallet('bank');
        db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'تحصيل ديون (تحويل)', ?, 'transfer', 'bank', ?, 'shift_closing', ?, ?)
        `).run(clientPayments.bank_total, `إصلاح تقفيل شفت ${closing.shift_date} - تحصيل ديون عملاء بنك`, w?.id || null, closing.id, closing.closed_by);
      }

      // 5. إصلاح قيد "عجز كاش" الوهمي
      // العجز الوهمي = التحصيلات كانت بتتحسب كإيداعات يدوية (depositsTotalCash) بالإضافة للمبيعات
      // فـ expectedCash كان أعلى من الفعلي بمبلغ التحصيلات → عجز وهمي
      // الإصلاح: نخفض قيد العجز بمبلغ التحصيلات أو نحذفه لو العجز كله وهمي
      const deficitEntry = db.prepare(`
        SELECT id, amount FROM safe_transactions
        WHERE reference_type = 'shift_closing' AND reference_id = ?
          AND type = 'expense' AND category = 'عجز كاش'
        LIMIT 1
      `).get(closing.id);

      if (deficitEntry) {
        // العجز الوهمي = مبلغ التحصيلات (لأن التحصيلات اتحسبت مرتين)
        const fakeDeficit = clientPayments.cash_total; // العجز الوهمي بسبب التحصيلات الكاش
        const realDeficit = deficitEntry.amount - fakeDeficit;

        if (realDeficit > 0) {
          // فيه عجز حقيقي + عجز وهمي → نخفض بس
          db.prepare(`UPDATE safe_transactions SET amount = ? WHERE id = ?`).run(realDeficit, deficitEntry.id);
          console.log(`[DB]   → Reduced deficit from ${deficitEntry.amount} to ${realDeficit}`);
        } else {
          // العجز كله وهمي أو فيه زيادة → نحذف قيد العجز
          db.prepare(`DELETE FROM safe_transactions WHERE id = ?`).run(deficitEntry.id);
          console.log(`[DB]   → Removed fake deficit of ${deficitEntry.amount}`);

          // لو العجز كان أقل من التحصيلات، يبقى كان فيه زيادة حقيقية
          if (realDeficit < 0) {
            // فيه زيادة كاش حقيقية كانت مخبية تحت العجز الوهمي
            const surplusAmount = Math.abs(realDeficit);
            const w = getDefaultWallet('cash');
            db.prepare(`
              INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
              VALUES ('deposit', ?, 'زيادة كاش', ?, 'cash', 'cash', ?, 'shift_closing', ?, ?)
            `).run(surplusAmount, `إصلاح تقفيل شفت ${closing.shift_date} - زيادة كاش بعد تصحيح التحصيلات`, w?.id || null, closing.id, closing.closed_by);
            console.log(`[DB]   → Created surplus entry of ${surplusAmount}`);
          }
        }
      }

      // 6. إصلاح قيد "إيرادات مبيعات نقدي" الناتج عن الإيداعات الوهمية
      // كانت التحصيلات بتتحسب كإيداعات يدوية (depositsTotalCash) في الفرونت
      // وده بيتسجل كـ "إيداعات درج الكاش" في الخزنة
      const depositsEntry = db.prepare(`
        SELECT id, amount FROM safe_transactions
        WHERE reference_type = 'shift_closing' AND reference_id = ?
          AND type = 'deposit' AND category = 'إيداعات درج الكاش'
        LIMIT 1
      `).get(closing.id);

      if (depositsEntry) {
        const realDeposits = depositsEntry.amount - clientPayments.total;
        if (realDeposits > 0) {
          db.prepare(`UPDATE safe_transactions SET amount = ? WHERE id = ?`).run(realDeposits, depositsEntry.id);
          console.log(`[DB]   → Reduced deposits entry from ${depositsEntry.amount} to ${realDeposits}`);
        } else if (realDeposits <= 0) {
          db.prepare(`DELETE FROM safe_transactions WHERE id = ?`).run(depositsEntry.id);
          console.log(`[DB]   → Removed fake deposits entry of ${depositsEntry.amount}`);
        }
      }

      // 7. تحديث سجل الشفت (shift_closings)
      // sales_cash يتخفض بمبلغ التحصيلات الكاش (لأنها مش مبيعات)
      const newSalesCash = Math.max(0, closing.sales_cash - clientPayments.cash_total);
      const newSalesCard = Math.max(0, closing.sales_card - clientPayments.mobile_total);
      const newSalesTransfer = Math.max(0, closing.sales_transfer - clientPayments.bank_total);
      const newSalesTotal = newSalesCash + newSalesCard + newSalesTransfer;
      // expected_cash يتخفض بمبلغ التحصيلات (لأنها كانت محسوبة مرتين)
      const newExpectedCash = closing.expected_cash - clientPayments.cash_total;
      const newCashDifference = closing.actual_cash - newExpectedCash;

      db.prepare(`
        UPDATE shift_closings SET
          sales_cash = ?, sales_card = ?, sales_transfer = ?, sales_total = ?,
          expected_cash = ?, cash_difference = ?
        WHERE id = ?
      `).run(newSalesCash, newSalesCard, newSalesTransfer, newSalesTotal, newExpectedCash, newCashDifference, closing.id);

      console.log(`[DB] ✅ Migration 61: Fixed shift #${closing.id} - client payments: ${clientPayments.total}, new sales_total: ${newSalesTotal}`);
    });

    fixTransaction();
    fixedCount++;
  }

  if (fixedCount > 0) {
    console.log(`[DB] ✅ Migration 61: Fixed ${fixedCount} shift closings with incorrect client payment recording`);
  } else {
    console.log('[DB] ✅ Migration 61: No shift closings need fixing (no client payments found or already fixed)');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 61 error (fix client payments in shift closings):', e);
}

// ===== Migration 62: Fix client_payment entries with null user_id in cash_ledger =====
// المشكلة: كود تحصيل العملاء كان بيستخدم authCheck.user (غير موجود) بدل authCheck.session
// ده كان بيخلي user_id = null في cash_ledger → drawer-wallets-balance بيفلتر بالـ user_id فمش بيلاقي الـ entries
// النتيجة: درج الكاش بيظهر 0 رغم وجود تحصيلات → عجز وهمي في الخزنة
try {
  const nullUserEntries = db.prepare(`
    SELECT cl.*, us.user_id as shift_user_id
    FROM cash_ledger cl
    LEFT JOIN user_shifts us ON datetime(cl.created_at)
      BETWEEN datetime(us.opened_at) AND datetime(COALESCE(us.closed_at, datetime('now', 'localtime')))
    WHERE cl.ref LIKE 'client_payment_%' AND cl.user_id IS NULL
  `).all();

  if (nullUserEntries.length > 0) {
    console.log(`[DB] Migration 62: Found ${nullUserEntries.length} client_payment entries with null user_id`);

    const updateStmt = db.prepare(`UPDATE cash_ledger SET user_id = ?, username = ? WHERE id = ?`);
    let fixedCount = 0;

    const fixTx = db.transaction(() => {
      for (const entry of nullUserEntries) {
        // محاولة تحديد الـ user من الشفت أو من أول مستخدم نشط
        let userId = entry.shift_user_id;
        let username = null;

        if (userId) {
          const user = db.prepare(`SELECT username FROM users WHERE id = ?`).get(userId);
          username = user?.username || null;
        }

        // fallback: لو مفيش shift مطابق، نستخدم أول مستخدم نشط (غالباً المدير)
        if (!userId) {
          const firstUser = db.prepare(`SELECT id, username FROM users WHERE is_active = 1 ORDER BY id ASC LIMIT 1`).get();
          if (firstUser) {
            userId = firstUser.id;
            username = firstUser.username;
          }
        }

        if (userId) {
          updateStmt.run(userId, username, entry.id);
          fixedCount++;
        }
      }
    });
    fixTx();

    console.log(`[DB] ✅ Migration 62: Fixed ${fixedCount} client_payment entries with null user_id`);
  } else {
    console.log('[DB] ✅ Migration 62: No client_payment entries with null user_id found');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 62 error (fix null user_id in client payments):', e);
}

// ===== Migration 63: Add reference_type, reference_id, supplier_id to repair_parts_movements =====
// Fix double-counting: invoice-created movements were appearing as quick purchases
try {
  const rpmCols = db.prepare(`PRAGMA table_info(repair_parts_movements)`).all().map(c => c.name);

  if (!rpmCols.includes('reference_type')) {
    console.log('[DB] Migration 63: Adding reference_type column to repair_parts_movements...');
    db.exec(`ALTER TABLE repair_parts_movements ADD COLUMN reference_type TEXT`);
    console.log('[DB] ✅ Migration 63: repair_parts_movements.reference_type added');
  }

  if (!rpmCols.includes('reference_id')) {
    console.log('[DB] Migration 63: Adding reference_id column to repair_parts_movements...');
    db.exec(`ALTER TABLE repair_parts_movements ADD COLUMN reference_id INTEGER`);
    console.log('[DB] ✅ Migration 63: repair_parts_movements.reference_id added');
  }

  if (!rpmCols.includes('supplier_id')) {
    console.log('[DB] Migration 63: Adding supplier_id column to repair_parts_movements...');
    db.exec(`ALTER TABLE repair_parts_movements ADD COLUMN supplier_id INTEGER`);
    console.log('[DB] ✅ Migration 63: repair_parts_movements.supplier_id added');
  }

  if (!rpmCols.includes('status')) {
    console.log('[DB] Migration 63: Adding status column to repair_parts_movements...');
    db.exec(`ALTER TABLE repair_parts_movements ADD COLUMN status TEXT DEFAULT 'completed'`);
    console.log('[DB] ✅ Migration 63: repair_parts_movements.status added');
  }
  // إندكس P3.2 بيتعمل هنا كمان عشان القاعدة الجديدة تخرج من التهيئة الأولى وهو
  // موجود — كتلة P3.2 فوق بترتيبها قبل الميجريشن دي.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_parts_movements_status ON repair_parts_movements(status)`);

  // Backfill existing data
  const migrationFlag63 = db.prepare(`SELECT value FROM app_settings WHERE key = 'migration_63_rpm_reference'`).get();
  if (!migrationFlag63) {
    console.log('[DB] Migration 63: Backfilling reference_type for existing movements...');

    // Tag invoice-linked movements by note pattern
    const invoiceResult = db.prepare(`UPDATE repair_parts_movements SET reference_type = 'invoice' WHERE note LIKE 'فاتورة توريد%' AND reference_type IS NULL`).run();
    console.log(`[DB] Migration 63: Tagged ${invoiceResult.changes} invoice movements`);

    // Tag quick purchases (type='in' without invoice tag)
    const quickResult = db.prepare(`UPDATE repair_parts_movements SET reference_type = 'quick' WHERE type = 'in' AND reference_type IS NULL`).run();
    console.log(`[DB] Migration 63: Tagged ${quickResult.changes} quick purchase movements`);

    // Backfill supplier_id from supplier_transactions for existing quick purchases
    const movements = db.prepare(`
      SELECT rpm.id, st.supplier_id
      FROM repair_parts_movements rpm
      JOIN supplier_transactions st ON st.reference_type = 'repair_parts_purchase' AND st.reference_id = rpm.id AND st.type = 'purchase'
      WHERE rpm.supplier_id IS NULL
    `).all();
    if (movements.length > 0) {
      const updateStmt = db.prepare(`UPDATE repair_parts_movements SET supplier_id = ? WHERE id = ?`);
      for (const m of movements) {
        updateStmt.run(m.supplier_id, m.id);
      }
      console.log(`[DB] Migration 63: Backfilled supplier_id for ${movements.length} movements`);
    }

    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('migration_63_rpm_reference', 'done')`).run();
    console.log('[DB] ✅ Migration 63: Backfill completed');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 63 error (repair_parts_movements reference columns):', e);
}

// ===== Migration 64: repair_day_closings table (ensure exists) =====
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS repair_day_closings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      closing_date TEXT NOT NULL,
      new_tickets INTEGER DEFAULT 0,
      delivered_tickets INTEGER DEFAULT 0,
      cancelled_tickets INTEGER DEFAULT 0,
      open_tickets INTEGER DEFAULT 0,
      revenue REAL DEFAULT 0,
      collections REAL DEFAULT 0,
      cash_total REAL DEFAULT 0,
      mobile_wallet_total REAL DEFAULT 0,
      bank_total REAL DEFAULT 0,
      parts_cost REAL DEFAULT 0,
      damaged_parts_loss REAL DEFAULT 0,
      net_profit REAL DEFAULT 0,
      notes TEXT,
      closed_at TEXT DEFAULT (datetime('now', 'localtime')),
      closed_by TEXT,
      reopened_at TEXT,
      reopened_by TEXT,
      reopened_reason TEXT
    )
  `);
} catch(e) {
  recordMigrationFailure('[DB] Migration 64a error (repair_day_closings):', e);
}

// ===== Migration 64b: ensure damaged_parts_loss column on existing repair_day_closings =====
// 🔧 P0: العمود ده كان ناقص في الـDBs اللي اتعملت قبل إضافته، والـ close-day INSERT بيطلبه
// → تقفيل يومية الصيانة كان بيرمي دايماً (نموذج الصيانة المؤجّل كله كان معطّل). نضيفه idempotent.
try {
  const rdcCols = db.prepare(`PRAGMA table_info(repair_day_closings)`).all().map(c => c.name);
  if (!rdcCols.includes('damaged_parts_loss')) {
    db.exec(`ALTER TABLE repair_day_closings ADD COLUMN damaged_parts_loss REAL DEFAULT 0`);
    console.log('[DB] ✅ Migration 64b: added damaged_parts_loss to repair_day_closings');
  }
} catch(e) {
  recordMigrationFailure('[DB] Migration 64b error (damaged_parts_loss):', e);
}

// ===== Migration 65: sync_state table for Supabase sync =====
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_state (
      table_name TEXT PRIMARY KEY,
      last_sync_at TEXT,
      last_success_at TEXT,
      last_error TEXT,
      synced_count INTEGER DEFAULT 0
    )
  `);
} catch(e) {
  recordMigrationFailure('[DB] Migration 64 error (sync_state table):', e);
}

// ===== Migration 66: Recreate stocktake tables with simplified statuses =====
try {
  // Check if we need to migrate (old table has draft/pending_review statuses)
  const stTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'stocktakes'").all();
  let needsMigration = false;

  if (stTables.length > 0) {
    // Check if old statuses exist
    const oldRows = db.prepare("SELECT COUNT(*) as c FROM stocktakes WHERE status IN ('draft', 'pending_review')").get();
    // Also check the CHECK constraint by trying to detect old schema
    const tableInfo = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'stocktakes'").get();
    if (tableInfo && tableInfo.sql && tableInfo.sql.includes('draft')) {
      needsMigration = true;
    }
  } else {
    needsMigration = true; // Table doesn't exist yet
  }

  if (needsMigration) {
    console.log('[DB] Migration 66: Recreating stocktake tables with simplified statuses...');

    db.exec(`
      DROP TABLE IF EXISTS stocktake_adjustments;
      DROP TABLE IF EXISTS stocktake_items;
      DROP TABLE IF EXISTS stocktakes;

      CREATE TABLE stocktakes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stocktake_no TEXT UNIQUE,
        warehouse_id INTEGER,
        warehouse_type TEXT CHECK(warehouse_type IN ('devices', 'accessories', 'spare_parts', 'mixed')),
        status TEXT CHECK(status IN ('in_progress', 'completed', 'cancelled')) DEFAULT 'in_progress',
        total_items INTEGER DEFAULT 0,
        counted_items INTEGER DEFAULT 0,
        variance_items INTEGER DEFAULT 0,
        total_variance_value REAL DEFAULT 0,
        started_at TEXT DEFAULT (datetime('now', 'localtime')),
        completed_at TEXT,
        created_by TEXT,
        counted_by TEXT,
        approved_by TEXT,
        notes TEXT,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL
      );

      CREATE TABLE stocktake_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stocktake_id INTEGER NOT NULL,
        item_type TEXT CHECK(item_type IN ('device', 'accessory', 'spare_part')),
        item_id INTEGER,
        item_name TEXT,
        barcode TEXT,
        system_quantity INTEGER DEFAULT 0,
        counted_quantity INTEGER,
        unit_cost REAL DEFAULT 0,
        variance_reason TEXT,
        counted_at TEXT,
        counted_by TEXT,
        notes TEXT,
        FOREIGN KEY(stocktake_id) REFERENCES stocktakes(id) ON DELETE CASCADE
      );

      CREATE TABLE stocktake_adjustments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stocktake_id INTEGER,
        stocktake_item_id INTEGER,
        item_type TEXT,
        item_id INTEGER,
        adjustment_type TEXT CHECK(adjustment_type IN ('increase', 'decrease')),
        quantity INTEGER DEFAULT 0,
        old_quantity INTEGER DEFAULT 0,
        new_quantity INTEGER DEFAULT 0,
        reason TEXT,
        created_by TEXT,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY(stocktake_id) REFERENCES stocktakes(id) ON DELETE CASCADE,
        FOREIGN KEY(stocktake_item_id) REFERENCES stocktake_items(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_stocktake_items_stocktake ON stocktake_items(stocktake_id);
      CREATE INDEX IF NOT EXISTS idx_stocktake_items_barcode ON stocktake_items(barcode);
      CREATE INDEX IF NOT EXISTS idx_stocktake_adjustments_stocktake ON stocktake_adjustments(stocktake_id);
    `);

    // Reset the stocktake counter
    // ⚠️ كان DELETE **من غير إعادة إنشاء**: Migration 44 (اللي بتضيف العداد) ترتيبها
    //    قبل دي، فالقاعدة الجديدة كانت بتخلص التهيئة الأولى **من غير عداد جرد خالص**،
    //    وما بيرجعش غير في التشغيلة اللي بعدها. من غير عداد، `last_number` بيفضل صفر
    //    فكل جرد بياخد رقم ST-YYYYMM-0001 والجرد التاني في نفس الشهر بيقع على قيد
    //    UNIQUE على `stocktakes.stocktake_no`. وعلى قاعدة فيها فروع، الحذف كان بيشيل
    //    عدادات كل الفروع (مفيش فلتر فرع) وإعادة الإنشاء بترجّع صف واحد بس.
    //    الحل: نحتفظ بالصفوف زي ما هي ونصفّر `last_number` فقط — ده هو المقصود بالـreset.
    {
      const icCols = db.prepare("PRAGMA table_info(invoice_counters)").all().map(c => c.name);
      const existingStocktakeCounters = db.prepare("SELECT * FROM invoice_counters WHERE type = 'stocktake'").all();
      db.prepare("DELETE FROM invoice_counters WHERE type = 'stocktake'").run();

      if (existingStocktakeCounters.length > 0) {
        for (const row of existingStocktakeCounters) {
          if (icCols.includes('branch_id')) {
            db.prepare(`
              INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
              VALUES (?, 'stocktake', ?, 0, ?)
            `).run(row.branch_id == null ? 1 : row.branch_id, row.prefix || 'ST-', row.padding || 4);
          } else {
            db.prepare(`
              INSERT OR IGNORE INTO invoice_counters (type, prefix, last_number, padding)
              VALUES ('stocktake', ?, 0, ?)
            `).run(row.prefix || 'ST-', row.padding || 4);
          }
        }
      } else if (icCols.includes('branch_id')) {
        db.prepare(`
          INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
          VALUES (1, 'stocktake', 'ST-', 0, 4)
        `).run();
      } else {
        db.prepare(`
          INSERT OR IGNORE INTO invoice_counters (type, prefix, last_number, padding)
          VALUES ('stocktake', 'ST-', 0, 4)
        `).run();
      }
    }

    console.log('[DB] ✅ Migration 66: Stocktake tables recreated with simplified statuses');
  } else {
    console.log('[DB] ✅ Migration 66: Stocktake tables already have new schema');
  }
} catch(e) {
  recordMigrationFailure('[DB] Migration 66 error:', e);
}

// ===== Migration 67: Add discount fields to repair_tickets =====
try {
  const repairCols67 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
  if (!repairCols67.includes('discount_type')) {
    db.exec(`
      ALTER TABLE repair_tickets ADD COLUMN discount_type TEXT DEFAULT NULL;
      ALTER TABLE repair_tickets ADD COLUMN discount_value REAL DEFAULT 0;
    `);
    console.log('[DB] ✅ Migration 67: Added discount fields to repair_tickets');
  }
} catch(e) {
  recordMigrationFailure('[DB] Migration 67 error:', e);
}

// ===== Migration 68: Fix reminders category CHECK to include 'task' =====
try {
  // SQLite لا يدعم تعديل CHECK constraints مباشرة - نحتاج إعادة إنشاء الجدول
  //
  // ⚠️ الحارس كان `if (catCol)` — وعمود `category` **موجود دايماً**، يعني
  //    الميجريشن ده كان بيعيد بناء الجدول **كل مرة البرنامج بيفتح**. كان
  //    مهدور بس غير ضار… لحد ما `branch_id` اتضاف (Migration 136): ساعتها
  //    `SELECT *` بقى بيرجّع 14 عمود لجدول بـ13 → الميجريشن بيفشل كل إقلاع
  //    ويسيب جدول `reminders_new` يتيم وراه.
  //    الحارس الصح: نعيد البناء **بس** لو الـCHECK القديم لسه موجود فعلاً،
  //    والنسخ بأسماء أعمدة صريحة عشان أي عمود جديد بعد كده مايكسرش النسخ.
  const rmSql68 = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='reminders'"
  ).get();
  const needsCheckFix68 = !!(rmSql68 && rmSql68.sql && /CHECK\s*\(\s*category/i.test(rmSql68.sql));

  if (needsCheckFix68) {
    // تنضيف أي بقايا من محاولة فاشلة قبل كده
    db.exec('DROP TABLE IF EXISTS reminders_new');
    db.exec(`
      CREATE TABLE IF NOT EXISTS reminders_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        reminder_date TEXT NOT NULL,
        reminder_time TEXT,
        category TEXT DEFAULT 'other',
        priority TEXT CHECK(priority IN ('low','medium','high','urgent')) DEFAULT 'medium',
        status TEXT CHECK(status IN ('pending','completed','cancelled')) DEFAULT 'pending',
        related_type TEXT DEFAULT 'none',
        related_id INTEGER,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        completed_at TEXT
      );
      INSERT OR IGNORE INTO reminders_new
        (id, title, description, reminder_date, reminder_time, category, priority,
         status, related_type, related_id, notes, created_at, completed_at)
        SELECT id, title, description, reminder_date, reminder_time, category, priority,
               status, related_type, related_id, notes, created_at, completed_at
        FROM reminders;
      DROP TABLE reminders;
      ALTER TABLE reminders_new RENAME TO reminders;
    `);
    console.log('[DB] ✅ Migration 68: Fixed reminders category CHECK constraint');
  }
} catch(e) {
  recordMigrationFailure('[DB] Migration 68 error:', e);
}

// ===== Migration 69: Installment plans & payments tables =====
try {
  const tables69 = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='installment_plans'").get();
  if (!tables69) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS installment_plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sale_id INTEGER,
        sale_type TEXT DEFAULT 'device',
        client_id INTEGER NOT NULL,
        total_amount REAL NOT NULL,
        down_payment REAL DEFAULT 0,
        remaining_amount REAL NOT NULL,
        installments_count INTEGER NOT NULL,
        installment_amount REAL NOT NULL,
        frequency TEXT DEFAULT 'monthly',
        start_date TEXT NOT NULL,
        status TEXT DEFAULT 'active',
        notes TEXT,
        invoice_number TEXT,
        created_at TEXT DEFAULT (datetime('now','localtime'))
      );

      CREATE TABLE IF NOT EXISTS installment_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER NOT NULL,
        installment_number INTEGER NOT NULL,
        due_date TEXT NOT NULL,
        amount REAL NOT NULL,
        paid_amount REAL DEFAULT 0,
        paid_date TEXT,
        payment_method TEXT,
        wallet_type TEXT,
        wallet_id INTEGER,
        status TEXT DEFAULT 'pending',
        reminder_id INTEGER,
        notes TEXT,
        created_at TEXT DEFAULT (datetime('now','localtime')),
        FOREIGN KEY(plan_id) REFERENCES installment_plans(id)
      );

      CREATE INDEX IF NOT EXISTS idx_installment_plans_client ON installment_plans(client_id);
      CREATE INDEX IF NOT EXISTS idx_installment_plans_sale ON installment_plans(sale_id);
      CREATE INDEX IF NOT EXISTS idx_installment_payments_plan ON installment_payments(plan_id);
      CREATE INDEX IF NOT EXISTS idx_installment_payments_due ON installment_payments(due_date);
    `);
    console.log('[DB] ✅ Migration 69: Created installment tables');
  }
} catch(e) {
  recordMigrationFailure('[DB] Migration 69 error:', e);
}

// ===== Migration 70: Add username column to repair_parts_pos_sales =====
try {
  const cols = db.prepare("PRAGMA table_info(repair_parts_pos_sales)").all();
  if (!cols.find(c => c.name === 'username')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN username TEXT`);
    console.log('[DB] ✅ Migration 70: Added username column to repair_parts_pos_sales');
  } else {
    console.log('[DB] ✅ Migration 70: username column already exists in repair_parts_pos_sales');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 70 error:', e);
}

// ===== Migration 71: Add extra_fees column to sales, accessory_movements, repair_parts_pos_sales =====
try {
  const saleCols = db.prepare("PRAGMA table_info(sales)").all();
  if (!saleCols.find(c => c.name === 'extra_fees')) {
    db.exec(`ALTER TABLE sales ADD COLUMN extra_fees REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 71: Added extra_fees column to sales');
  }
  const accCols = db.prepare("PRAGMA table_info(accessory_movements)").all();
  if (!accCols.find(c => c.name === 'extra_fees')) {
    db.exec(`ALTER TABLE accessory_movements ADD COLUMN extra_fees REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 71: Added extra_fees column to accessory_movements');
  }
  const partsCols = db.prepare("PRAGMA table_info(repair_parts_pos_sales)").all();
  if (!partsCols.find(c => c.name === 'extra_fees')) {
    db.exec(`ALTER TABLE repair_parts_pos_sales ADD COLUMN extra_fees REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 71: Added extra_fees column to repair_parts_pos_sales');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 71 error:', e);
}

// ===== Migration 72: Add repair_commission_pct to employees + technician_commissions table =====
try {
  const empCols = db.prepare("PRAGMA table_info(employees)").all();
  if (!empCols.find(c => c.name === 'repair_commission_pct')) {
    db.exec(`ALTER TABLE employees ADD COLUMN repair_commission_pct REAL DEFAULT 0`);
    console.log('[DB] ✅ Migration 72: Added repair_commission_pct column to employees');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS technician_commissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      employee_name TEXT NOT NULL,
      ticket_id INTEGER NOT NULL,
      ticket_no TEXT,
      ticket_cost REAL NOT NULL DEFAULT 0,
      commission_pct REAL NOT NULL DEFAULT 0,
      commission_amount REAL NOT NULL DEFAULT 0,
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now','localtime')),
      FOREIGN KEY(employee_id) REFERENCES employees(id),
      FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id)
    )
  `);
  console.log('[DB] ✅ Migration 72: technician_commissions table ready');
  // إضافة عمود العمولة في جدول الرواتب
  const salCols = db.prepare("PRAGMA table_info(employee_salaries)").all();
  // إضافة عمود profit_share_all في جدول الشركاء
  const partnerCols = db.prepare("PRAGMA table_info(partners)").all();
  if (!partnerCols.find(c => c.name === 'profit_share_all')) {
    db.exec(`ALTER TABLE partners ADD COLUMN profit_share_all REAL NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 72: Added profit_share_all column to partners');
  }
  if (!salCols.find(c => c.name === 'repair_commission')) {
    db.exec(`ALTER TABLE employee_salaries ADD COLUMN repair_commission REAL DEFAULT 0`);
    console.log('[DB] ✅ Migration 72: Added repair_commission column to employee_salaries');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 72 error:', e);
}

// ===== Migration 73: Allow 'deferred' method in repair_payments =====
try {
  // SQLite لا يدعم ALTER CHECK constraint مباشرة
  // الحل: إعادة إنشاء الجدول بدون CHECK على method أو بإضافة deferred
  const repairPaymentsCheck = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='repair_payments'").get();
  const _rpSql = (repairPaymentsCheck && repairPaymentsCheck.sql) || '';
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 **الحارس القديم كان بيشتغل كل إقلاع — وبيمسح بيانات.**
  // ───────────────────────────────────────────────────────────────────
  // كان `!sql.includes('deferred')`، والجدول **الجديد نفسه مافيهوش الكلمة
  // دي** (الغرض كان شيل الـCHECK من `method` مش إضافة الكلمة) → الشرط
  // بيفضل صح للأبد. النتيجة كانت أوسع من مجرد عمل زيادة:
  //   • الجدول بيتبني من الأول **كل إقلاع**، والنسخ بأعمدة مكتوبة باليد،
  //     فأي عمود اتضاف بعد الترقية دي **بيتمسح**. أهمهم `branch_id`
  //     (Migration 136) — بيترجع يتضاف بـ`DEFAULT 1`، يعني **كل دفعات
  //     الصيانة بتتحوّل للفرع 1 مع كل تشغيلة**، وفلوس الفروع تظهر على
  //     الإدارة. (اتكشف من قاعدة حقيقية: تذكرة الفرع صح والدفعات فرع 1.)
  //   • وكل triggers الجدول (ختم الملكية والحرّاس والصندوق) بتتشال معاه.
  // الحارس دلوقتي على **الشيء اللي بيتشال فعلاً**: قيد `CHECK` على
  // `method`. أول ما يتشال، الشرط يبقى false ومايشتغلش تاني أبداً.
  // ⚠️ نفس نمط باج Migration 68 (`reminders`) — أي ترقية بتعيد بناء جدول
  //    لازم حارسها يبقى على الحالة النهائية، والنسخ بأعمدة **محسوبة**.
  // ═══════════════════════════════════════════════════════════════════
  if (/CHECK\s*\(\s*method/i.test(_rpSql)) {
    console.log('[DB] Migration 73: Updating repair_payments to allow deferred method...');
    const BASE_COLS = ['id', 'ticket_id', 'kind', 'amount', 'method', 'wallet_type',
                       'wallet_id', 'note', 'created_by', 'created_at'];
    const extra = db.prepare('PRAGMA table_info(repair_payments)').all()
      .filter(c => !BASE_COLS.includes(c.name));

    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_payments_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        kind TEXT CHECK(kind IN ('deposit','partial','final','refund')) NOT NULL DEFAULT 'partial',
        amount REAL NOT NULL,
        method TEXT DEFAULT 'cash',
        wallet_type TEXT,
        wallet_id INTEGER,
        note TEXT,
        created_by TEXT,
        created_at TEXT DEFAULT (datetime('now','localtime')),
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
      );
    `);
    // الأعمدة اللي اتضافت بعد كتابة الترقية دي بتتنقل زي ما هي
    for (const c of extra) {
      const nn = c.notnull ? ' NOT NULL' : '';
      const dflt = c.dflt_value != null ? ` DEFAULT ${c.dflt_value}` : '';
      db.exec(`ALTER TABLE repair_payments_new ADD COLUMN ${c.name} ${c.type || 'TEXT'}${nn}${dflt}`);
    }
    const cols = BASE_COLS.concat(extra.map(c => c.name)).join(', ');
    db.exec(`
      INSERT INTO repair_payments_new (${cols}) SELECT ${cols} FROM repair_payments;
      DROP TABLE repair_payments;
      ALTER TABLE repair_payments_new RENAME TO repair_payments;
      CREATE INDEX IF NOT EXISTS idx_repair_payments_ticket_id ON repair_payments(ticket_id);
      CREATE INDEX IF NOT EXISTS idx_repair_payments_created_at ON repair_payments(created_at);
    `);
    console.log(`[DB] ✅ Migration 73: repair_payments updated to allow deferred (${extra.length} عمود إضافي اتحافظ عليه)`);
  } else {
    console.log('[DB] ✅ Migration 73: repair_payments already supports deferred');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 73 error:', e);
}

// ===== Migration 74: Soft-delete columns for safe_transactions =====
try {
  const stCols = db.prepare("PRAGMA table_info(safe_transactions)").all().map(c => c.name);
  if (!stCols.includes('deleted_at')) {
    db.exec(`ALTER TABLE safe_transactions ADD COLUMN deleted_at TEXT`);
    console.log('[DB] ✅ Migration 74: Added deleted_at to safe_transactions');
  }
  if (!stCols.includes('deleted_by')) {
    db.exec(`ALTER TABLE safe_transactions ADD COLUMN deleted_by TEXT`);
    console.log('[DB] ✅ Migration 74: Added deleted_by to safe_transactions');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 74 error:', e);
}

// ===== Migration 75: Cash Ledger Wallet Guard - backfill NULLs + triggers =====
try {
  const migrationFlag75 = db.prepare(`SELECT value FROM app_settings WHERE key = 'migration_75_wallet_guard'`).get();
  if (!migrationFlag75) {
    console.log('[DB] Migration 75: Backfilling NULL wallet_id/user_id in cash_ledger...');

    // 1. Backfill NULL wallet_id → default wallet of the same type
    db.prepare(`
      UPDATE cash_ledger SET wallet_id = (
        SELECT pw.id FROM payment_wallets pw
        WHERE pw.type = COALESCE(cash_ledger.wallet_type, 'cash')
        AND pw.is_default = 1 AND pw.is_active = 1
        LIMIT 1
      ) WHERE wallet_id IS NULL
    `).run();

    // 2. Backfill NULL wallet_type from wallet_id
    db.prepare(`
      UPDATE cash_ledger SET wallet_type = (
        SELECT pw.type FROM payment_wallets pw WHERE pw.id = cash_ledger.wallet_id
      ) WHERE wallet_type IS NULL AND wallet_id IS NOT NULL
    `).run();

    // 3. Backfill NULL user_id → admin user
    const adminUser = db.prepare(`SELECT id, username FROM users WHERE role = 'admin' LIMIT 1`).get();
    if (adminUser) {
      db.prepare(`UPDATE cash_ledger SET user_id = ?, username = COALESCE(username, ?) WHERE user_id IS NULL`).run(adminUser.id, adminUser.username);
    }

    // 4. الـ trigger الحارس (يرفض INSERT بدون wallet_id) مأجّل عن قصد.
    // الـ migration دي كانت ميتة من الأصل (app_settings مكنش موجود)، فالتريجر
    // معملش ولا مرة عند أي عميل. لسه في كود بيمرر `defaultWallet?.id || null`
    // كـ fallback (تقفيل الشفت في db.js تحديداً) — تفعيله دلوقتي هيحوّل الحالات
    // دي من كتابة NULL صامتة لـ ABORT وفشل المعاملة. نفعّله بعد مراجعة الـ
    // fallbacks دي في إصدار منفصل.

    // 5. ملاحظة: الـ user_id مش مطلوب بـ trigger لأن بعض العمليات الآلية (migration, system) ممكن تكون بدون user

    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('migration_75_wallet_guard', 'done')`).run();
    console.log('[DB] ✅ Migration 75: Wallet guard backfill & triggers complete');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 75 error:', e);
}

// ===== Migration 76: Fix repair_payments column scramble from Migration 73 =====
// Migration 73 used SELECT * to copy data between tables with different column orders,
// causing wallet_type/wallet_id/note/created_by/created_at to be swapped.
//
// ═══════════════════════════════════════════════════════════════════
// 🔴 **الحارس القديم كان بيلف أعمدة كل الدفعات مع كل إقلاع — للأبد.**
// ───────────────────────────────────────────────────────────────────
// كان بيعاين **صف واحد** (`LIMIT 1` من غير ترتيب = أقدم صف) ولو `created_at`
// فيه رقم قصير بيلف أعمدة **كل** الصفوف من غير `WHERE`. والدوران نفسه بيحط
// `wallet_id` القديم (1) في `created_at`، فالتشغيلة الجاية تلاقي «1» → تلف
// تاني → «2026» → تلف تاني… الطوابع الزمنية الحقيقية بتضيع من أول لفة
// (`CAST('2026-09-07 …' AS INTEGER)` = 2026). قاعدة عميل (2026-09-12): 458 دفعة
// كلها `created_at` ∈ {'1','2026'} و`note`/`created_by` = 'cash'، وتقفيل يومية
// الصيانة (بيفلتر `created_at > آخر تقفيل`) بيطلع **صفر** لأي دفعة اتسجلت قبل
// آخر إعادة تشغيل. اللخبطة الحقيقية اللي الترقية اتكتبت عشانها ليها بصمة
// واضحة: طابع الوقت واقف في `wallet_id` **كنص**. الشرط بقى عليها وعلى مستوى
// الصف، فمستحيل يلمس صف سليم أو يلف صف مرتين. Migration 168 بتسترجع اللي ضاع.
// ═══════════════════════════════════════════════════════════════════
try {
  const scrambledSig76 = "typeof(wallet_id) = 'text' AND wallet_id LIKE '____-__-__%'";
  const scrambled76 = db.prepare(`SELECT COUNT(*) AS n FROM repair_payments WHERE ${scrambledSig76}`).get().n;

  if (scrambled76 > 0) {
    console.log(`[DB] Migration 76: Detected ${scrambled76} scrambled repair_payments rows, fixing...`);
    db.exec(`
      UPDATE repair_payments SET
        wallet_type = method,
        wallet_id = CAST(created_at AS INTEGER),
        note = wallet_type,
        created_by = note,
        created_at = wallet_id
      WHERE ${scrambledSig76}
    `);
    // Delete any day closings created with wrong data (have 0 revenue but non-zero parts_cost from today)
    db.exec(`
      DELETE FROM repair_day_closings
      WHERE revenue = 0 AND collections = 0 AND parts_cost > 0
      AND closed_at >= datetime('now', 'localtime', '-1 day')
    `);
    console.log('[DB] ✅ Migration 76: repair_payments columns fixed');
  } else {
    console.log('[DB] ✅ Migration 76: repair_payments columns OK');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 76 error:', e);
}

// ===== Migration 77: Re-sync repair_tickets after parts_cost fix =====
// Earlier versions synced parts_cost using unit_price (sell price) instead of
// unit_cost, which made the mobile app show inflated cost and wrong profit.
// Reset sync_state.repair_tickets once so existing tickets re-upload with the
// corrected numbers. One-shot, guarded by a settings flag.
try {
  const flag = db.prepare(`SELECT value FROM settings WHERE key = 'migration_77_applied'`).get();
  if (!flag) {
    console.log('[DB] Migration 77: Resetting repair_tickets sync to republish corrected parts_cost...');
    try {
      db.prepare(`UPDATE sync_state SET last_sync_at = '1970-01-01T00:00:00.000Z' WHERE table_name = 'repair_tickets'`).run();
    } catch (e) { /* sync_state may not exist yet */ }
    db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_77_applied', '1')`).run();
    console.log('[DB] ✅ Migration 77: repair_tickets will resync on next sync pass');
  } else {
    console.log('[DB] ✅ Migration 77: already applied, skipping');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 77 error:', e);
}

// ===== Migration 78: Expand partners.partnership_type CHECK to allow 'all' =====
// نوع الشراكة "المحل كله" (all) كان مرفوض من CHECK constraint، فبنوسّعه.
// SQLite ما بيدعمش ALTER CHECK مباشرة، فلازم نعيد إنشاء الجدول.
try {
  const partnersTbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='partners'").get();
  if (partnersTbl && partnersTbl.sql && !partnersTbl.sql.includes("'all'")) {
    console.log("[DB] Migration 78: Recreating partners table to allow partnership_type='all'...");
    const partnersCols = db.prepare("PRAGMA table_info(partners)").all().map(c => c.name);
    const hasProfitAll = partnersCols.includes('profit_share_all');

    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`
      CREATE TABLE partners_new78 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        share_percentage REAL NOT NULL DEFAULT 0,
        partnership_type TEXT CHECK(partnership_type IN ('devices','accessories','both','repair_parts','repairs','all')) DEFAULT 'both',
        profit_share_devices REAL NOT NULL DEFAULT 0,
        profit_share_accessories REAL NOT NULL DEFAULT 0,
        profit_share_repair_parts REAL NOT NULL DEFAULT 0,
        profit_share_repairs REAL NOT NULL DEFAULT 0,
        profit_share_all REAL NOT NULL DEFAULT 0,
        investment_amount REAL NOT NULL DEFAULT 0,
        total_withdrawals REAL NOT NULL DEFAULT 0,
        status TEXT CHECK(status IN ('active','paused','ended')) DEFAULT 'active',
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        agreement_start_date TEXT,
        agreement_end_date TEXT,
        agreement_terms TEXT
      )
    `);

    const profitAllSelect = hasProfitAll ? 'COALESCE(profit_share_all, 0)' : '0';
    db.exec(`
      INSERT INTO partners_new78 (id, name, phone, email, share_percentage, partnership_type,
        profit_share_devices, profit_share_accessories, profit_share_repair_parts, profit_share_repairs,
        profit_share_all, investment_amount, total_withdrawals, status, notes, created_at,
        agreement_start_date, agreement_end_date, agreement_terms)
      SELECT id, name, phone, email, share_percentage, partnership_type,
        profit_share_devices, profit_share_accessories,
        COALESCE(profit_share_repair_parts, 0), COALESCE(profit_share_repairs, 0),
        ${profitAllSelect}, investment_amount, total_withdrawals, status, notes, created_at,
        agreement_start_date, agreement_end_date, agreement_terms
      FROM partners
    `);

    db.exec("DROP TABLE partners");
    db.exec("ALTER TABLE partners_new78 RENAME TO partners");
    db.exec("CREATE INDEX IF NOT EXISTS idx_partners_name ON partners(name)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_partners_status ON partners(status)");
    db.exec("PRAGMA foreign_keys = ON");
    console.log("[DB] ✅ Migration 78: partners.partnership_type now allows 'all'");
  } else {
    console.log("[DB] ✅ Migration 78: already supports 'all', skipping");
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 78 error:', e);
}

// ===== Migration 79: pending_supabase_deletes (tombstones for mobile sync) =====
// Hard-deletes محلياً (زي حذف تذكرة صيانة) ما بيلحقهاش الـ upsert sync،
// فبتفضل ظاهرة على تطبيق الموبايل. الجدول دا بيخزن tombstone لحد ما الـ
// sync ينجح يحذفها من Supabase، وبعدها بيتشال من الـ tombstones.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_supabase_deletes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      local_id INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_attempt_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      UNIQUE(table_name, local_id)
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_pending_supabase_deletes_table ON pending_supabase_deletes(table_name)`);
  console.log('[DB] ✅ Migration 79: pending_supabase_deletes table ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 79 error:', e);
}

// ===== Migration 80: Add committed_at to stocktake_items for partial commits =====
// بيسمح بترحيل الأصناف المعدوده على دفعات (مش لازم يخلّص كل الجرد قبل ما يطبّق على المخزن)
try {
  const cols80 = db.prepare("PRAGMA table_info(stocktake_items)").all().map(c => c.name);
  if (!cols80.includes('committed_at')) {
    db.exec(`ALTER TABLE stocktake_items ADD COLUMN committed_at TEXT`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_stocktake_items_committed ON stocktake_items(stocktake_id, committed_at)`);
    console.log('[DB] ✅ Migration 80: Added committed_at column for partial commits');
  } else {
    console.log('[DB] ✅ Migration 80: committed_at already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 80 error:', e);
}

// ===== Migration 81: Add category column to cash_ledger =====
// بيخزّن نوع الإيداع/السحب (ربح صافي، تحصيل، مصروف، ...) عشان نقدر نرحّل ربح صافي
// مباشرة لـ safe_transactions وقت الإيداع - بدون اعتماد على localStorage
try {
  const cols81 = db.prepare("PRAGMA table_info(cash_ledger)").all().map(c => c.name);
  if (!cols81.includes('category')) {
    db.exec(`ALTER TABLE cash_ledger ADD COLUMN category TEXT`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cash_ledger_category ON cash_ledger(category)`);
    console.log('[DB] ✅ Migration 81: Added category column to cash_ledger');
  } else {
    console.log('[DB] ✅ Migration 81: category column already exists');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 81 error:', e);
}

// ===== Migration 82: Add updated_at + triggers for incremental Supabase sync =====
// قبل كده الـ supabase-sync.js كان بيعمل full sync لجداول الكتالوج/العملاء/الموردين
// كل 30 ثانية -> 322k DB requests/day على Supabase.
// الـ migration ده بيضيف updated_at + AFTER UPDATE trigger لكل جدول من دول
// عشان الـ sync يبقى incremental (WHERE updated_at > last_sync_at).
// مهم جداً: الـ trigger بيضمن إن أي UPDATE من أي مكان في الكود (db.js, queries, إلخ)
// بيحدّث updated_at تلقائياً - مفيش حاجة محتاجة تعديل في الـ business logic.
try {
  const tablesNeedingUpdatedAt = [
    'clients',
    'suppliers',
    'employees',
    'repair_parts',
    'accessories',
    'payment_wallets',
  ];

  for (const tbl of tablesNeedingUpdatedAt) {
    try {
      // 1. Skip if table doesn't exist yet (defensive)
      const exists = db.prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name = ?`
      ).get(tbl);
      if (!exists) {
        console.log(`[DB] ⏭️  Migration 82: Skipping ${tbl} - table not found`);
        continue;
      }

      const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);

      // 2. Add updated_at column if missing, backfill from created_at
      if (!cols.includes('updated_at')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN updated_at TEXT`);
        // Backfill: existing rows get updated_at = created_at so first incremental
        // sync after upgrade picks them up exactly once (not endlessly resyncing)
        const hasCreatedAt = cols.includes('created_at');
        if (hasCreatedAt) {
          db.exec(`UPDATE ${tbl} SET updated_at = COALESCE(created_at, datetime('now', 'localtime')) WHERE updated_at IS NULL`);
        } else {
          db.exec(`UPDATE ${tbl} SET updated_at = datetime('now', 'localtime') WHERE updated_at IS NULL`);
        }
        console.log(`[DB] ✅ Migration 82: Added updated_at to ${tbl} (backfilled)`);
      } else {
        console.log(`[DB] ⏭️  Migration 82: updated_at already exists on ${tbl}`);
      }

      // 3. Create / replace the AFTER UPDATE trigger
      // Drop first to make trigger idempotent (lets us improve the trigger later
      // without leaving the old one behind).
      const triggerName = `trg_${tbl}_updated_at`;
      db.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
      db.exec(`
        CREATE TRIGGER ${triggerName}
        AFTER UPDATE ON ${tbl}
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE ${tbl}
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;
      `);

      // 4. Index for incremental sync queries
      db.exec(`CREATE INDEX IF NOT EXISTS idx_${tbl}_updated_at ON ${tbl}(updated_at)`);

      console.log(`[DB] ✅ Migration 82: Trigger + index ready for ${tbl}`);
    } catch (innerErr) {
      console.error(`[DB] Migration 82 error on ${tbl}:`, innerErr.message);
    }
  }

  console.log('[DB] ✅ Migration 82: updated_at + triggers complete');
} catch (e) {
  recordMigrationFailure('[DB] Migration 82 error:', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 83: محافظ التحويلات المستقلة (transfer_wallets) + حركاتها
// قسم التحويلات بقى مستقل مالياً عن درج الـ POS — له محافظه وأرصدته الخاصة
// ═══════════════════════════════════════════════════════════════════
try {
  const hasTW = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='transfer_wallets'`).get();
  if (!hasTW) {
    console.log('[DB] Migration 83: Creating transfer_wallets...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS transfer_wallets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'mobile_wallet' CHECK(type IN ('cash','mobile_wallet','bank')),
        balance REAL NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_default INTEGER NOT NULL DEFAULT 0,
        icon TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_transfer_wallets_active ON transfer_wallets(is_active);

      CREATE TABLE IF NOT EXISTS transfer_wallet_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wallet_id INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('in','out')),
        amount REAL NOT NULL,
        balance_after REAL,
        ref TEXT,
        note TEXT,
        user_id INTEGER,
        username TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        FOREIGN KEY(wallet_id) REFERENCES transfer_wallets(id)
      );
      CREATE INDEX IF NOT EXISTS idx_tw_movements_wallet ON transfer_wallet_movements(wallet_id);
      CREATE INDEX IF NOT EXISTS idx_tw_movements_date ON transfer_wallet_movements(created_at);
    `);
    // محافظ افتراضية جاهزة (قابلة للتعديل/الإضافة)
    const seedTW = db.prepare(`INSERT INTO transfer_wallets (name, type, is_default, icon, sort_order) VALUES (?, ?, ?, ?, ?)`);
    seedTW.run('كاش التحويلات', 'cash', 1, 'banknote', 0);
    seedTW.run('فودافون كاش', 'mobile_wallet', 0, 'smartphone', 1);
    seedTW.run('انستاباي', 'mobile_wallet', 0, 'smartphone', 2);
    seedTW.run('اتصالات كاش', 'mobile_wallet', 0, 'smartphone', 3);
    seedTW.run('أورنج كاش', 'mobile_wallet', 0, 'smartphone', 4);
    console.log('[DB] ✅ Migration 83: transfer_wallets created + seeded');
  } else {
    console.log('[DB] ✅ Migration 83: transfer_wallets already exists');
  }
  // عمود يفصل تحويلات القسم المستقل (independent=1) عن تحويلات الـ POS القديمة (=0)
  const mtCols2 = db.prepare('PRAGMA table_info(money_transfers)').all().map(c => c.name);
  if (!mtCols2.includes('independent')) {
    db.exec(`ALTER TABLE money_transfers ADD COLUMN independent INTEGER NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 83: money_transfers.independent column added');
  }
  // مفتاح idempotency لمنع تكرار التحويل (دبل-كليك / إعادة إرسال شبكة)
  if (!mtCols2.includes('idempotency_key')) {
    db.exec(`ALTER TABLE money_transfers ADD COLUMN idempotency_key TEXT`);
    // فهرس فريد جزئي: NULL مسموح بتكراره (الصفوف القديمة)، أي مفتاح فعلي فريد
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_money_transfers_idem ON money_transfers(idempotency_key) WHERE idempotency_key IS NOT NULL`);
    console.log('[DB] ✅ Migration 83: money_transfers.idempotency_key column + unique index added');
  }
  // إندكس مركّب لتسريع استعلامات القسم المستقل (independent=1 + نطاق تاريخ sargable)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_money_transfers_indep_date ON money_transfers(independent, created_at)`);
} catch (e) {
  recordMigrationFailure('[DB] Migration 83 error (transfer_wallets):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 84: فئة شراكة "تحويلات" — عمولة التحويلات تتقسّم على الشركاء
// gating بالنسبة (profit_share_transfers > 0) مش بالـpartnership_type → مفيش إعادة بناء جدول
// ═══════════════════════════════════════════════════════════════════
try {
  const pCols = db.prepare("PRAGMA table_info(partners)").all().map(c => c.name);
  if (!pCols.includes('profit_share_transfers')) {
    db.prepare("ALTER TABLE partners ADD COLUMN profit_share_transfers REAL NOT NULL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 84: partners.profit_share_transfers added');
  }
  // أعمدة تفصيلية في سجل التوزيع (لو الجدول موجود)
  const dCols = db.prepare("PRAGMA table_info(partner_profit_distributions)").all().map(c => c.name);
  if (dCols.length) {
    if (!dCols.includes('transfers_count')) db.prepare("ALTER TABLE partner_profit_distributions ADD COLUMN transfers_count INTEGER DEFAULT 0").run();
    if (!dCols.includes('transfers_profit')) db.prepare("ALTER TABLE partner_profit_distributions ADD COLUMN transfers_profit REAL DEFAULT 0").run();
    if (!dCols.includes('partner_transfers_share')) db.prepare("ALTER TABLE partner_profit_distributions ADD COLUMN partner_transfers_share REAL DEFAULT 0").run();
    console.log('[DB] ✅ Migration 84: partner_profit_distributions transfers columns ensured');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 84 error (partner transfers share):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 85: حد شهري لمحافظ التحويلات (تتبّع الفاضل في ليمت البنك المركزي)
// ═══════════════════════════════════════════════════════════════════
try {
  const twCols2 = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='transfer_wallets'").get()
    ? db.prepare("PRAGMA table_info(transfer_wallets)").all().map(c => c.name) : [];
  if (twCols2.length && !twCols2.includes('limit_monthly')) {
    db.prepare("ALTER TABLE transfer_wallets ADD COLUMN limit_monthly REAL NOT NULL DEFAULT 0").run();
    // قيم افتراضية: المحافظ الإلكترونية 200k، إنستاباي 400k، الكاش/البنك 0 (بدون حد)
    db.prepare("UPDATE transfer_wallets SET limit_monthly = 200000 WHERE type = 'mobile_wallet'").run();
    db.prepare("UPDATE transfer_wallets SET limit_monthly = 400000 WHERE (name LIKE '%انستا%' OR name LIKE '%nsta%')").run();
    console.log('[DB] ✅ Migration 85: transfer_wallets.limit_monthly added + seeded');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 85 error (transfer_wallets limit):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 86: [المرحلة 2] تعديل معاملات الخزنة + سجل تعديلات
// أعمدة edited_at/edited_by على safe_transactions + جدول لقطات التعديل
// ═══════════════════════════════════════════════════════════════════
try {
  const stCols = db.prepare("PRAGMA table_info(safe_transactions)").all().map(c => c.name);
  if (!stCols.includes('edited_at')) {
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN edited_at TEXT").run();
    console.log('[DB] ✅ Migration 86: safe_transactions.edited_at added');
  }
  if (!stCols.includes('edited_by')) {
    db.prepare("ALTER TABLE safe_transactions ADD COLUMN edited_by TEXT").run();
    console.log('[DB] ✅ Migration 86: safe_transactions.edited_by added');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS safe_transaction_edits(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL,
      edited_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      edited_by TEXT,
      old_amount REAL, new_amount REAL,
      old_category TEXT, new_category TEXT,
      old_description TEXT, new_description TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_safe_txn_edits_txn ON safe_transaction_edits(transaction_id);
  `);
  console.log('[DB] ✅ Migration 86: safe_transaction_edits table ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 86 error (safe transaction edits):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 87: [المرحلة 4] قوالب معاملات الخزنة المتكررة
// ═══════════════════════════════════════════════════════════════════
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS safe_transaction_templates(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT CHECK(type IN ('deposit','withdrawal','expense')) NOT NULL,
      amount REAL,
      category TEXT,
      description TEXT,
      wallet_type TEXT,
      wallet_id INTEGER,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
  `);
  console.log('[DB] ✅ Migration 87: safe_transaction_templates table ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 87 error (safe transaction templates):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 88: قيود يدوية على ذمم العملاء (تعديلات الرصيد بدون حركة خزينة)
// ملاحظة: قيود الموردين تُسجَّل في supplier_transactions (type='adjustment')
//         أما العملاء فرصيدهم مُشتق، فنحتاج جدول مستقل تُجمَع منه القيود.
// ═══════════════════════════════════════════════════════════════════
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_adjustments(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL,
      amount REAL NOT NULL,            -- موجب = على العميل (دين)، سالب = للعميل (رصيد له)
      description TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      deleted_at TEXT,
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
    );
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_client_adjustments_client ON client_adjustments(client_id) WHERE deleted_at IS NULL`);
  console.log('[DB] ✅ Migration 88: client_adjustments table ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 88 error (client_adjustments):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 89: حذف مرن (soft-delete) للموردين — حفظ التاريخ بدل المسح النهائي
// ═══════════════════════════════════════════════════════════════════
try {
  const supCols = db.prepare(`PRAGMA table_info(suppliers)`).all().map(c => c.name);
  if (!supCols.includes('is_active')) {
    db.exec(`ALTER TABLE suppliers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
  }
  if (!supCols.includes('deleted_at')) {
    db.exec(`ALTER TABLE suppliers ADD COLUMN deleted_at TEXT`);
  }
  console.log('[DB] ✅ Migration 89: suppliers is_active/deleted_at ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 89 error (suppliers soft-delete):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 90: فهارس أداء لاشتقاق أرصدة العملاء (استعلامات فرعية لكل صف)
//  - safe_transactions(reference_type, reference_id): تُستخدم مرتين لكل عميل
//    في قائمة العملاء (تحصيل + دفع) + التحصيل/الدفع + كشف الحساب → كانت تمسح الجدول كله
//  - accessory_movements(client_id, type): دين الإكسسوارات لكل عميل
// ═══════════════════════════════════════════════════════════════════
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_safe_trans_reference ON safe_transactions(reference_type, reference_id)`);
  const amCols = db.prepare(`PRAGMA table_info(accessory_movements)`).all().map(c => c.name);
  if (amCols.includes('client_id')) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_accessory_movements_client_type ON accessory_movements(client_id, type)`);
  }
  console.log('[DB] ✅ Migration 90: balance-derivation perf indexes ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 90 error (perf indexes):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 91: نوع العميل (مبيعات/صيانة) — مصدر التسجيل، قابل للتعديل
//   النوع المعروض يُشتق من النشاط (مبيعات+صيانة = "الاتنين") في الاستعلام.
// ═══════════════════════════════════════════════════════════════════
try {
  const clientCols = db.prepare(`PRAGMA table_info(clients)`).all().map(c => c.name);
  if (!clientCols.includes('client_type')) {
    db.exec(`ALTER TABLE clients ADD COLUMN client_type TEXT NOT NULL DEFAULT 'sales'`);
    // Backfill: عملاء ليهم تذاكر صيانة وملهمش مبيعات → 'repair'
    db.exec(`
      UPDATE clients SET client_type = 'repair'
      WHERE id IN (SELECT DISTINCT client_id FROM repair_tickets WHERE client_id IS NOT NULL)
        AND id NOT IN (SELECT DISTINCT client_id FROM sales WHERE client_id IS NOT NULL)
    `);
  }
  console.log('[DB] ✅ Migration 91: clients.client_type ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 91 error (client_type):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 92: لقطة التكلفة وقت البيع (cost_at_sale) — سلامة الأرباح التاريخية
//   التكلفة كانت تُقرأ حيّة من ملف المنتج، فتعديل سعر الشراء يغيّر أرباح فترات قديمة.
//   نخزّن تكلفة الوحدة وقت البيع، ونعبّئ القديم best-effort من التكلفة الحالية.
//   (repair_parts_pos_sales تخزّن cost_price أصلاً، فلا تحتاج عموداً جديداً.)
// ═══════════════════════════════════════════════════════════════════
try {
  // أداة لاختيار أول عمود موجود (الأسماء تختلف بين الإصدارات)
  const pickCol = (table, cands) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    return cands.find(c => cols.includes(c)) || null;
  };
  const salesCols = db.prepare(`PRAGMA table_info(sales)`).all().map(c => c.name);
  if (!salesCols.includes('cost_at_sale')) {
    db.exec(`ALTER TABLE sales ADD COLUMN cost_at_sale REAL`);
    // Backfill من تكلفة الجهاز الحالية (تقديري للبيانات القديمة)
    const devCost = pickCol('devices', ['purchase_cost', 'cost', 'buy_price']);
    if (devCost) {
      db.exec(`
        UPDATE sales SET cost_at_sale = (
          SELECT d.${devCost} FROM devices d WHERE d.id = sales.device_id
        ) WHERE cost_at_sale IS NULL
      `);
    }
  }
  const amCols = db.prepare(`PRAGMA table_info(accessory_movements)`).all().map(c => c.name);
  if (!amCols.includes('cost_at_sale')) {
    db.exec(`ALTER TABLE accessory_movements ADD COLUMN cost_at_sale REAL`);
    // Backfill تكلفة الوحدة من ملف الإكسسوار الحالي (لحركات البيع فقط)
    // ملاحظة: عمود تكلفة الإكسسوار = purchase_price (وقد يكون cost_price في إصدارات أخرى)
    const accCost = pickCol('accessories', ['cost_price', 'purchase_price', 'cost', 'unit_cost']);
    if (accCost) {
      db.exec(`
        UPDATE accessory_movements SET cost_at_sale = (
          SELECT COALESCE(a.${accCost}, 0) FROM accessories a WHERE a.id = accessory_movements.accessory_id
        ) WHERE cost_at_sale IS NULL AND type = 'sale'
      `);
    }
  }
  console.log('[DB] ✅ Migration 92: cost_at_sale (sales + accessory_movements) ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 92 error (cost_at_sale):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 93: نظام التقسيط المتطوّر (صفحة مستقلة) — فائدة ثابتة + غرامة + تسوية + ضامن
//   نضيف أعمدة على installment_plans/installment_payments الموجودة (Migration 69).
// ═══════════════════════════════════════════════════════════════════
try {
  const planCols = db.prepare("PRAGMA table_info(installment_plans)").all().map(c => c.name);
  const addPlan = (name, ddl) => {
    if (!planCols.includes(name)) db.prepare(`ALTER TABLE installment_plans ADD COLUMN ${ddl}`).run();
  };
  addPlan('interest_method',      "interest_method TEXT DEFAULT 'flat'");
  addPlan('annual_rate',          "annual_rate REAL DEFAULT 0");
  addPlan('interest_amount',      "interest_amount REAL DEFAULT 0");
  addPlan('admin_fees',           "admin_fees REAL DEFAULT 0");
  addPlan('principal_amount',     "principal_amount REAL DEFAULT 0");
  addPlan('device_name',          "device_name TEXT");
  addPlan('client_national_id',   "client_national_id TEXT");
  addPlan('guarantor_name',       "guarantor_name TEXT");
  addPlan('guarantor_phone',      "guarantor_phone TEXT");
  addPlan('guarantor_national_id',"guarantor_national_id TEXT");
  addPlan('documents',            "documents TEXT");
  addPlan('late_fee_per_day',     "late_fee_per_day REAL DEFAULT 0");
  addPlan('settled_early',        "settled_early INTEGER DEFAULT 0");
  addPlan('settled_at',           "settled_at TEXT");
  addPlan('idempotency_key',      "idempotency_key TEXT");
  // فهرس فريد لمنع تكرار العقد عند إعادة إرسال الطلب (شبكة)
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_installment_plans_idem ON installment_plans(idempotency_key) WHERE idempotency_key IS NOT NULL");

  const payCols = db.prepare("PRAGMA table_info(installment_payments)").all().map(c => c.name);
  if (!payCols.includes('late_fee'))  db.prepare("ALTER TABLE installment_payments ADD COLUMN late_fee REAL DEFAULT 0").run();
  if (!payCols.includes('days_late')) db.prepare("ALTER TABLE installment_payments ADD COLUMN days_late INTEGER DEFAULT 0").run();

  // إعدادات افتراضية للتقسيط (لا نكتب فوق قيم موجودة)
  const seedSetting = (k, v) => {
    db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)").run(k, v);
  };
  seedSetting('installmentDefaultRate', '24');           // نسبة سنوية افتراضية %
  seedSetting('installmentDefaultAdminFeePct', '0');     // مصاريف إدارية % من السعر
  seedSetting('installmentLateFeePerDay', '0');          // غرامة تأخير لكل يوم
  seedSetting('installmentMonthsOptions', '3,6,9,12,18,24,36');
  seedSetting('installmentEnabled', 'true');

  console.log('[DB] ✅ Migration 93: installment advanced columns + settings ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 93 error (installment advanced):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 94: سعر الجملة (wholesale_price) للأجهزة وقطع الغيار
//   - accessories.wholesale_price موجود بالفعل (انظر تعريف الجدول) فلا نلمسه.
//   - نضيف العمود للأجهزة وقطع الغيار بنفس النمط، وافتراضي 0 (يرجع للقطاعي عند البيع).
// ═══════════════════════════════════════════════════════════════════
try {
  const devCols = db.prepare("PRAGMA table_info(devices)").all().map(c => c.name);
  if (!devCols.includes('wholesale_price')) {
    db.prepare("ALTER TABLE devices ADD COLUMN wholesale_price REAL DEFAULT 0").run();
  }
  const rpCols = db.prepare("PRAGMA table_info(repair_parts)").all().map(c => c.name);
  if (!rpCols.includes('wholesale_price')) {
    db.prepare("ALTER TABLE repair_parts ADD COLUMN wholesale_price REAL DEFAULT 0").run();
  }
  console.log('[DB] ✅ Migration 94: wholesale_price (devices + repair_parts) ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 94 error (wholesale_price):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 95: علامة وضع البيع (is_wholesale) على سطور البيع
//   لتمييز مبيعات الجملة عن القطاعي في تقرير الهامش. افتراضي 0 (قطاعي).
//   نطبّقها على: sales (أجهزة)، accessory_movements (اكسسوار)، repair_parts_pos_sales (قطع غيار).
// ═══════════════════════════════════════════════════════════════════
try {
  const addCol = (table, col, ddl) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(col)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run();
  };
  addCol('sales', 'is_wholesale', 'is_wholesale INTEGER NOT NULL DEFAULT 0');
  addCol('accessory_movements', 'is_wholesale', 'is_wholesale INTEGER NOT NULL DEFAULT 0');
  addCol('repair_parts_pos_sales', 'is_wholesale', 'is_wholesale INTEGER NOT NULL DEFAULT 0');
  console.log('[DB] ✅ Migration 95: is_wholesale sale-mode flag ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 95 error (is_wholesale):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 96: تحسين عمولات فني الصيانة
//   - commission_base: الأساس اللي اتحسبت عليه العمولة (أجرة الصيانة بعد الخصم، بدون القطع)
//   - entry_type: 'commission' (عمولة) أو 'reversal' (عكس عمولة عند المرتجع)
//   - note: ملاحظة (سبب العكس مثلاً)
//   العمود status بقى مستخدَم فعلياً: pending → paid (عند صرف الراتب) / reversed (عند المرتجع)
// ═══════════════════════════════════════════════════════════════════
try {
  const tcCols = db.prepare(`PRAGMA table_info(technician_commissions)`).all().map(c => c.name);
  if (!tcCols.includes('commission_base')) {
    db.exec(`ALTER TABLE technician_commissions ADD COLUMN commission_base REAL NOT NULL DEFAULT 0`);
    // backfill للصفوف القديمة: الأساس القديم كان تكلفة التذكرة كلها
    db.exec(`UPDATE technician_commissions SET commission_base = ticket_cost WHERE commission_base = 0`);
    console.log('[DB] ✅ Migration 96: Added commission_base to technician_commissions');
  }
  if (!tcCols.includes('entry_type')) {
    db.exec(`ALTER TABLE technician_commissions ADD COLUMN entry_type TEXT NOT NULL DEFAULT 'commission'`);
    console.log('[DB] ✅ Migration 96: Added entry_type to technician_commissions');
  }
  if (!tcCols.includes('note')) {
    db.exec(`ALTER TABLE technician_commissions ADD COLUMN note TEXT`);
    console.log('[DB] ✅ Migration 96: Added note to technician_commissions');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 96 error (technician_commissions enhance):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 97: خصومات الراتب المسمّاة (employee_salary_deductions)
//   كل خصم له اسم ومبلغ، مربوط براتب شهر معيّن (قيد الانتظار). الإجمالي بيتجمّع
//   في employee_salaries.deductions ويُطرح من الصافي. ON DELETE CASCADE مع الراتب.
// ═══════════════════════════════════════════════════════════════════
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS employee_salary_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      salary_id INTEGER NOT NULL,
      employee_id INTEGER,
      name TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      created_by TEXT,
      FOREIGN KEY(salary_id) REFERENCES employee_salaries(id) ON DELETE CASCADE
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_salary_deductions_salary ON employee_salary_deductions(salary_id)`);
  console.log('[DB] ✅ Migration 97: employee_salary_deductions table ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 97 error (salary deductions):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 98: فئات المصروفات المنظّمة (expense_categories)
//   جدول موحّد لفئات المصروفات بدل النص الحر. kind يصنّف الفئة:
//   operating (تشغيلية) | salary (رواتب) | owner_withdrawal (سحب شخصي).
//   الإدخال يبقى متوافقاً: نخزّن اسم الفئة في safe_transactions.category كما هو.
// ═══════════════════════════════════════════════════════════════════
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'operating',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    )
  `);
  const seedCat = db.prepare(`INSERT OR IGNORE INTO expense_categories(name, kind, sort) VALUES (?, ?, ?)`);
  const seedRows = [
    ['إيجار', 'operating', 10], ['كهرباء', 'operating', 20], ['مياه', 'operating', 30],
    ['غاز', 'operating', 40], ['إنترنت', 'operating', 50], ['صيانة', 'operating', 60],
    ['مشتريات', 'operating', 70], ['نقل', 'operating', 80], ['مواصلات', 'operating', 90],
    ['تسويق', 'operating', 100], ['ضرائب', 'operating', 110], ['أكل ومشروبات', 'operating', 120],
    ['مصروف يومي', 'operating', 130], ['أخرى', 'operating', 999],
    ['رواتب', 'salary', 5], ['سحب شخصي', 'owner_withdrawal', 8],
  ];
  const seedTx = db.transaction(() => { for (const r of seedRows) seedCat.run(r[0], r[1], r[2]); });
  seedTx();
  console.log('[DB] ✅ Migration 98: expense_categories table ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 98 error (expense_categories):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 99: مصروفات متكررة مجدولة (فوق قوالب المعاملات الموجودة)
//   is_recurring: قالب متكرر شهرياً | day_of_month: يوم الاستحقاق (1-31)
//   last_generated_month: آخر شهر (YYYY-MM) تم فيه توليد هذا المصروف (لمنع التكرار)
// ═══════════════════════════════════════════════════════════════════
try {
  const tplCols = db.prepare("PRAGMA table_info(safe_transaction_templates)").all().map(c => c.name);
  if (!tplCols.includes('is_recurring')) {
    db.exec("ALTER TABLE safe_transaction_templates ADD COLUMN is_recurring INTEGER NOT NULL DEFAULT 0");
  }
  if (!tplCols.includes('day_of_month')) {
    db.exec("ALTER TABLE safe_transaction_templates ADD COLUMN day_of_month INTEGER");
  }
  if (!tplCols.includes('last_generated_month')) {
    db.exec("ALTER TABLE safe_transaction_templates ADD COLUMN last_generated_month TEXT");
  }
  console.log('[DB] ✅ Migration 99: recurring expense columns ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 99 error (recurring expenses):', e);
}

// Migration 100: إلغاء/عكس التحويلات المستقلة — أعمدة الإلغاء + أرشفة ربط العميل
try {
  const mtCols = db.prepare(`PRAGMA table_info(money_transfers)`).all().map(c => c.name);
  if (!mtCols.includes('voided_at'))        db.exec(`ALTER TABLE money_transfers ADD COLUMN voided_at TEXT`);
  if (!mtCols.includes('voided_by'))        db.exec(`ALTER TABLE money_transfers ADD COLUMN voided_by TEXT`);
  if (!mtCols.includes('void_reason'))      db.exec(`ALTER TABLE money_transfers ADD COLUMN void_reason TEXT`);
  if (!mtCols.includes('voided_client_id')) db.exec(`ALTER TABLE money_transfers ADD COLUMN voided_client_id INTEGER`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_money_transfers_voided ON money_transfers(voided_at)`);
  console.log('[DB] ✅ Migration 100: money_transfers void columns ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 100 error (transfer void):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 101: ربط سدادات القروض القديمة بقروضها (loan_payment → loan_received)
//   الحركات القديمة اتسجّلت من غير reference، فالمتبقّي على كل قرض كان بيبان غلط
//   (القرض يفضل مفتوح رغم إنه اتسدد). بنربط بأفضل تقدير:
//     Pass 1 — مطابقة تامة للمبلغ مع متبقّي قرض (سداد كامل، أعلى ثقة).
//     Pass 2 — FIFO: كل سداد باقٍ يترّبط بأقدم قرض يسعه في متبقّيه (سداد جزئي).
//   مأمونة: مبتربطش أي سداد أكبر من المتبقّي (مفيش overpay). idempotent:
//   بتعالج بس السدادات غير المربوطة، فبعد أول تشغيل بتبقى no-op عملياً.
try {
  const stCols = db.prepare("PRAGMA table_info(safe_transactions)").all().map(c => c.name);
  if (stCols.includes('sub_type') && stCols.includes('reference_type') && stCols.includes('reference_id')) {
    const unlinked = db.prepare(`
      SELECT id, amount, created_at FROM safe_transactions
      WHERE deleted_at IS NULL AND type = 'withdrawal' AND sub_type = 'loan_payment'
        AND (reference_type IS NULL OR reference_type != 'loan' OR reference_id IS NULL)
      ORDER BY created_at ASC, id ASC
    `).all();

    if (unlinked.length) {
      const loans = db.prepare(`
        SELECT lr.id, lr.amount,
          COALESCE((
            SELECT SUM(lp.amount) FROM safe_transactions lp
            WHERE lp.deleted_at IS NULL AND lp.type = 'withdrawal' AND lp.sub_type = 'loan_payment'
              AND lp.reference_type = 'loan' AND lp.reference_id = lr.id
          ), 0) AS paid
        FROM safe_transactions lr
        WHERE lr.deleted_at IS NULL AND lr.type = 'deposit' AND lr.sub_type = 'loan_received'
        ORDER BY lr.created_at ASC, lr.id ASC
      `).all()
        .map(l => ({ id: l.id, remaining: (Number(l.amount) || 0) - (Number(l.paid) || 0) }))
        .filter(l => l.remaining > 0.005);

      const EPS = 0.005;
      const link = db.prepare(`UPDATE safe_transactions SET reference_type = 'loan', reference_id = ? WHERE id = ?`);
      const used = new Set();
      let linked = 0;

      const doLink = db.transaction(() => {
        // Pass 1: مطابقة تامة (سداد كامل)
        for (const pay of unlinked) {
          if (used.has(pay.id)) continue;
          const amt = Number(pay.amount) || 0;
          const loan = loans.find(l => l.remaining > EPS && Math.abs(l.remaining - amt) <= EPS);
          if (loan) {
            link.run(loan.id, pay.id);
            loan.remaining = 0;
            used.add(pay.id);
            linked++;
          }
        }
        // Pass 2: FIFO للجزئي (بدون تجاوز المتبقّي)
        for (const pay of unlinked) {
          if (used.has(pay.id)) continue;
          const amt = Number(pay.amount) || 0;
          const loan = loans.find(l => l.remaining > EPS && amt <= l.remaining + EPS);
          if (loan) {
            link.run(loan.id, pay.id);
            loan.remaining -= amt;
            used.add(pay.id);
            linked++;
          }
        }
      });
      doLink();
      console.log(`[DB] ✅ Migration 101: linked ${linked}/${unlinked.length} legacy loan repayments`);
    } else {
      console.log('[DB] ✅ Migration 101: no legacy loan repayments to link');
    }
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 101 error (loan repayment backfill):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 102: أعمدة محفظة السلفة + ربطها بحركة الخزينة
//   السلفة بقت "مقدم راتب": بتخرج كاش من الخزينة/المحفظة وقت صرفها. محتاجين
//   نعرف اتصرفت من أي محفظة، ونربطها بصف safe_transactions اللي خصم الكاش.
try {
  const advCols = db.prepare("PRAGMA table_info(employee_advances)").all().map(c => c.name);
  if (!advCols.includes('payment_method'))     db.exec("ALTER TABLE employee_advances ADD COLUMN payment_method TEXT DEFAULT 'cash'");
  if (!advCols.includes('wallet_type'))        db.exec("ALTER TABLE employee_advances ADD COLUMN wallet_type TEXT DEFAULT 'cash'");
  if (!advCols.includes('wallet_id'))          db.exec("ALTER TABLE employee_advances ADD COLUMN wallet_id INTEGER");
  if (!advCols.includes('disbursement_tx_id')) db.exec("ALTER TABLE employee_advances ADD COLUMN disbursement_tx_id INTEGER");
  if (!advCols.includes('disbursed_at'))       db.exec("ALTER TABLE employee_advances ADD COLUMN disbursed_at TEXT");
  // ضمان وجود جدول حركات المحافظ (بيستخدمه صرف الراتب والسلفة للمحافظ غير الكاش،
  // لكن مفيش CREATE ليه في السكيمة — idempotent، no-op لو موجود بالفعل).
  db.exec(`CREATE TABLE IF NOT EXISTS wallet_transactions(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id INTEGER,
    type TEXT,
    amount REAL,
    balance_after REAL,
    note TEXT,
    reference_type TEXT,
    reference_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  console.log('[DB] ✅ Migration 102: employee_advances wallet columns + wallet_transactions ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 102 error (advance wallet columns):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 103: خصومات الموظفين المعلّقة (خصم يُخصم من الراتب — بدون حركة كاش)
//   الخصم بيقلّل صافي الراتب فقط (الفلوس بتفضل عند المحل)، عكس السلفة اللي بتخرج كاش.
//   بيتسجّل pending، وبيتخصم تلقائياً من أول راتب يتصرف للموظف، وبعدها يبقى applied.
try {
  db.exec(`CREATE TABLE IF NOT EXISTS employee_deductions(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    applied_salary_id INTEGER,
    applied_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    created_by TEXT,
    FOREIGN KEY(employee_id) REFERENCES employees(id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_employee_deductions_emp ON employee_deductions(employee_id, status)`);
  console.log('[DB] ✅ Migration 103: employee_deductions ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 103 error (employee_deductions):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 104: ربط عمولة الفني بالراتب اللي بتتصرف فيه (حجز عند الحساب)
//   قبل كده الصرف كان بيعلّم كل عمولات الشهر pending→paid حتى اللي اتسجلت
//   بعد حساب الراتب (كانت بتضيع من غير ما تتصرف). دلوقتي العمولة بتتحجز
//   بـapplied_salary_id وقت حساب الراتب، والصرف بيعلّم المحجوز بس.
try {
  const tcCols = db.prepare(`PRAGMA table_info(technician_commissions)`).all();
  if (tcCols.length && !tcCols.find(c => c.name === 'applied_salary_id')) {
    db.exec(`ALTER TABLE technician_commissions ADD COLUMN applied_salary_id INTEGER`);
    console.log('[DB] ✅ Migration 104: technician_commissions.applied_salary_id added');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 104 error (commission applied_salary_id):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 105: ربط فني الصيانة بالـID مش بالاسم
//   العمولة كانت بتتربط بـassigned_tech_name نصياً — تعديل اسم الموظف كان
//   بيقطع الربط وعمولات التذاكر القديمة تضيع بصمت. بنضيف assigned_tech_id
//   (الـindex القديم idx_repair_tickets_assigned كان بيشاور عليه وهو مش موجود)
//   ونعبّيه للتذاكر الحالية من الاسم طالما لسه بيطابق موظف.
try {
  const rtCols = db.prepare(`PRAGMA table_info(repair_tickets)`).all();
  if (rtCols.length && !rtCols.find(c => c.name === 'assigned_tech_id')) {
    db.exec(`ALTER TABLE repair_tickets ADD COLUMN assigned_tech_id INTEGER`);
    db.exec(`
      UPDATE repair_tickets SET assigned_tech_id = (
        SELECT e.id FROM employees e
        WHERE TRIM(e.name) = TRIM(repair_tickets.assigned_tech_name) COLLATE NOCASE
        LIMIT 1
      )
      WHERE assigned_tech_name IS NOT NULL AND assigned_tech_name != ''
    `);
    console.log('[DB] ✅ Migration 105: repair_tickets.assigned_tech_id added + backfilled');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 105 error (assigned_tech_id):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 106: إعادة بناء technician_commissions بـ ticket_id nullable
//   + ON DELETE SET NULL. الـFK القديم (NOT NULL بدون ON DELETE) كان بيمنع
//   حذف أي تذكرة متسلّمة عليها عمولة فني — الحذف كان بيفشل بخطأ
//   "FOREIGN KEY constraint failed" مبهم. بعد الإعادة: حذف التذكرة بيسيب
//   سجل العمولة للتاريخ (ticket_no محفوظ نصياً) والمعالجة المالية بتتم
//   في راوت الحذف نفسه.
try {
  const tc106 = db.prepare(`PRAGMA table_info(technician_commissions)`).all();
  const ticketIdCol106 = tc106.find(c => c.name === 'ticket_id');
  if (ticketIdCol106 && ticketIdCol106.notnull === 1) {
    db.exec(`PRAGMA foreign_keys = OFF`);
    try {
      db.exec(`
        CREATE TABLE technician_commissions_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id INTEGER NOT NULL,
          employee_name TEXT NOT NULL,
          ticket_id INTEGER,
          ticket_no TEXT,
          ticket_cost REAL NOT NULL DEFAULT 0,
          commission_pct REAL NOT NULL DEFAULT 0,
          commission_amount REAL NOT NULL DEFAULT 0,
          status TEXT DEFAULT 'pending',
          created_at TEXT DEFAULT (datetime('now','localtime')),
          commission_base REAL NOT NULL DEFAULT 0,
          entry_type TEXT NOT NULL DEFAULT 'commission',
          note TEXT,
          applied_salary_id INTEGER,
          FOREIGN KEY(employee_id) REFERENCES employees(id),
          FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE SET NULL
        );
        INSERT INTO technician_commissions_new
          (id, employee_id, employee_name, ticket_id, ticket_no, ticket_cost,
           commission_pct, commission_amount, status, created_at,
           commission_base, entry_type, note, applied_salary_id)
        SELECT id, employee_id, employee_name, ticket_id, ticket_no, ticket_cost,
               commission_pct, commission_amount, status, created_at,
               commission_base, entry_type, note, applied_salary_id
        FROM technician_commissions;
        DROP TABLE technician_commissions;
        ALTER TABLE technician_commissions_new RENAME TO technician_commissions;
      `);
      console.log('[DB] ✅ Migration 106: technician_commissions rebuilt (nullable ticket_id + ON DELETE SET NULL)');
    } finally {
      db.exec(`PRAGMA foreign_keys = ON`);
    }
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 106 error (technician_commissions rebuild):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 107: تنضيف package_price المنسوخ في تذاكر التعديل
//   تذكرة التعديل بتشيل "فرق" السعر بس، لكن الإنشاء كان بينسخ فيها سعر
//   الأصلية كاملاً — فكان بيظهر في الواجهة كأنه السعر المطلوب والمستخدم
//   يأكده → تضاعف الإجمالي. بنصفّره للتذاكر الموجودة (الحسابات المالية
//   كلها بتقرا total_cost — العملية آمنة). إجراء idempotent.
try {
  const adjFix = db.prepare(
    `UPDATE repair_tickets SET package_price = NULL WHERE is_adjustment = 1 AND package_price IS NOT NULL`
  ).run();
  if (adjFix.changes > 0) {
    console.log(`[DB] ✅ Migration 107: cleared copied package_price on ${adjFix.changes} adjustment ticket(s)`);
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 107 error (adjustment package_price cleanup):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 108: تنضيف عكس المدفوعات الغلط اللي سجّله حذف تذاكر الصيانة
//   حذف التذكرة كان بيسحب قيمة الدفعات من cash_ledger (درج كاش نقطة البيع!)
//   ومن أرصدة المحافظ — مع إن فلوس الصيانة عمرها ما بتتسجل هناك (بتترحّل
//   للخزنة الرئيسية عند تقفيل يومية الصيانة بس). النتيجة: الدرج/المحفظة
//   بيروحوا بالسالب بقيمة التذكرة المحذوفة. بنشيل القيود الغلط دي ونرجّع
//   أرصدة المحافظ. إجراء idempotent (بعد أول مرة مفيش صفوف تتلمس).
try {
  const badLedger = db.prepare(`DELETE FROM cash_ledger WHERE ref LIKE 'repair_delete_%'`).run();
  if (badLedger.changes > 0) {
    console.log(`[DB] ✅ Migration 108: removed ${badLedger.changes} bogus repair-delete cash_ledger row(s)`);
  }
  const badWtx = db.prepare(`SELECT * FROM wallet_transactions WHERE reference_type = 'repair_delete'`).all();
  for (const wtx of badWtx) {
    const w = db.prepare(`SELECT id, balance FROM payment_wallets WHERE id = ?`).get(wtx.wallet_id);
    if (w) {
      // عكس أثر الحركة الغلط على رصيد المحفظة (out كانت خصمت → نرجّع، والعكس)
      const delta = wtx.type === 'out' ? (wtx.amount || 0) : -(wtx.amount || 0);
      db.prepare(`UPDATE payment_wallets SET balance = ? WHERE id = ?`).run((w.balance || 0) + delta, wtx.wallet_id);
    }
    db.prepare(`DELETE FROM wallet_transactions WHERE id = ?`).run(wtx.id);
  }
  if (badWtx.length > 0) {
    console.log(`[DB] ✅ Migration 108: reversed ${badWtx.length} bogus repair-delete wallet transaction(s)`);
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 108 error (repair-delete ledger cleanup):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 109: خيار توقيت تسجيل تذكرة الصيانة في كشف حساب العميل
//   دين الصيانة محسوب لحظياً من repair_tickets (مفيش قيد مخزّن)، فكان
//   بيظهر في كشف الحساب من لحظة الاستلام. العمود ده بيخلي القرار اختياري:
//     ledger_defer = 0 → يظهر من الاستلام (السلوك القديم — الافتراضي للأعمدة القديمة)
//     ledger_defer = 1 → ميظهرش إلا بعد التسليم (status = 'delivered')
//   الأعمدة القديمة بتتعبّى 0 تلقائياً (DEFAULT 0) فمفيش أي تغيير في الأرقام
//   التاريخية. حسابات الرصيد في db.js بتضيف الشرط
//   (COALESCE(ledger_defer,0)=0 OR status='delivered').
try {
  const rt109 = db.prepare(`PRAGMA table_info(repair_tickets)`).all();
  if (rt109.length && !rt109.find(c => c.name === 'ledger_defer')) {
    db.exec(`ALTER TABLE repair_tickets ADD COLUMN ledger_defer INTEGER NOT NULL DEFAULT 0`);
    console.log('[DB] ✅ Migration 109: repair_tickets.ledger_defer added (default 0 = show from intake)');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 109 error (ledger_defer):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 110: التكلفة المتوقعة (حقل معلوماتي على إيصال الاستلام فقط)
//   قيمة نصّية/رقمية بتتكتب وقت الاستلام وبتظهر في إيصال الاستلام بس —
//   مبتدخلش أي حساب مالي (مش زي total_cost/package_price). منفصلة تماماً.
try {
  const rt110 = db.prepare(`PRAGMA table_info(repair_tickets)`).all();
  if (rt110.length && !rt110.find(c => c.name === 'expected_cost')) {
    db.exec(`ALTER TABLE repair_tickets ADD COLUMN expected_cost REAL`);
    console.log('[DB] ✅ Migration 110: repair_tickets.expected_cost added (receipt-only, no financial effect)');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 110 error (expected_cost):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 111: سجل الأصناف التالفة/الهالكة (تقرير الهالك)
//   مصدر موحّد لتقرير الهالك عبر الأنواع (جهاز/إكسسوار/قطعة غيار). كل عملية
//   تعليم تالف بتخصم من المخزون (devices.status='scrapped' أو نقص الكمية)
//   وبتسجّل صف هنا. الخسارة نفسها بتظهر تلقائياً كنقص في رأس المال (قيمة
//   المخزون بالتكلفة) — الجدول ده توثيقي/تقريري فقط، مبيأثرش على أي حساب،
//   ومفيش حركة خزينة (التلف مش بيطلّع كاش).
//   ⚠️ 2026-11-29: صفوف الإكسسوار/القطع بقت بند في قائمة الدخل (computeProfitStatement
//   في db.js)، والمرتجع التالف بيكتب صف هنا كمان. صفوف الأجهزة لسه توثيقية بس.
try {
  const dmgExists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='damaged_items'`).get();
  if (!dmgExists) {
    db.exec(`
      CREATE TABLE damaged_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_type TEXT NOT NULL,            -- 'device' | 'accessory' | 'repair_part'
        item_id INTEGER,
        item_name TEXT,
        qty REAL NOT NULL DEFAULT 1,
        unit_cost REAL NOT NULL DEFAULT 0,
        total_loss REAL NOT NULL DEFAULT 0,
        reason TEXT,
        warehouse_id INTEGER,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_damaged_items_created_at ON damaged_items(created_at)`);
    console.log('[DB] ✅ Migration 111: damaged_items table created (scrap/damage loss log)');
  }
} catch (e) {
  recordMigrationFailure('[DB] Migration 111 error (damaged_items):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 112: نظام عمولات البائعين + التارجت الشهري
//   - users.employee_id: ربط حساب الدخول بالموظف (المبيعات بتتسجل على user
//     والرواتب على employee — الربط ده هو أساس عمولة البائع)
//   - employees: نسبة عمولة المبيعات (على ربح الفاتورة) + تارجت شهري
//     (على قيمة المبيعات — يتعرض للبائع بدون كشف الأرباح) + مكافأة التحقيق
//     + نسبة إضافية على ما فوق التارجت
//   - sales_commissions: دفتر عمولات البائعين — نفس دورة حياة عمولات الفنيين
//     (pending → محجوزة لراتب applied_salary_id → paid، وعكس بصف reversal
//     سالب عند المرتجع — يدعم العكس الجزئي بالكمية عبر original_commission_id)
//   - employee_targets: سجل تقييم التارجت الشهري (snapshot عند حساب الراتب)
//   - employee_salaries: عمودا sales_commission و target_bonus
try {
  const userCols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  if (!userCols.includes('employee_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN employee_id INTEGER`);
    console.log('[DB] ✅ Migration 112: users.employee_id added');
  }

  const empCols = db.prepare("PRAGMA table_info(employees)").all().map(c => c.name);
  if (!empCols.includes('sales_commission_pct')) db.exec(`ALTER TABLE employees ADD COLUMN sales_commission_pct REAL NOT NULL DEFAULT 0`);
  if (!empCols.includes('monthly_target'))       db.exec(`ALTER TABLE employees ADD COLUMN monthly_target REAL NOT NULL DEFAULT 0`);
  if (!empCols.includes('target_reward'))        db.exec(`ALTER TABLE employees ADD COLUMN target_reward REAL NOT NULL DEFAULT 0`);
  if (!empCols.includes('over_target_pct'))      db.exec(`ALTER TABLE employees ADD COLUMN over_target_pct REAL NOT NULL DEFAULT 0`);

  const scExists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='sales_commissions'`).get();
  if (!scExists) {
    db.exec(`
      CREATE TABLE sales_commissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        employee_name TEXT,
        user_id INTEGER,
        invoice_number TEXT,
        sale_type TEXT NOT NULL,              -- 'device' | 'accessory' | 'repair_part'
        sale_id INTEGER NOT NULL,             -- sales.id / accessory_movements.id / movement_id لقطع الغيار
        profit_base REAL NOT NULL DEFAULT 0,  -- ربح السطر (بيع - خصم - تكلفة) وقت البيع
        commission_pct REAL NOT NULL DEFAULT 0,
        commission_amount REAL NOT NULL DEFAULT 0,
        entry_type TEXT NOT NULL DEFAULT 'commission',  -- commission | reversal
        original_commission_id INTEGER,       -- للـ reversal: العمولة الأصلية المعكوسة
        status TEXT NOT NULL DEFAULT 'pending',         -- pending | paid
        applied_salary_id INTEGER,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_comm_employee ON sales_commissions(employee_id, status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_comm_sale ON sales_commissions(sale_type, sale_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_comm_salary ON sales_commissions(applied_salary_id)`);
    console.log('[DB] ✅ Migration 112: sales_commissions table created');
  }

  const tgExists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='employee_targets'`).get();
  if (!tgExists) {
    db.exec(`
      CREATE TABLE employee_targets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        year INTEGER NOT NULL,
        month INTEGER NOT NULL,
        target_amount REAL NOT NULL DEFAULT 0,
        reward_amount REAL NOT NULL DEFAULT 0,
        over_target_pct REAL NOT NULL DEFAULT 0,
        achieved_amount REAL,                 -- قيمة المبيعات الصافية عند التقييم
        reward_given REAL,                    -- المكافأة الفعلية اللي دخلت الراتب
        status TEXT NOT NULL DEFAULT 'evaluated',
        applied_salary_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(employee_id, year, month),
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      )
    `);
    console.log('[DB] ✅ Migration 112: employee_targets table created');
  }

  const salCols112 = db.prepare("PRAGMA table_info(employee_salaries)").all().map(c => c.name);
  if (!salCols112.includes('sales_commission')) db.exec(`ALTER TABLE employee_salaries ADD COLUMN sales_commission REAL DEFAULT 0`);
  if (!salCols112.includes('target_bonus'))     db.exec(`ALTER TABLE employee_salaries ADD COLUMN target_bonus REAL DEFAULT 0`);
  console.log('[DB] ✅ Migration 112: sales commissions + monthly targets ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 112 error (sales commissions/targets):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 113: مكافآت الموظفين المعلّقة (مرآة employee_deductions)
//   حافز/مكافأة تتسجل في أي وقت بسبب واضح (تميز، انضباط، مجهود إضافي...)
//   بتتجمع تلقائياً في أول راتب يُحسب للموظف (بند "الحوافز/المكافآت")
//   وتتعلّم applied عند صرف الراتب. مفيش حركة كاش وقت التسجيل.
try {
  db.exec(`CREATE TABLE IF NOT EXISTS employee_bonuses(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    applied_salary_id INTEGER,
    applied_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    created_by TEXT,
    FOREIGN KEY(employee_id) REFERENCES employees(id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_employee_bonuses_emp ON employee_bonuses(employee_id, status)`);
  console.log('[DB] ✅ Migration 113: employee_bonuses ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 113 error (employee_bonuses):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 114: إرسال الفواتير واتساب (Baileys من رقم صاحب المحل)
//   - whatsapp_send_queue: طابور الإرسال — كل رسالة بتمر من هنا حصرياً
//     (worker تسلسلي واحد في main/whatsapp-service.js مع jitter وسقف يومي)
//   - whatsapp_send_log: سجل مرئي لصاحب المحل بكل محاولة (نجاح/فشل/تخطي)
//   - whatsapp_inbound_pending: وضع inbound-first — الفاتورة بتستنى العميل
//     يبعت كلمة "فاتورة" فيرد السيستم (أقل خطر حظر من الإرسال البارد)
//   - whatsapp_contact_stats: عدّاد إرسال/رد لكل رقم (reply-rate guard)
try {
  db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_send_queue(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER,
    invoice_number TEXT,
    phone_raw TEXT,
    phone_e164 TEXT,
    jid TEXT,
    customer_name TEXT,
    message_text TEXT,
    receipt_html TEXT,
    origin TEXT NOT NULL DEFAULT 'outbound',      -- outbound | inbound_reply
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','sending','sent','failed','bad_phone','no_whatsapp','cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    sent_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_queue_status ON whatsapp_send_queue(status)`);

  db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_send_log(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id INTEGER,
    sale_id INTEGER,
    invoice_number TEXT,
    phone_e164 TEXT,
    status TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_log_date ON whatsapp_send_log(created_at)`);

  db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_inbound_pending(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER,
    invoice_number TEXT,
    phone_e164 TEXT NOT NULL,
    customer_name TEXT,
    message_text TEXT,
    receipt_html TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','queued','expired')),
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    expires_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_inbound_phone ON whatsapp_inbound_pending(phone_e164, status)`);

  db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_contact_stats(
    phone_e164 TEXT PRIMARY KEY,
    sends INTEGER NOT NULL DEFAULT 0,
    replies INTEGER NOT NULL DEFAULT 0,
    last_send_at TEXT,
    last_reply_at TEXT
  )`);

  const waDefaults = [
    ['whatsappEnabled', '0'],
    ['whatsappRiskAccepted', '0'],
    ['whatsappMode', 'inbound_first'],           // inbound_first | outbound
    ['whatsappAutoSend', '0'],
    ['whatsappKeyword', 'فاتورة'],
    ['whatsappFooterText', 'شكراً لتعاملكم معنا — لأي استفسار رد علينا هنا 🙏'],
    ['whatsappMinDelaySec', '10'],
    ['whatsappJitterSec', '15'],
    ['whatsappDailyCap', '50'],
    ['whatsappWarmupEnabled', '1'],
    ['whatsappSendWindowStart', '0'],
    ['whatsappSendWindowEnd', '24'],
    ['whatsappNoReplyLimit', '0'], // 0 = مقفول (الفواتير إرسال باتجاه واحد، العميل مش لازم يرد)
    ['whatsappInvoiceFormat', 'pdf'], // pdf | image — شكل الفاتورة المرفقة (2026-10-16)
  ];
  const waIns = db.prepare(`INSERT OR IGNORE INTO settings (key, value, category) VALUES (?, ?, 'whatsapp')`);
  for (const [k, v] of waDefaults) waIns.run(k, v);
  // Migration 116: القيمة القديمة كانت 5 (كانت بتوقف إرسال الفواتير للعملاء اللي
  // مبيردوش — وده غلط للفواتير). نرجّعها 0 (مقفولة) للتثبيتات اللي لسه على 5.
  db.prepare(`UPDATE settings SET value='0' WHERE key='whatsappNoReplyLimit' AND value='5'`).run();
  // Migration 117: الافتراضي القديم لساعات الإرسال كان 10→22 — الافتراضي الجديد
  // طول اليوم (0→24). نحدّث بس التثبيتات اللي لسه على القيم القديمة.
  db.prepare(`UPDATE settings SET value='0' WHERE key='whatsappSendWindowStart' AND value='10'`).run();
  db.prepare(`UPDATE settings SET value='24' WHERE key='whatsappSendWindowEnd' AND value='22'`).run();
  console.log('[DB] ✅ Migration 114: whatsapp invoice sending ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 114 error (whatsapp):', e);
}

// ═══════════════════════════════════════════════════════════════════
// Migration 115: استقبال رسائل المحافظ من تليفون صاحب المحل (owner build)
//   الموبايل بيقرأ SMS فودافون كاش/انستاباي… ويبعتها كـ mobile_requests
//   بنوع wallet_transfer → بتتسجل هنا كطابور مراجعة (مفيش ترحيل صامت
//   على أرصدة المحافظ — الترحيل بيتم يدوياً من شاشة التحويلات).
try {
  db.exec(`CREATE TABLE IF NOT EXISTS wallet_sms_transfers(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedupe_hash TEXT NOT NULL UNIQUE,
    provider TEXT,                                -- vodafone_cash | instapay | etisalat_cash | orange_cash | we_cash
    direction TEXT CHECK(direction IN ('in','out')),
    amount REAL,
    counterparty TEXT,
    reference_id TEXT,
    balance_after REAL,
    raw_text TEXT NOT NULL,
    sender_id TEXT,
    parsed INTEGER NOT NULL DEFAULT 1,
    received_at TEXT,
    uploaded_at TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','linked','created','ignored')),
    matched_transfer_id INTEGER,
    match_confidence REAL,
    reviewed_by TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wallet_sms_status ON wallet_sms_transfers(status)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wallet_sms_received ON wallet_sms_transfers(received_at)`);
  console.log('[DB] ✅ Migration 115: wallet_sms_transfers ready');
} catch (e) {
  recordMigrationFailure('[DB] Migration 115 error (wallet_sms_transfers):', e);
}

  console.timeEnd('[DB] All migrations');

  // ═══════════════════════════════════════════════════════════════════
  // CREATE INDEXES AFTER MIGRATIONS (to avoid errors with old databases)
  // ═══════════════════════════════════════════════════════════════════
  console.log('[DB] 📇 Creating indexes...');
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier ON purchase_invoices(supplier_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_invoices_status ON purchase_invoices(status);
      CREATE INDEX IF NOT EXISTS idx_purchase_invoices_date ON purchase_invoices(invoice_date);
      CREATE INDEX IF NOT EXISTS idx_purchase_invoice_items_invoice ON purchase_invoice_items(invoice_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_invoice_items_accessory ON purchase_invoice_items(accessory_id);
      CREATE INDEX IF NOT EXISTS idx_accessory_movements_accessory ON accessory_movements(accessory_id);
      CREATE INDEX IF NOT EXISTS idx_accessory_movements_type ON accessory_movements(type);
      CREATE INDEX IF NOT EXISTS idx_accessory_movements_date ON accessory_movements(created_at);
      CREATE INDEX IF NOT EXISTS idx_warehouse_items_warehouse ON warehouse_items(warehouse_id);
      CREATE INDEX IF NOT EXISTS idx_warehouse_items_category ON warehouse_items(category);
      CREATE INDEX IF NOT EXISTS idx_warehouse_items_status ON warehouse_items(status);
      CREATE INDEX IF NOT EXISTS idx_warehouse_movements_warehouse ON warehouse_movements(warehouse_id);
      CREATE INDEX IF NOT EXISTS idx_warehouse_movements_item ON warehouse_movements(item_id);
      CREATE INDEX IF NOT EXISTS idx_warehouse_movements_type ON warehouse_movements(type);

      -- ═══════════════════════════════════════════════════════════════
      -- 🚀 PERFORMANCE INDEXES - فهارس إضافية لتسريع الاستعلامات
      -- ═══════════════════════════════════════════════════════════════

      -- Sales Performance Indexes
      CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at);
      CREATE INDEX IF NOT EXISTS idx_sales_date_status ON sales(created_at, status);
      CREATE INDEX IF NOT EXISTS idx_sales_user ON sales(user_id);

      -- Purchases Performance Indexes
      CREATE INDEX IF NOT EXISTS idx_purchases_created_at ON purchases(created_at);
      CREATE INDEX IF NOT EXISTS idx_purchases_date_type ON purchases(created_at, purchase_type);
      CREATE INDEX IF NOT EXISTS idx_purchases_device ON purchases(device_id);

      -- Devices Performance Indexes
      CREATE INDEX IF NOT EXISTS idx_devices_model ON devices(model);
      CREATE INDEX IF NOT EXISTS idx_devices_warehouse_status ON devices(warehouse_id, status);

      -- Cash Ledger Performance Indexes
      CREATE INDEX IF NOT EXISTS idx_cash_ledger_created ON cash_ledger(created_at);
      CREATE INDEX IF NOT EXISTS idx_cash_ledger_wallet ON cash_ledger(wallet_type);

      -- Supplier Transactions Performance Indexes
      CREATE INDEX IF NOT EXISTS idx_supplier_trans_created ON supplier_transactions(created_at);
      CREATE INDEX IF NOT EXISTS idx_supplier_trans_type ON supplier_transactions(type);

      -- Accessories Performance Indexes
      CREATE INDEX IF NOT EXISTS idx_accessories_name ON accessories(name);
      CREATE INDEX IF NOT EXISTS idx_accessories_supplier ON accessories(supplier_id);

      -- ═══════════════════════════════════════════════════════════════
      -- V3 Composite Indexes - for frequent join/filter queries
      -- ═══════════════════════════════════════════════════════════════

      -- Sales: client balance calculation (frequent)
      CREATE INDEX IF NOT EXISTS idx_sales_client_status_date ON sales(client_id, status, created_at);

      -- Accessory movements: sales filtering
      CREATE INDEX IF NOT EXISTS idx_acc_movements_type_date ON accessory_movements(type, created_at);
      CREATE INDEX IF NOT EXISTS idx_acc_movements_accessory_type ON accessory_movements(accessory_id, type);

      -- Repair tickets: status dashboard
      CREATE INDEX IF NOT EXISTS idx_repair_tickets_status_date ON repair_tickets(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_repair_tickets_assigned ON repair_tickets(assigned_tech_id, status);

      -- Cash ledger: wallet + date for reports
      CREATE INDEX IF NOT EXISTS idx_cash_ledger_kind_date ON cash_ledger(kind, created_at);
      CREATE INDEX IF NOT EXISTS idx_cash_ledger_wallet_kind ON cash_ledger(wallet_type, kind);

      -- Safe transactions: type + date for reports
      CREATE INDEX IF NOT EXISTS idx_safe_trans_type_date ON safe_transactions(type, created_at);

      -- Repair parts POS sales
      CREATE INDEX IF NOT EXISTS idx_rp_pos_sales_date ON repair_parts_pos_sales(created_at);
      CREATE INDEX IF NOT EXISTS idx_rp_pos_sales_status ON repair_parts_pos_sales(status);

      -- Devices: warehouse + status (inventory page)
      CREATE INDEX IF NOT EXISTS idx_devices_warehouse_status ON devices(warehouse_id, status);

      -- Purchases: date + type
      CREATE INDEX IF NOT EXISTS idx_purchases_date_type ON purchases(created_at, purchase_type);
    `);
    console.log('[DB] ✅ Indexes created successfully');
  } catch (e) {
    recordMigrationFailure('[DB] ⚠️ Some indexes could not be created:', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // SECURE ADMIN SETUP - إعداد المسؤول الآمن
  // ═══════════════════════════════════════════════════════════════════
  // 🛡️ نافذة الترقيات (applying = 1) بتتقفل هنا مؤقتاً: تجهيز المخازن
  //    الافتراضية بيعتمد على **تريجر ختم الفرع** (M141) — على جهاز فرع،
  //    الإدخال من غير الختم بياخد branch_id = 1 ويخبط في مخازن الفرع 1
  //    بقيد UNIQUE(branch_id, name). بترجع تتفتح بعد البلوك ده على طول.
  try { db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); } catch (_) {}
  console.time('[DB] Admin & Warehouses setup');
  
  // التحقق من وجود أي مستخدمين في النظام
  const userCount = db.prepare(`SELECT COUNT(*) as count FROM users`).get().count;
  
  if (userCount === 0) {
    // لا يوجد أي مستخدمين - هذا أول تشغيل
    console.log('[DB] ⚠️  No users found - First time setup');
    console.log('[DB] 🔧 Creating default admin user...');
    
    const hashedPassword = hashPassword('admin123');
    db.prepare(`
      INSERT INTO users(username, password_hash, display_name, role)
      VALUES ('admin', ?, 'المدير', 'admin')
    `).run(hashedPassword);
    
    console.log('[DB] ✅ Default admin created successfully!');
    console.log('[DB] ═══════════════════════════════════════');
    console.log('[DB] 📌 Login Credentials:');
    console.log('[DB]    Username: admin');
    console.log('[DB]    Password: admin123');
    console.log('[DB] ═══════════════════════════════════════');
    console.log('[DB] ⚠️  IMPORTANT: Change this password after first login!');
  }
  
  console.log('[DB] Registering protocol handler...');

  // ═══════════════════════════════════════════════════════════════════
  // ADMIN USER INITIALIZATION - إنشاء admin إذا لم يكن موجود
  // ═══════════════════════════════════════════════════════════════════
  try {
    const adminCount = db.prepare(`SELECT COUNT(*) as count FROM users WHERE role = 'admin'`).get();
    if (adminCount.count === 0) {
      const hashedPassword = hashPassword('admin123');
      db.prepare(`
        INSERT INTO users (username, password_hash, role) 
        VALUES (?, ?, 'admin')
      `).run('admin', hashedPassword);
      console.log('[DB] ✅ Default admin user created (username: admin, password: admin123)');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Error creating admin user:', e);
  }


  // ═══════════════════════════════════════════════════════════════════
  // WAREHOUSES INITIALIZATION - إنشاء المخازن الافتراضية
  // ═══════════════════════════════════════════════════════════════════
  try {
    const warehouseCount = db.prepare(`SELECT COUNT(*) as count FROM warehouses`).get().count;
    
    if (warehouseCount === 0) {
      console.log('[DB] 📦 Creating default warehouses...');
      
      db.prepare(`
        INSERT INTO warehouses (name, type, icon, description, color, target_page)
        VALUES 
          ('الأجهزة', 'devices', '📱', 'مخزن الموبايلات والأجهزة الإلكترونية', '#10b981', 'inventory.html'),
          ('الإكسسوارات', 'accessories', '🎧', 'مخزن إكسسوارات الموبايل', '#8b5cf6', 'warehouse-accessories.html'),
          ('قطع غيار الصيانة', 'repair_parts', '🔧', 'مخزن قطع غيار الصيانة', '#f59e0b', 'repairs.html')
      `).run();
      
      console.log('[DB] ✅ Default warehouses created successfully!');
    } else {
      // التحقق من وجود مخازن أساسية وإضافتها إذا لم تكن موجودة
      console.log('[DB] 📦 Checking default warehouses...');
      
      const defaultWarehouses = [
        { name: 'الأجهزة', type: 'devices', icon: '📱', description: 'مخزن الموبايلات والأجهزة الإلكترونية', color: '#10b981', target_page: 'inventory.html' },
        { name: 'الإكسسوارات', type: 'accessories', icon: '🎧', description: 'مخزن إكسسوارات الموبايل', color: '#8b5cf6', target_page: 'warehouse-accessories.html' },
        { name: 'قطع غيار الصيانة', type: 'repair_parts', icon: '🔧', description: 'مخزن قطع غيار الصيانة', color: '#f59e0b', target_page: 'repairs.html' }
      ];
      
      // 🔴 الفحص **بفرع الجهاز**. من غيره الفرع الجديد **مايتعملّهوش ولا
      //    مخزن**: المزامنة بتنزّل مخازن الفرع الرئيسي عنده، فالفحص يلاقي
      //    `type='devices'` موجود ويستنتج «تمام» — والنتيجة فرع بلا مخزن
      //    أجهزة ولا إكسسوار ولا قطع غيار، فمفيش مكان يستقبل بضاعة أصلاً.
      //    (نفس عيلة باج المحافظ الافتراضية.)
      //    و`branch_id` لسه ماتضافش عند أول تهيئة → بنرجع للفحص القديم.
      const branchAware = hasBranchColumn(db, 'warehouses');
      const myBranch = currentBranchOrDefault(db);
      for (const wh of defaultWarehouses) {
        const existing = branchAware
          ? db.prepare(`SELECT id FROM warehouses WHERE type = ? AND branch_id = ?`).get(wh.type, myBranch)
          : db.prepare(`SELECT id FROM warehouses WHERE type = ?`).get(wh.type);
        if (!existing) {
          console.log(`[DB] ➕ Adding missing default warehouse: ${wh.name}`);
          db.prepare(`
            INSERT INTO warehouses (name, type, icon, description, color, target_page)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(wh.name, wh.type, wh.icon, wh.description, wh.color, wh.target_page);
        }
      }
    }

    // 🏛️ مخزن الأصول الثابتة (أثاث/عدة شغل/أجهزة قياس) — أصول رأس مال مش بضاعة بيع.
    //   is_storage_only=1 → يتستبعد تلقائياً من نقطة البيع والجرد. قيمته بالتكلفة تدخل رأس المال.
    //   بيتزرع للـDB الجديدة والقديمة (مرة واحدة لو مش موجود).
    // نفس السبب: بفرع الجهاز، وإلا الفرع الجديد يفضل بلا مخزن أصول ثابتة
    const fixedAssetsWh = hasBranchColumn(db, 'warehouses')
      ? db.prepare(`SELECT id FROM warehouses WHERE type = 'fixed_assets' AND branch_id = ?`)
          .get(currentBranchOrDefault(db))
      : db.prepare(`SELECT id FROM warehouses WHERE type = 'fixed_assets'`).get();
    if (!fixedAssetsWh) {
      console.log('[DB] ➕ Adding fixed-assets warehouse (الأصول الثابتة)');
      db.prepare(`
        INSERT INTO warehouses (name, type, icon, description, color, target_page, is_storage_only)
        VALUES ('الأصول الثابتة', 'fixed_assets', '🏛️', 'أثاث وعدة الشغل والأجهزة الثابتة — أصول رأس المال', '#0ea5e9', 'warehouse-assets.html', 1)
      `).run();
    }
  } catch (e) {
    recordMigrationFailure('[DB] Error creating default warehouses:', e);
  }
  
  // 🛡️ رجوع لنافذة الترقيات — باقي الترقيات كتابة نظام برضه
  try { db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run(); } catch (_) {}

  // ═══════════════════════════════════════════════════════════════════
  // Migration: scope UNIQUE index on accessories.short_code to active rows
  // ═══════════════════════════════════════════════════════════════════
  // المشكلة: الـ UNIQUE INDEX القديم كان بيمنع إعادة استخدام short_code حتى
  // لو الصنف اللي حاجزه محذوف (is_active=0). نتيجة: لما المستخدم يحاول يضيف
  // صنف جديد بكود قديم لصنف محذوف، الـ INSERT يفشل بـ UNIQUE constraint.
  // الحل: نخلي الـ index scoped للنشط فقط — المعطلة باركوداتها بقت متاحة لإعادة الاستخدام.
  try {
    const idxRow = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_accessories_short_code'`).get();
    const needsRecreate = !idxRow || !String(idxRow.sql || '').includes('is_active');
    if (needsRecreate) {
      console.log('[DB] Migration 78: Scoping accessories.short_code UNIQUE index to active rows...');

      // قبل إعادة الإنشاء: نمسح short_code من المعطلة عشان مفيش تضارب
      // (لو كان فيه active+inactive بنفس الكود، نسيب الـ active ونمسح المعطل)
      const cleanupResult = db.prepare(`
        UPDATE accessories
        SET short_code = NULL
        WHERE is_active = 0 AND short_code IS NOT NULL
      `).run();
      if (cleanupResult.changes > 0) {
        console.log('[DB] Migration 78: cleared short_code from', cleanupResult.changes, 'inactive accessories');
      }

      db.prepare(`DROP INDEX IF EXISTS idx_accessories_short_code`).run();
      db.prepare(`
        CREATE UNIQUE INDEX idx_accessories_short_code
        ON accessories(short_code)
        WHERE short_code IS NOT NULL AND is_active = 1
      `).run();
      console.log('[DB] ✅ Migration 78: index recreated — scoped to active accessories only');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 78 error:', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 118: نطاق تارجت المبيعات + تارجت الفني بعدد الأجهزة
  //   - target_scope: التارجت الشهري للبائع يتحسب على نطاق يختاره صاحب المحل
  //     (الكل / أجهزة / إكسسوارات / قطع غيار) بدل إجمالي المبيعات دايماً.
  //   - نظام حافز الفني: repair_incentive_mode = 'commission' (النسبة الدائمة
  //     الحالية من أول جهاز) أو 'target' (تارجت شهري بعدد الأجهزة المتسلمة:
  //     مكافأة عند التحقيق + حافز نسبة/مبلغ لكل جهاز فوق التارجت).
  // ═══════════════════════════════════════════════════════════════════
  try {
    const empCols118 = db.prepare("PRAGMA table_info(employees)").all().map(c => c.name);
    if (!empCols118.includes('target_scope')) {
      db.exec(`ALTER TABLE employees ADD COLUMN target_scope TEXT NOT NULL DEFAULT 'all'`);
    }
    if (!empCols118.includes('repair_incentive_mode')) {
      db.exec(`ALTER TABLE employees ADD COLUMN repair_incentive_mode TEXT NOT NULL DEFAULT 'commission'`);
    }
    if (!empCols118.includes('repair_target_count')) {
      db.exec(`ALTER TABLE employees ADD COLUMN repair_target_count INTEGER NOT NULL DEFAULT 0`);
    }
    if (!empCols118.includes('repair_target_reward')) {
      db.exec(`ALTER TABLE employees ADD COLUMN repair_target_reward REAL NOT NULL DEFAULT 0`);
    }
    if (!empCols118.includes('repair_over_incentive_type')) {
      db.exec(`ALTER TABLE employees ADD COLUMN repair_over_incentive_type TEXT NOT NULL DEFAULT 'amount'`);
    }
    if (!empCols118.includes('repair_over_incentive_value')) {
      db.exec(`ALTER TABLE employees ADD COLUMN repair_over_incentive_value REAL NOT NULL DEFAULT 0`);
    }
    const tgCols118 = db.prepare("PRAGMA table_info(employee_targets)").all().map(c => c.name);
    if (!tgCols118.includes('scope')) {
      db.exec(`ALTER TABLE employee_targets ADD COLUMN scope TEXT NOT NULL DEFAULT 'all'`);
    }
    console.log('[DB] ✅ Migration 118: target scope + technician count-target columns ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 118 error (target scope / repair target):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 119: حملات واتساب التسويقية (قاعدة العملاء + الحملات)
  //   - whatsapp_campaigns: الحملة (رسالة بـ {الاسم} + حد يومي + حالة)
  //   - whatsapp_campaign_recipients: snapshot المستلمين وقت الإنشاء —
  //     القاعدة ممكن تتغير، لكن قائمة الإرسال ثابتة.
  //   - أعمدة campaign_id/campaign_recipient_id على طابور الإرسال عشان
  //     الإيقاف/الإلغاء يلغي رسائل الحملة المعلقة بضربة واحدة.
  //   الإرسال نفسه بيمر بالمسار العادي (origin='campaign' — مفيش CHECK
  //   على origin) فكل حواجز الأمان بتطبق تلقائياً.
  // ═══════════════════════════════════════════════════════════════════
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_campaigns(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      message_template TEXT NOT NULL,
      daily_limit INTEGER NOT NULL DEFAULT 20,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active','paused','completed','cancelled')),
      total_recipients INTEGER NOT NULL DEFAULT 0,
      last_enqueued_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      completed_at TEXT
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_campaigns_status ON whatsapp_campaigns(status)`);

    db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_campaign_recipients(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL,
      phone_e164 TEXT NOT NULL,
      display_name TEXT,
      sources TEXT,
      last_sale_at TEXT,
      last_repair_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','queued','sent','failed','no_whatsapp','cancelled')),
      queue_id INTEGER,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      sent_at TEXT,
      FOREIGN KEY(campaign_id) REFERENCES whatsapp_campaigns(id) ON DELETE CASCADE,
      UNIQUE(campaign_id, phone_e164)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_camp_recip_campaign ON whatsapp_campaign_recipients(campaign_id, status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_camp_recip_queue ON whatsapp_campaign_recipients(queue_id)`);

    const waqCols119 = db.prepare("PRAGMA table_info(whatsapp_send_queue)").all().map(c => c.name);
    if (!waqCols119.includes('campaign_id')) {
      db.exec(`ALTER TABLE whatsapp_send_queue ADD COLUMN campaign_id INTEGER`);
    }
    if (!waqCols119.includes('campaign_recipient_id')) {
      db.exec(`ALTER TABLE whatsapp_send_queue ADD COLUMN campaign_recipient_id INTEGER`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_queue_campaign ON whatsapp_send_queue(campaign_id) WHERE campaign_id IS NOT NULL`);

    console.log('[DB] ✅ Migration 119: whatsapp marketing campaigns ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 119 error (whatsapp campaigns):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 120: لون قطعة الغيار (طلب عملاء — تمييز القطع بنفس الاسم)
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rpCols120 = db.prepare("PRAGMA table_info(repair_parts)").all().map(c => c.name);
    if (!rpCols120.includes('color')) {
      db.exec(`ALTER TABLE repair_parts ADD COLUMN color TEXT`);
    }
    console.log('[DB] ✅ Migration 120: repair_parts.color ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 120 error (repair_parts color):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 121: وقت احتساب عمولة الفني — عند الجاهزية أو عند التسليم
  //   • repair_tickets.ready_at: أول مرة التذكرة توصل "جاهز للتسليم"
  //     (بيستخدم في عدّ التارجت لما العمولة بتتحسب عند الجاهزية)
  //   • settings.repairCommissionTiming: 'delivered' (الافتراضي = السلوك القديم) | 'ready'
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols121 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    if (!rtCols121.includes('ready_at')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN ready_at TEXT`);
      // تعبئة رجعية: أول انتقال لحالة ready من سجل الحالات (لو موجود)
      db.exec(`
        UPDATE repair_tickets SET ready_at = (
          SELECT MIN(h.created_at) FROM repair_status_history h
          WHERE h.ticket_id = repair_tickets.id AND h.to_status = 'ready'
        ) WHERE ready_at IS NULL
      `);
    }
    // `INSERT OR IGNORE` مش `ON CONFLICT(key)`: القيد الفريد على `settings`
    // بيتغيّر في Migration 139 لـ`UNIQUE(branch_id, key)`، و SQLite بيرمي
    // استثناء على أي `ON CONFLICT` بيسمّي عمود مالوش فهرس فريد مطابق —
    // فالصيغة القديمة كانت هتفشل كل إقلاع بعد 139. `OR IGNORE` مابيسمّيش
    // هدف فبيشتغل مع الشكلين.
    db.prepare(`
      INSERT OR IGNORE INTO settings (key, value, updated_at)
      VALUES ('repairCommissionTiming', 'delivered', datetime('now','localtime'))
    `).run();
    console.log('[DB] ✅ Migration 121: repair_tickets.ready_at + repairCommissionTiming ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 121 error (commission timing):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 122: نوع 'receipt' في كشف حساب المورد (قبض من مورد)
  //   SQLite مش بيدعم تعديل CHECK مباشرة → إعادة بناء الجدول (نفس نمط Migration 22)
  // ═══════════════════════════════════════════════════════════════════
  try {
    const stSql = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='supplier_transactions'`).get();
    if (stSql && stSql.sql && !stSql.sql.includes("'receipt'")) {
      console.log('[DB] Migration 122: adding receipt type to supplier_transactions...');
      db.exec(`
        CREATE TABLE IF NOT EXISTS supplier_transactions_m122(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('purchase','payment','opening_balance','adjustment','return','receipt')),
          amount REAL NOT NULL DEFAULT 0,
          balance_before REAL DEFAULT 0,
          balance_after REAL DEFAULT 0,
          reference_type TEXT,
          reference_id INTEGER,
          payment_method TEXT DEFAULT 'cash',
          notes TEXT,
          created_by TEXT DEFAULT 'system',
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          FOREIGN KEY(supplier_id) REFERENCES suppliers(id)
        )
      `);
      db.exec(`
        INSERT INTO supplier_transactions_m122
          (id, supplier_id, type, amount, balance_before, balance_after, reference_type,
           reference_id, payment_method, notes, created_by, created_at)
        SELECT id, supplier_id, type, amount, balance_before, balance_after, reference_type,
               reference_id, payment_method, notes, created_by, created_at
        FROM supplier_transactions
      `);
      db.exec(`DROP TABLE supplier_transactions`);
      db.exec(`ALTER TABLE supplier_transactions_m122 RENAME TO supplier_transactions`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_supplier_transactions_supplier ON supplier_transactions(supplier_id)`);
      console.log('[DB] ✅ Migration 122: supplier_transactions supports receipt type');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 122 error (supplier receipt type):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 123: ملاحظات الاستلام على تذكرة الصيانة
  //   خانة «ملاحظات إضافية» في مودال الاستلام كانت بتتبعت وتتجاهل — مفيش عمود
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols123 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    if (!rtCols123.includes('notes')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN notes TEXT`);
    }
    console.log('[DB] ✅ Migration 123: repair_tickets.notes ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 123 error (repair notes):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 124: إلغاء التذكرة بمرحلتين — الإلغاء يحوّلها «جاهز للتسليم»
  //   (cancel_pending=1) عشان الجهاز يطلع في قسم التسليم ويتسلّم من هناك،
  //   والتسليم هو اللي يقفلها نهائياً على «ملغي»
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols124 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    if (!rtCols124.includes('cancel_pending')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN cancel_pending INTEGER NOT NULL DEFAULT 0`);
    }
    console.log('[DB] ✅ Migration 124: repair_tickets.cancel_pending ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 124 error (cancel pending):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 125: تنضيف تلقائي لـ audit_log
  //   المشكلة: الجدول كان بيكبر بلا حد. عند أحد العملاء وصل 407 ألف صف /
  //   177 ميجا في 5 شهور لدرجة إن الجدول نفسه اتلف (integrity_check:
  //   "database disk image is malformed") — 98% منه كان حدث عرض واحد
  //   (ACCESSORY_MOVEMENTS_VIEWED) اتشال من db.js.
  //   الحل هنا: (أ) مسح لمرة واحدة لأحداث العرض القديمة
  //             (ب) تنضيف دوري مرة كل يوم حسب settings.auditLogRetentionDays
  // ═══════════════════════════════════════════════════════════════════
  try {
    db.prepare(`
      INSERT OR IGNORE INTO settings (key, value, category, description, updated_at)
      VALUES ('auditLogRetentionDays', '90', 'system',
              'عدد أيام الاحتفاظ بسجل الأحداث قبل الحذف التلقائي', datetime('now','localtime'))
    `).run();

    const today = db.prepare(`SELECT date('now','localtime') d`).get().d;
    const lastPrune = db.prepare(`SELECT value FROM settings WHERE key='auditLogLastPrune'`).get()?.value;

    if (lastPrune !== today) {
      let deleted = 0;

      // الحذف على دفعات — يمنع قفل الكتابة لفترة طويلة على الجداول الضخمة
      const purge = (sql, ...args) => {
        for (;;) {
          const n = db.prepare(sql).run(...args).changes;
          deleted += n;
          if (n < 5000) break;
        }
      };

      // (أ) أحداث العرض البحتة — مالهاش قيمة تدقيقية، تتمسح بالكامل
      purge(`DELETE FROM audit_log WHERE id IN (
               SELECT id FROM audit_log WHERE action = 'ACCESSORY_MOVEMENTS_VIEWED' LIMIT 5000)`);

      // (ب) أي حدث أقدم من مدة الاحتفاظ
      const days = Math.max(7, parseInt(
        db.prepare(`SELECT value FROM settings WHERE key='auditLogRetentionDays'`).get()?.value, 10) || 90);
      purge(`DELETE FROM audit_log WHERE id IN (
               SELECT id FROM audit_log
               WHERE created_at < datetime('now','localtime', ?) LIMIT 5000)`, `-${days} days`);

      // upsert مستقل عن شكل القيد الفريد (راجع تعليق Migration 121)
      db.prepare(`
        UPDATE settings SET value = ?, updated_at = datetime('now','localtime')
        WHERE key = 'auditLogLastPrune'
      `).run(today);
      db.prepare(`
        INSERT OR IGNORE INTO settings (key, value, category, updated_at)
        VALUES ('auditLogLastPrune', ?, 'system', datetime('now','localtime'))
      `).run(today);

      if (deleted > 0) console.log(`[DB] 🧹 audit_log: حذف ${deleted} صف (الاحتفاظ ${days} يوم)`);

      // تقليص الملف فعلياً — بس لما يكون الحذف كبير (أول تشغيل بعد التحديث
      // على داتا بيز متضخمة). VACUUM كل مرة هيبطّئ البدء بلا داعي.
      if (deleted >= 20000) {
        try {
          console.time('[DB] audit_log VACUUM');
          db.exec('VACUUM');
          console.timeEnd('[DB] audit_log VACUUM');
        } catch (vErr) {
          console.error('[DB] VACUUM بعد تنضيف audit_log فشل:', vErr.message);
        }
      }
    }
    console.log('[DB] ✅ Migration 125: audit_log auto-prune ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 125 error (audit_log prune):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 126: نظام نقاط الولاء للعملاء
  //   مصدر الحقيقة = دفتر قيود append-only (loyalty_transactions)، و
  //   clients.loyalty_points رصيد مخزّن بيتعاد حسابه من مجموع الدفتر مع
  //   كل كتابة (جوه نفس المعاملة) — عشان القوايم تبقى سريعة من غير drift.
  //   النظام متعطّل افتراضياً (loyaltyEnabled=false) — صاحب المحل يفعّله
  //   من الإعدادات بعد ما يظبط المعدلات.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const clientCols126 = db.prepare("PRAGMA table_info(clients)").all().map(c => c.name);
    if (!clientCols126.includes('loyalty_points')) {
      db.exec(`ALTER TABLE clients ADD COLUMN loyalty_points INTEGER NOT NULL DEFAULT 0`);
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS loyalty_transactions(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('earn','redeem','adjust','reverse')),
        points INTEGER NOT NULL,
        ref_type TEXT,
        ref_id TEXT,
        amount_egp REAL,
        rate_used REAL,
        note TEXT,
        user_id INTEGER,
        username TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        FOREIGN KEY(client_id) REFERENCES clients(id)
      )
    `);

    db.exec(`CREATE INDEX IF NOT EXISTS idx_loyalty_tx_client ON loyalty_transactions(client_id, created_at)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_loyalty_tx_ref ON loyalty_transactions(ref_type, ref_id)`);

    // استبدال واحد بس لكل فاتورة — حماية من التكرار لو الطلب اتبعت تاني.
    // الكسب مستثنى عن قصد (الدفعات المقسّمة بتضيف على نفس الفاتورة)، والعكس
    // كمان (المرتجع الجزئي بيتكرر) — الحماية بتاعته clamp على المتبقي غير
    // المعكوس + حراس "اتمرجع قبل كده" الموجودين أصلاً في راوتات المرتجع،
    // نفس أسلوب عكس عمولة البيع.
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_loyalty_redeem_once
      ON loyalty_transactions(ref_type, ref_id)
      WHERE kind = 'redeem' AND ref_id IS NOT NULL
    `);

    const seedLoyaltySetting = db.prepare(`
      INSERT OR IGNORE INTO settings (key, value, category, description, updated_at)
      VALUES (?, ?, 'loyalty', ?, datetime('now','localtime'))
    `);
    [
      ['loyaltyEnabled', 'false', 'تفعيل نظام نقاط الولاء'],
      ['loyaltyEgpPerPointDevices', '100', 'كام جنيه من الأجهزة تساوي نقطة'],
      ['loyaltyEgpPerPointAccessories', '20', 'كام جنيه من الإكسسوارات تساوي نقطة'],
      ['loyaltyEgpPerPointRepairs', '50', 'كام جنيه من قطع الغيار/الصيانة تساوي نقطة'],
      ['loyaltyPointValueEgp', '0.5', 'قيمة النقطة الواحدة بالجنيه عند الاستبدال'],
      ['loyaltyMaxRedeemPercent', '50', 'أقصى نسبة من الفاتورة ممكن تتدفع بالنقاط'],
      ['loyaltyMinRedeemPoints', '1', 'أقل رصيد نقاط يسمح بالاستبدال']
    ].forEach(([key, value, desc]) => seedLoyaltySetting.run(key, value, desc));

    console.log('[DB] ✅ Migration 126: loyalty points system ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 126 error (loyalty):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 127: ربط قطعة التذكرة بحركة شرائها من المورد
  //   المشكلة: شراء قطعة من مورد لتذكرة كان بيسجل الربط في نص الـ note بس —
  //   فلما الحجز يتلغى مفيش طريقة موثوقة نعرف إنها اتشترت مخصوص من مورد
  //   عشان نعرض «ترجع للمورد؟». العمود ده بيمسك مرجع حركة الشراء.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtpCols127 = db.prepare("PRAGMA table_info(repair_ticket_parts)").all().map(c => c.name);
    if (!rtpCols127.includes('source_movement_id')) {
      db.exec(`ALTER TABLE repair_ticket_parts ADD COLUMN source_movement_id INTEGER`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rtp_source_movement ON repair_ticket_parts(source_movement_id)`);
    console.log('[DB] ✅ Migration 127: repair_ticket_parts.source_movement_id ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 127 error (part source movement):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 128: مجموعات تذاكر الصيانة — استلام أكتر من جهاز مرة واحدة
  //   كل جهاز بياخد تذكرته المستقلة (حالة/فني/تسليم/تحصيل لوحده) لكن
  //   تذاكر الدفعة الواحدة بتتربط بـgroup_no مشترك = رقم أول تذكرة فيها.
  //   نفس نمط original_repair_id بتاع تذاكر التسوية بالظبط.
  //   تذكرة الجهاز الواحد بتفضل NULL — مفيش أي تغيير في سلوكها.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols128 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    if (!rtCols128.includes('group_no')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN group_no TEXT`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_group_no ON repair_tickets(group_no) WHERE group_no IS NOT NULL`);
    console.log('[DB] ✅ Migration 128: repair_tickets.group_no ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 128 error (ticket groups):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 129: كود مسح موحّد لتذاكر الصيانة (scan_code)
  // ═══════════════════════════════════════════════════════════════════
  // المشكلة: نفس التذكرة كانت بتتطبع بأكتر من رقم — إيصال الاستلام بأرقام
  // رقم التذكرة (202608000012)، وملصق الباركود بأرقام عمود barcode بعد ما
  // مولّد الباركود بيشيل الحروف (RP000123 → 000123)، والبحث بيقارن بقيم
  // تالتة. النتيجة: مسح مابيلاقيش، أو بيلاقي تذكرة تانية بالمصادفة.
  // الحل: عمود واحد فيه الكود اللي بيتطبع فعلاً = أرقام رقم التذكرة،
  // مفهرس، وبيتحسب عند الإنشاء (عادي/دفعة/تعديل).
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols129 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    if (!rtCols129.includes('scan_code')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN scan_code TEXT`);
    }

    // Backfill: أرقام ticket_no (SQLite مافيهاش regex، فبنعملها في JS مرة واحدة)
    // 🔒 **تذاكر الجهاز ده بس.** حارس الملكية (M141) بيرمي استثناء على أي
    //    `UPDATE` لصف فرع تاني، وجهاز الإدارة بيشيل نسخ من تذاكر كل الفروع
    //    → الترقية كانت هتفشل كل إقلاع بـ«الترقية ما اكتملتش». كل جهاز
    //    بيملّي تذاكره والتصحيح بيوصل للباقي بالمزامنة.
    const _curBranch129 = (() => {
      try { return Number(db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get().branch_id) || 1; }
      catch (_) { return 1; }
    })();
    const _hasBranch129 = db.prepare('PRAGMA table_info(repair_tickets)').all().some(c => c.name === 'branch_id');
    const needFill = db.prepare(`
      SELECT id, ticket_no FROM repair_tickets
      WHERE (scan_code IS NULL OR scan_code = '') AND ticket_no IS NOT NULL
        ${_hasBranch129 ? 'AND branch_id = ' + _curBranch129 : ''}
    `).all();
    if (needFill.length) {
      const upd = db.prepare(`UPDATE repair_tickets SET scan_code = ? WHERE id = ?`);
      db.transaction(() => {
        for (const row of needFill) {
          const digits = String(row.ticket_no).replace(/[^0-9]/g, '');
          if (digits) upd.run(digits, row.id);
        }
      })();
      console.log(`[DB] Migration 129: backfilled scan_code for ${needFill.length} tickets`);
    }

    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_scan_code ON repair_tickets(scan_code) WHERE scan_code IS NOT NULL`);
    console.log('[DB] ✅ Migration 129: repair_tickets.scan_code ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 129 error (scan_code):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 130: فصل «نوع مصدر الجهاز» عن «اسم المصدر»
  // ═══════════════════════════════════════════════════════════════════
  // devices.source كان حقل مختلط: أحياناً كود من النظام (purchase /
  // customer_purchase / trade_in) وأحياناً نص حر بيكتبه المستخدم في
  // «إضافة جهاز» (اسم المورد أو الزبون). النتيجة إنك مش قادر تفرّق بين
  // جهاز جه بفاتورة مشتريات وجهاز اتضاف يدوي، ولا تفلتر بالمصدر.
  // دلوقتي: source = كود ثابت، و source_name = اسم المورد/الزبون.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const devCols130 = db.prepare("PRAGMA table_info(devices)").all().map(c => c.name);
    if (!devCols130.includes('source_name')) {
      db.exec(`ALTER TABLE devices ADD COLUMN source_name TEXT`);
    }

    // الأكواد اللي النظام بيكتبها — أي حاجة غيرها بتبقى نص حر (اسم)
    const KNOWN = ['purchase', 'bulk_fast', 'customer_purchase', 'customer',
                   'trade_in', 'supplier', 'vendor', 'transfer', 'manual', 'import'];
    const rows = db.prepare(`
      SELECT id, source FROM devices
      WHERE source IS NOT NULL AND TRIM(source) != '' AND source_name IS NULL
    `).all();
    const toMove = rows.filter(r => !KNOWN.includes(String(r.source).trim().toLowerCase()));
    if (toMove.length) {
      const upd = db.prepare(`UPDATE devices SET source = 'manual', source_name = ? WHERE id = ?`);
      db.transaction(() => {
        for (const r of toMove) upd.run(String(r.source).trim(), r.id);
      })();
      console.log(`[DB] Migration 130: moved ${toMove.length} free-text sources into source_name`);
    }
    console.log('[DB] ✅ Migration 130: devices.source_name ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 130 error (source_name):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 131: ربط الجهاز بالمورد نفسه (devices.supplier_id)
  // ═══════════════════════════════════════════════════════════════════
  // ربط الجهاز بالمورد كان موجود في جدول purchases بس — والمشكلة إن
  // مسارات كتير بتضيف أجهزة من غير ما تعمل صف purchases (الشراء السريع
  // والإضافة اليدوية)، وفاتورة المشتريات كانت بتبعت اسم المورد من غير
  // الـID. النتيجة: «تاريخ الجهاز» مايعرفش الجهاز جه من مين.
  // العمود ده بيجاوب سؤال «الوحدة دي من أنهي مورد» مستقلاً عن وجود
  // معاملة مالية، وبيخلي الفلترة بالمورد ممكنة.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const devCols131 = db.prepare("PRAGMA table_info(devices)").all().map(c => c.name);
    if (!devCols131.includes('supplier_id')) {
      db.exec(`ALTER TABLE devices ADD COLUMN supplier_id INTEGER REFERENCES suppliers(id)`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_supplier_id ON devices(supplier_id) WHERE supplier_id IS NOT NULL`);

    // backfill من سجلات الشراء الموجودة
    const filled = db.prepare(`
      UPDATE devices SET supplier_id = (
        SELECT p.supplier_id FROM purchases p
        WHERE p.device_id = devices.id AND p.supplier_id IS NOT NULL
        ORDER BY p.id DESC LIMIT 1
      )
      WHERE supplier_id IS NULL AND EXISTS (
        SELECT 1 FROM purchases p WHERE p.device_id = devices.id AND p.supplier_id IS NOT NULL
      )
    `).run();
    if (filled.changes) console.log(`[DB] Migration 131: linked ${filled.changes} devices to suppliers from purchases`);

    // ولو المصدر اسم مورد مسجّل بالحرف، نربطه كمان
    const byName = db.prepare(`
      UPDATE devices SET supplier_id = (
        SELECT s.id FROM suppliers s WHERE TRIM(s.name) = TRIM(devices.source_name) LIMIT 1
      )
      WHERE supplier_id IS NULL AND source_name IS NOT NULL AND TRIM(source_name) != ''
        AND EXISTS (SELECT 1 FROM suppliers s WHERE TRIM(s.name) = TRIM(devices.source_name))
    `).run();
    if (byName.changes) console.log(`[DB] Migration 131: linked ${byName.changes} devices to suppliers by name`);

    console.log('[DB] ✅ Migration 131: devices.supplier_id ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 131 error (supplier_id):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 132: السداد الجزئي للقسط — جدول حركات التحصيل
  //   installment_payments بيمثّل **القسط المستحق**، ولحد دلوقتي كان كل
  //   تحصيل بيدهس على paid_amount ويقفل القسط. ده منع السداد الجزئي، ومنع
  //   كمان معرفة «اتحصّل كام وإمتى» — لأن الصف الواحد مافيهوش غير آخر حالة.
  //   الحل: كل عملية تحصيل بقت **سطر مستقل** هنا، وinstallment_payments
  //   فضلت هي الملخّص (paid_amount = مجموع الحركات).
  // ═══════════════════════════════════════════════════════════════════
  try {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='installment_collections'").get();
    if (!exists) {
      db.exec(`
        CREATE TABLE installment_collections (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          plan_id INTEGER NOT NULL,
          payment_id INTEGER NOT NULL,
          amount REAL NOT NULL DEFAULT 0,        -- الجزء المحصّل من أصل القسط
          late_fee REAL NOT NULL DEFAULT 0,      -- غرامة تأخير محصّلة مع الحركة دي
          collected_at TEXT DEFAULT (datetime('now','localtime')),
          payment_method TEXT,
          wallet_type TEXT,
          wallet_id INTEGER,
          user_id INTEGER,
          username TEXT,
          notes TEXT,
          FOREIGN KEY(plan_id) REFERENCES installment_plans(id),
          FOREIGN KEY(payment_id) REFERENCES installment_payments(id)
        );
        CREATE INDEX IF NOT EXISTS idx_inst_coll_payment ON installment_collections(payment_id);
        CREATE INDEX IF NOT EXISTS idx_inst_coll_plan ON installment_collections(plan_id);
        CREATE INDEX IF NOT EXISTS idx_inst_coll_date ON installment_collections(collected_at);
      `);

      // ⚠️ ترحيل التاريخ: من غيره «محصّل الشهر» هيقع لصفر بعد ما الإحصائيات
      //    تبقى بتقرا من الجدول ده. كل قسط مدفوع بقى ليه حركة واحدة بقيمته.
      const done = db.prepare(`
        SELECT id, plan_id, paid_amount, amount, COALESCE(late_fee,0) late_fee,
               paid_date, payment_method, wallet_type, wallet_id
        FROM installment_payments WHERE status = 'paid'
      `).all();
      const ins = db.prepare(`
        INSERT INTO installment_collections
          (plan_id, payment_id, amount, late_fee, collected_at, payment_method, wallet_type, wallet_id, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ترحيل تلقائي — قسط اتسدّد قبل نظام السداد الجزئي')
      `);
      const tx = db.transaction(() => {
        for (const p of done) {
          ins.run(p.plan_id, p.id,
            p.paid_amount != null && p.paid_amount > 0 ? p.paid_amount : p.amount,
            p.late_fee, p.paid_date || null, p.payment_method, p.wallet_type, p.wallet_id);
        }
      });
      tx();
      if (done.length) console.log(`[DB] Migration 132: backfilled ${done.length} collections from paid installments`);
    }
    console.log('[DB] ✅ Migration 132: installment_collections ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 132 error (installment_collections):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // 🧹 Migration 164: صفوف المشتريات المكررة من «التوريد المتعدد» (4.0.5)
  //    placeholder من bulk-add جنب صف bulk لنفس الجهاز — بلا فلوس وبلا مراجع.
  //    ⚠️ لازم تسبق Migration 133 (ترحيل دفتر المورد): الترحيل بيكتب قيد مورد
  //    لكل placeholder فمستحق المورد المشتق بيتضاعف — والقيود دي بتتشال هنا كمان.
  //    التفاصيل والشروط في db/purchase-dedupe.js. بتتشغّل كل مرة (idempotent).
  // ═══════════════════════════════════════════════════════════════
  try {
    const removed = require('./purchase-dedupe').removeDuplicatePlaceholders(db);
    if (removed.purchases) console.log(`[DB] ✅ Migration 164: removed ${removed.purchases} duplicate purchase rows + ${removed.ledger} backfilled supplier ledger rows`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 164 error (purchase dedupe):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 133: ترحيل قيود توريد الأجهزة الناقصة في دفتر المورد
  // ═══════════════════════════════════════════════════════════════════
  // `purchase-add` كان بيزوّد `suppliers.balance` من غير ما يكتب قيد
  // `purchase` في `supplier_transactions` (الدفعة بس هي اللي بتتسجل،
  // ولو المورد اتعمل تلقائيًا من اسم الطرف ماكانش بياخد ولا قيد).
  // النتيجة: `supplierBalanceSQL` المشتق بيطلع أقل من المخزّن بمقدار
  // كل التكاليف، وتقرير المطابقة بيرفع بلاغ على كل مورد اتشرى منه.
  // **مقيس** قبل الإصلاح: توريد 10,000 مدفوع منه 3,000 → مخزّن 7,000
  // ومشتق -3,000.
  // الترحيل بيمشي على التوريدات **الموجودة** بس (المحذوفة بتتشال
  // قيودها ورصيدها بيترجع أصلاً)، وبيضيف الناقص فقط — فتشغيله أكتر
  // من مرة مايكررش.
  try {
    const stxCols = db.prepare(`PRAGMA table_info(supplier_transactions)`).all().map(c => c.name);
    const purCols = db.prepare(`PRAGMA table_info(purchases)`).all().map(c => c.name);
    if (stxCols.length && purCols.includes('supplier_id')) {
      const missing = db.prepare(`
        SELECT p.id, p.supplier_id, p.total_cost, p.paid_now, p.payment_method,
               p.device_type, p.device_model, p.created_at,
               EXISTS(SELECT 1 FROM supplier_transactions t
                      WHERE t.reference_type='purchase' AND t.reference_id=p.id AND t.type='purchase') AS has_purchase,
               EXISTS(SELECT 1 FROM supplier_transactions t
                      WHERE t.reference_type='purchase' AND t.reference_id=p.id AND t.type='payment')  AS has_payment
        FROM purchases p
        WHERE p.supplier_id IS NOT NULL
      `).all().filter(r => !r.has_purchase || (Number(r.paid_now) > 0 && !r.has_payment));

      if (missing.length) {
        const insPurchase = db.prepare(`
          INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by, created_at)
          VALUES (?, 'purchase', ?, 0, 0, 'purchase', ?, ?, 'migration', ?)
        `);
        const insPayment = db.prepare(`
          INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, payment_method, reference_type, reference_id, notes, created_by, created_at)
          VALUES (?, 'payment', ?, 0, 0, ?, 'purchase', ?, ?, 'migration', ?)
        `);
        let addedP = 0, addedPay = 0;
        const tx = db.transaction(() => {
          for (const r of missing) {
            const label = `${r.device_type || ''} ${r.device_model || ''}`.trim();
            if (!r.has_purchase && Number(r.total_cost) > 0) {
              insPurchase.run(r.supplier_id, Number(r.total_cost), r.id,
                `توريد جهاز - ${label} (ترحيل تلقائي)`.trim(), r.created_at || null);
              addedP++;
            }
            if (Number(r.paid_now) > 0 && !r.has_payment) {
              insPayment.run(r.supplier_id, Number(r.paid_now), r.payment_method || 'cash', r.id,
                `دفعة عند التوريد - ${label} (ترحيل تلقائي)`.trim(), r.created_at || null);
              addedPay++;
            }
          }
        });
        tx();
        console.log(`[DB] Migration 133: backfilled ${addedP} purchase + ${addedPay} payment ledger rows for suppliers`);
      }
    }
    console.log('[DB] ✅ Migration 133: supplier purchase ledger backfill ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 133 error (supplier ledger backfill):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 134: ترحيل توزيعات أرباح الشركاء المدفوعة للخزينة
  // ═══════════════════════════════════════════════════════════════════
  // `partner-distribution-pay` كان بيعلّم التوزيع «مدفوع» ويزوّد
  // `partners.total_withdrawals` — و**صفر قيد في `safe_transactions`**.
  // يعني فلوس طلعت للشريك والخزنة ماتعرفش، فالرصيد المسجّل بيفضل
  // **أعلى من الحقيقة** بمقدار كل توزيع اتدفع. الراوت اتصلح، والميجريشن
  // ده بيلحق التوزيعات اللي اتدفعت **قبل** الإصلاح على أجهزة العملاء.
  //
  // القرار (صاحب المشروع): تتسجل **بتاريخ `paid_at`** مش بتاريخ التحديث،
  // عشان تقارير الشهور القديمة تتصالح.
  //
  // ⚠️ خطر الازدواج: وارد يكون صاحب المحل سجّل السحب ده **يدوي** لما لاحظ
  //    إن الخزنة مش شايفاه. فبندوّر على حركة شبيهة (نفس المبلغ، نفس
  //    الشريك، جوه ٧ أيام) و**بنتخطى** اللي عليه شبهة — الأمان هنا أهم من
  //    الاكتمال، والباقي يتراجع بـ`tools/partner-payout-backfill.js`.
  //
  // الحارس: `reference_type='partner_distribution'` + `reference_id`،
  // فالتشغيل أكتر من مرة مابيكررش.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const hasDist = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='partner_profit_distributions'"
    ).get();

    if (hasDist) {
      const missing = db.prepare(`
        SELECT d.id, d.partner_id, d.month, d.total_share, d.paid_at, d.created_at,
               p.name AS partner_name
        FROM partner_profit_distributions d
        LEFT JOIN partners p ON p.id = d.partner_id
        WHERE d.status = 'paid'
          AND COALESCE(d.total_share, 0) > 0
          AND NOT EXISTS (
            SELECT 1 FROM safe_transactions st
            WHERE st.reference_type = 'partner_distribution'
              AND st.reference_id = d.id
              AND st.deleted_at IS NULL
          )
        ORDER BY COALESCE(d.paid_at, d.created_at) ASC
      `).all();

      if (missing.length) {
        // حركة خزينة شبيهة = شبهة ازدواج → نتخطاها
        const suspectStmt = db.prepare(`
          SELECT st.id
          FROM safe_transactions st
          LEFT JOIN partner_transactions pt
                 ON pt.id = st.reference_id AND st.reference_type = 'partner_transaction'
          WHERE st.type IN ('withdrawal', 'expense')
            AND st.deleted_at IS NULL
            AND ABS(st.amount - @amount) < 0.01
            AND ABS(julianday(st.created_at) - julianday(@paidAt)) <= 7
            AND (
              pt.partner_id = @partnerId
              OR st.sub_type IN ('partner_profit_payout', 'partner_withdrawal')
              OR st.description LIKE @nameLike
            )
          LIMIT 1
        `);

        const walletId = db.prepare(
          `SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1`
        ).get()?.id || null;

        const ins = db.prepare(`
          INSERT INTO safe_transactions(
            type, sub_type, amount, category, description, payment_method,
            wallet_type, wallet_id, reference_type, reference_id,
            affects_capital, affects_profit, created_by, created_at)
          VALUES ('withdrawal', 'partner_profit_payout', @amount, 'توزيع أرباح شريك', @desc, 'cash',
                  'cash', @walletId, 'partner_distribution', @distId,
                  1, 0, 'migration', @createdAt)
        `);

        let written = 0, skipped = 0, sum = 0;
        const tx = db.transaction(() => {
          for (const d of missing) {
            const paidAt = d.paid_at || d.created_at;
            const amount = Number(d.total_share) || 0;
            const hit = suspectStmt.get({
              amount, paidAt, partnerId: d.partner_id,
              nameLike: `%${d.partner_name || '\u0000'}%`
            });
            if (hit) { skipped++; continue; }
            ins.run({
              amount, walletId, distId: d.id, createdAt: paidAt,
              desc: `توزيع أرباح ${d.month || ''} - ${d.partner_name || '#' + d.partner_id} (ترحيل تلقائي)`.trim()
            });
            written++; sum += amount;
          }
        });
        tx();
        console.log(`[DB] Migration 134: backfilled ${written} partner payouts (${sum.toFixed(2)}) · skipped ${skipped} as possible duplicates`);
        if (skipped) {
          console.log('[DB] Migration 134: راجع المتخطى بـ tools/partner-payout-backfill.js');
        }
      }
    }
    console.log('[DB] ✅ Migration 134: partner payout safe backfill ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 134 error (partner payout backfill):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 135: أساس الفروع — `branches` + هوية الجهاز المحلية
  // ═══════════════════════════════════════════════════════════════════
  // أول خطوة في خطة الفروع (docs/multi-branch-online-plan.md). بتعمل حاجتين
  // بس، ومقصود إنها تفضل صغيرة: الجداول اللي بعدها (الأعمدة والعدّادات)
  // بتعتمد عليها فلازم تنزل الأول ولوحدها.
  //
  // 1) `branches` — تعريف الفروع. الفرع 1 = المحل الحالي، بيتعمل تلقائي
  //    باسم الشركة من الإعدادات. **كل الداتا الموجودة بتبقى تبعه** (الترحيل
  //    غير مدمّر — العميل مش هيحس بأي فرق لحد ما يضيف فرع تاني).
  //
  // 2) `sync_control` — سطر واحد بيقول **الجهاز ده تبع أنهي فرع**، وفلاج
  //    `applying` اللي بيمنع الحلقة اللانهائية وقت تطبيق تغييرات جاية من فرع
  //    تاني (الـtriggers بتتجاهل الكتابة لما يكون = 1).
  //    ⚠️ الجدول ده **محلي بحت — ممنوع يتزامن**. لو اتنسخ لفرع تاني، الفرع
  //    ده هيفتكر نفسه فرع تاني ويختم كل حركاته بالغلط.
  //
  // `code` بيدخل جوه أرقام الفواتير والتذاكر (`R-B2-202608-000042`) عشان
  // فرعين أوفلاين مايولّدوش نفس الرقم — فمتقيّد بحروف وأرقام إنجليزي بس،
  // من غير شرطات، عشان مايكسرش تفكيك الرقم عند القراءة.
  // ═══════════════════════════════════════════════════════════════════
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS branches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        phone TEXT,
        address TEXT,
        is_hq INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
      CREATE TABLE IF NOT EXISTS sync_control (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        branch_id INTEGER NOT NULL DEFAULT 1,
        applying INTEGER NOT NULL DEFAULT 0,
        last_pulled_seq INTEGER NOT NULL DEFAULT 0,
        sync_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
    `);

    // الفرع الأول = المحل الحالي. الاسم من الإعدادات لو موجود.
    const haveBranch = db.prepare('SELECT COUNT(*) AS n FROM branches').get();
    if (!haveBranch || !haveBranch.n) {
      let shopName = 'الفرع الرئيسي';
      try {
        const s = db.prepare(
          "SELECT value FROM settings WHERE key IN ('companyName','company_name','shopName') AND value IS NOT NULL AND TRIM(value) <> '' LIMIT 1"
        ).get();
        if (s && s.value) shopName = String(s.value).trim();
      } catch (_) { /* الإعدادات مش موجودة في قاعدة جديدة — الاسم الافتراضي يكفي */ }

      db.prepare(
        "INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'B1', ?, 1, 1)"
      ).run(shopName);
      console.log(`[DB] Migration 135: الفرع الرئيسي اتعمل — «${shopName}» (B1)`);
    }

    // هوية الجهاز. الافتراضي = الفرع 1، وبيتغيّر من شاشة إدارة الفروع.
    // ⚠️ `applying = 1` مش 0: إحنا جوّه نافذة الترقيات (اتفتحت أول
    //    initSchema بس المحاولة اتبلعت لأن الجدول ماكانش موجود). الصف بيتولد
    //    مرة واحدة على قاعدة جديدة، والنافذة بتتقفل آخر initSchema عادي —
    //    كده باقي الترقيات بتشوف نفس الحالة على القاعدة الجديدة والقايمة.
    db.prepare(
      'INSERT OR IGNORE INTO sync_control (id, branch_id, applying) VALUES (1, 1, 1)'
    ).run();

    // اسم الفرع الرئيسي يتبع اسم الشركة من الإعدادات — الزرع فوق بيحصل مرة
    // واحدة وساعتها `companyName` غالباً لسه على الافتراضي، وأول اسم حقيقي
    // بييجي بعدها من first-setup. مسارات كتابة الإعدادات بتحدّث فوراً
    // (`refreshHqBranchName` في db.js)، وده التقاط الإقلاع للقواعد القايمة.
    // على جهاز الإدارة بس: صف الفرع 1 ملكه، والفروع بياخدوه بالمزامنة.
    try {
      const myB = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      if (myB && Number(myB.branch_id) === 1) {
        const cn = db.prepare(
          "SELECT value FROM settings WHERE branch_id = 0 AND key = 'companyName' AND TRIM(COALESCE(value,'')) <> ''"
        ).get();
        if (cn) {
          const nm = String(cn.value).trim();
          const renamed = db.prepare(
            "UPDATE branches SET name = ?, updated_at = datetime('now','localtime') WHERE id = 1 AND name <> ?"
          ).run(nm, nm).changes;
          if (renamed) console.log(`[DB] الفرع الرئيسي اتسمى باسم الشركة: «${nm}»`);
        }
      }
    } catch (_) { /* قاعدة قديمة لسه من غير settings.branch_id — المسار الحي بيغطي */ }

    // ℹ️ كشف «`applying` عالق من تشغيلة سابقة» **مش هنا**: النافذة اتفتحت
    //    أول initSchema فالفلاج = 1 دايماً في النقطة دي. الكشف بيحصل قبل فتح
    //    النافذة (أول الدالة)، والتصفير آخرها. الفلاج **ممنوع** يتصفّر هنا —
    //    كان بيقفل النافذة على 136–167 فحارس الملكية والصندوق كانوا شغالين
    //    في نص الترقيات (والتحذير كان بيطلع كل إقلاع).

    console.log('[DB] ✅ Migration 135: branches + sync_control ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 135 error (branches foundation):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🔴 كشف ضرر Migration 159 — **لازم قبل 136**
  // ───────────────────────────────────────────────────────────────────
  // M159 المكسورة أعادت بناء `supplier_transactions` بلا `branch_id`.
  // الإصلاح (M162) بيحتاج يعرف إن الضرر حصل عشان ينسب الصفوف لفرع
  // موردها — بس M136 اللي تحت بترجّع العمود بـ`DEFAULT 1` وبتشتغل كل
  // إقلاع، يعني لما 162 تيجي تبص العمود بيبقى موجود والضرر مختفي
  // والصفوف كلها على فرع 1 للأبد. فبنكشف هنا **قبلها** ونثبّت العلامة.
  //
  // العلامة بتتخزن في `settings` مش في متغيّر: لو الإقلاع وقع بين 136
  // و162، المتغيّر بيضيع والضرر مايتصلحش أبداً.
  //
  // الشرط بيفرّق بين ضرر 159 وقاعدة قديمة قبل 136 أصلاً: في الضرر
  // `supplier_transactions` لوحده اللي فاقد العمود بينما `suppliers`
  // (من نفس الـ61) عنده — في القاعدة القديمة الاتنين فاقدينه.
  try {
    const stExists = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='supplier_transactions'"
    ).get();
    if (stExists) {
      const has = (t) => db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === 'branch_id');
      if (!has('supplier_transactions') && has('suppliers')) {
        db.prepare(
          "INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_162_repair_needed', '1')"
        ).run();
        console.log('[DB] ⚠️  اتكشف ضرر Migration 159 في supplier_transactions — Migration 162 هتصلّحه');
      }
    }
  } catch (e) {
    recordMigrationFailure('[DB] كشف ضرر 159 قبل Migration 136:', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 200: يومية التحويلات — تقفيلات الشفت وسطور محافظها
  // ═══════════════════════════════════════════════════════════════════
  // db/transfer-closings.js. ⚠️ مكانها هنا **قبل** 136/141/142 مش في الآخر عن قصد:
  // الجدولين في BRANCH_OWNED_TABLES، والترقيات دي بتركّب عمود الفرع والختم والحارس
  // وtriggers صندوق الصادر على الجداول **الموجودة** بس. لو اتعملوا في الآخر، أول
  // إقلاع بعد التحديث كان هيعدّي من غير حرّاس ولا صندوق صادر لحد الإقلاع اللي بعده.
  // CREATE IF NOT EXISTS بس — 0 صف بيتغيّر.
  try {
    const made200 = require('./transfer-closings').ensureTransferClosingTables(db);
    console.log(`[DB] ✅ Migration 200: جداول تقفيلات التحويلات جاهزة (اتعمل ${made200.length} جدول${made200.length ? ': ' + made200.join(', ') : ''}، 0 صف اتغيّر)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 200 error (transfer shift closings):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 136: ربط جداول الفروع بالفرع المالك
  // ═══════════════════════════════════════════════════════════════════
  try {
    // القايمة اتنقلت لـ`BRANCH_OWNED_TABLES` (أول الملف) عشان Migration 141
    // تستخدم **نفس المصدر** — قايمتين منفصلتين معناها جدول بعمود من غير
    // حارس ملكية، أو حارس على جدول من غير عمود.
    let added = 0;
    for (const table of BRANCH_OWNED_TABLES) {
      if (addBranchColumn(db, table)) added++;
    }

    console.log(`[DB] Migration 136: اتضاف ${added} عمود branch_id`);
    console.log('[DB] ✅ Migration 136: branch columns ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 136 error (branch columns):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 137: عدّادات لكل فرع — إصلاح تصادم الأرقام المولّدة أوفلاين
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 اللغم اللي بيصلحه: نطاقات الـID بتحمي المفاتيح الأساسية، بس **مش**
  //    الـ`UNIQUE` على نصوص مولّدة محلياً. `invoice_counters.type` و
  //    `barcode_config.type` كانوا `UNIQUE` **على مستوى الشركة كلها** — يعني
  //    عدّاد واحد. فرعين أوفلاين بيقروا نفس `last_number` وبيولّدوا نفس الرقم:
  //      • فاتورة/تذكرة/جرد → `TEXT UNIQUE` → **الدمج بيفشل والسطر يترفض**.
  //      • باركود → **مابيفشلش خالص** — بيعدّي بهدوء، وبعدين السكانر في نقطة
  //        البيع يجيب الصنف الغلط. ده أخطرهم لأنه صامت.
  //
  // الحل: `UNIQUE(branch_id, type)` — **كل فرع بعدّاده وببادئته**.
  //
  // ⚠️ **الفرع 1 بيفضل ببادئته الأصلية بالظبط** (`SAL-`, `RP`, ...) — من غير أي
  //    رمز فرع. ده مقصود: الـ436 محل الشغالين دلوقتي كلهم فرع 1، فمحدش بيحس
  //    بأي تغيير، والترقيم المحاسبي القديم بيكمّل، وكل الملصقات المطبوعة تفضل
  //    صالحة. الفروع الجديدة بس هي اللي بتاخد رمزها في البادئة (`SAL-B2-`).
  //    الدالة `provisionBranchCounters` هي اللي بتعمل ده عند إنشاء فرع جديد.
  //
  // إعادة بناء الجدولين ضرورية لأن SQLite مابيعرفش يشيل قيد `UNIQUE` بـALTER.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const needsRebuild = (t) => {
      const exists = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
      ).get(t);
      if (!exists) return false;
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      return !cols.includes('branch_id');
    };

    const rebuildInvoiceCounters = needsRebuild('invoice_counters');
    const rebuildBarcodeConfig = needsRebuild('barcode_config');

    if (rebuildInvoiceCounters || rebuildBarcodeConfig) {
      // `PRAGMA foreign_keys` مابيتغيّرش جوه transaction — نفس نمط الميجريشنز
      // التانية في الملف ده.
      const fkWasOn = db.pragma('foreign_keys', { simple: true });
      db.pragma('foreign_keys = OFF');
      try {
        const tx = db.transaction(() => {
          if (rebuildInvoiceCounters) {
            db.exec(`
              CREATE TABLE invoice_counters_b137 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                branch_id INTEGER NOT NULL DEFAULT 1,
                type TEXT NOT NULL,
                prefix TEXT NOT NULL,
                last_number INTEGER NOT NULL DEFAULT 0,
                padding INTEGER NOT NULL DEFAULT 6,
                created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                UNIQUE(branch_id, type)
              );
              INSERT INTO invoice_counters_b137
                (id, branch_id, type, prefix, last_number, padding, created_at, updated_at)
                SELECT id, 1, type, prefix, last_number, padding, created_at, updated_at
                FROM invoice_counters;
              DROP TABLE invoice_counters;
              ALTER TABLE invoice_counters_b137 RENAME TO invoice_counters;
            `);
          }

          if (rebuildBarcodeConfig) {
            db.exec(`
              CREATE TABLE barcode_config_b137 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                branch_id INTEGER NOT NULL DEFAULT 1,
                type TEXT NOT NULL,
                prefix TEXT DEFAULT '',
                start_from INTEGER DEFAULT 1,
                length INTEGER DEFAULT 8,
                numeric_length INTEGER DEFAULT 6,
                encoding TEXT DEFAULT 'CODE128C',
                last_number INTEGER DEFAULT 0,
                auto_generate INTEGER DEFAULT 1,
                is_active INTEGER DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                updated_at TEXT,
                UNIQUE(branch_id, type)
              );
              INSERT INTO barcode_config_b137
                (id, branch_id, type, prefix, start_from, length, numeric_length,
                 encoding, last_number, auto_generate, is_active, created_at, updated_at)
                SELECT id, 1, type, prefix, start_from, length, numeric_length,
                       encoding, last_number, auto_generate, is_active, created_at, updated_at
                FROM barcode_config;
              DROP TABLE barcode_config;
              ALTER TABLE barcode_config_b137 RENAME TO barcode_config;
            `);
          }
        });
        tx();
      } finally {
        db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
      }

      console.log(
        `[DB] Migration 137: أعيد بناء ${[
          rebuildInvoiceCounters && 'invoice_counters',
          rebuildBarcodeConfig && 'barcode_config',
        ].filter(Boolean).join(' + ')} بقيد UNIQUE(branch_id, type)`
      );
    }

    console.log('[DB] ✅ Migration 137: per-branch counters ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 137 error (per-branch counters):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 138: `user_shifts` — قيد «شفت مفتوح واحد» يتصلّح ويتقيّد بالفرع
  // ═══════════════════════════════════════════════════════════════════
  // القيد كان `UNIQUE(user_id, status)` والتعليق جنبه بيقول «مستخدم واحد =
  // شفت مفتوح واحد فقط». القيد **مابيقولش كده**: هو بيمنع تكرار الزوج
  // (user, status)، يعني المستخدم يقدر يكون عنده **شفت مقفول واحد بس في
  // التاريخ كله**. مُتحقَّق عملياً:
  //     شفت 1: فتح ✅ قفل ✅
  //     شفت 2: فتح ✅ قفل ❌ UNIQUE constraint failed
  //     شفت 3: فتح ❌  ← ومن هنا المستخدم مايقدرش يفتح شفت تاني أبداً
  //
  // ℹ️ **مش باج واقع على العملاء دلوقتي**: راوتس `user-shift/*` مالهاش ولا
  //    نداء واحد في المشروع كله (الواجهة بتستخدم `shift_closings` مباشرة)،
  //    فالجدول فاضي و`UPDATE ... WHERE status='open'` بيلاقي صفر صفوف.
  //    بس يبقى لغم: أول ما حد يوصّل شاشة فتح الشفت، تاني تقفيل بيقع.
  //
  // الإصلاح الصح = **فهرس فريد جزئي** بيعبّر عن النية الحقيقية:
  //     UNIQUE(branch_id, user_id) WHERE status = 'open'
  // → عدد لا نهائي من الشفتات المقفولة، وشفت مفتوح واحد لكل مستخدم في كل فرع.
  // وبكده الفرع بيتقيّد كمان: نفس المستخدم ممكن يكون له شفت مفتوح في فرعين
  // مختلفين من غير ما الدمج يفشل.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const usSql = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='user_shifts'"
    ).get();
    // القيد القديم لسه مكتوب في تعريف الجدول؟
    const hasOldUnique = !!(usSql && usSql.sql && /UNIQUE\s*\(\s*user_id\s*,\s*status\s*\)/i.test(usSql.sql));

    if (hasOldUnique) {
      const fkWasOn = db.pragma('foreign_keys', { simple: true });
      db.pragma('foreign_keys = OFF');
      try {
        const tx = db.transaction(() => {
          db.exec('DROP TABLE IF EXISTS user_shifts_b138');
          // نسخ بأسماء أعمدة صريحة — نفس درس Migration 68: `SELECT *` بينكسر
          // أول ما أي عمود جديد يتضاف (زي `branch_id`).
          db.exec(`
            CREATE TABLE user_shifts_b138 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              username TEXT NOT NULL,
              opened_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
              closed_at TEXT,
              opening_balance REAL NOT NULL DEFAULT 0,
              closing_balance REAL,
              status TEXT CHECK(status IN ('open', 'closed')) DEFAULT 'open',
              shift_closing_id INTEGER,
              notes TEXT,
              branch_id INTEGER NOT NULL DEFAULT 1
            );
            INSERT INTO user_shifts_b138
              (id, user_id, username, opened_at, closed_at, opening_balance,
               closing_balance, status, shift_closing_id, notes, branch_id)
              SELECT id, user_id, username, opened_at, closed_at, opening_balance,
                     closing_balance, status, shift_closing_id, notes,
                     COALESCE(branch_id, 1)
              FROM user_shifts;
            DROP TABLE user_shifts;
            ALTER TABLE user_shifts_b138 RENAME TO user_shifts;
          `);
          // الفهارس بتتشال مع الجدول القديم — نعيدها كلها
          db.exec(`CREATE INDEX IF NOT EXISTS idx_user_shifts_user_id ON user_shifts(user_id)`);
          db.exec(`CREATE INDEX IF NOT EXISTS idx_user_shifts_status ON user_shifts(status)`);
          db.exec(`CREATE INDEX IF NOT EXISTS idx_user_shifts_branch ON user_shifts(branch_id)`);
          // النية الحقيقية: شفت مفتوح واحد لكل مستخدم في كل فرع
          db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_user_shifts_one_open
              ON user_shifts(branch_id, user_id) WHERE status = 'open'
          `);
        });
        tx();
      } finally {
        db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
      }
      console.log('[DB] Migration 138: user_shifts أعيد بناؤه — شفت مفتوح واحد لكل مستخدم/فرع');
    }

    console.log('[DB] ✅ Migration 138: user_shifts open-shift constraint ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 138 error (user_shifts constraint):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 139: نطاق الإعدادات — شركة مقابل فرع
  // ═══════════════════════════════════════════════════════════════════
  // `settings` مساحة أسماء واحدة مسطّحة (`key UNIQUE`). مع الفروع بتتصادم
  // نيّتين مختلفتين تماماً في نفس الجدول:
  //   • **سياسة وفلوس** (`lossSalePolicy`, `repairCommissionTiming`, `currency`)
  //     — لازم تبقى **واحدة للشركة**. لو اتفرّقت بين الفروع يبقى تضارب مالي
  //     **صامت**: فرع بيسمح بالبيع بالخسارة وفرع لأ، وحافز فني بتوقيت مختلف.
  //   • **عتاد الجهاز** (`printerDeviceName`, `repairLabelOffsetMm`,
  //     `posInvoicePaper`) — لازم تبقى **لكل فرع**. لو اتشاركت، تغيير الطابعة
  //     في فرع بيغيّرها عند الكل.
  //
  // الحل: `branch_id` بحيث **0 = الشركة كلها**، و`UNIQUE(branch_id, key)`.
  // القراءة بتعمل **تركيب**: صفوف الشركة الأول، وفوقها صفوف الفرع.
  // النتيجة كائن مسطّح واحد **بنفس الشكل القديم بالظبط** — فالـ300+ موضع
  // اللي بيقروا الإعدادات مابيتلمسوش ولا واحد فيهم.
  //
  // ⚠️ 0 مش NULL بقصد: SQLite بيعتبر الـNULLs **مختلفة** في قيود `UNIQUE`،
  //    فـ`UNIQUE(branch_id, key)` مع `branch_id` فاضي كان هيسمح بالتكرار.
  //
  // الافتراضي للمفاتيح الجديدة = **شركة**، والفرع بقائمة صريحة
  // (`BRANCH_SCOPED_SETTINGS` في db.js). السبب: مشاركة إعداد جهاز بالغلط
  // إزعاج **ظاهر** يتصلّح؛ تفرّق إعداد مالي بالغلط عطل **صامت**.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const setCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);

    if (!setCols.includes('branch_id')) {
      // نفس القائمة الموجودة في db.js — لازم يفضلوا متطابقين
      const DEVICE_KEYS = [
        'printerDeviceName', 'printerSilentMode', 'printerAutoCut', 'printerFontSize',
        'printerPaperWidth', 'printerShowDetails', 'printerSilentBodyWidth',
        'barcodePrinterDeviceName', 'barcodePrinterSilentMode', 'a4PrinterDeviceName',
        'repairLabelOffsetMm', 'repairLabelSize', 'posInvoicePaper', 'repairInvoicePaper',
        'autoBackup', 'notifications', 'sounds', 'salesNotif', 'stockNotif', 'reminderNotif',
        'network_pairing_pin', 'connected_clients', 'whatsappConnectedNumber',
        // 📱 حساب الموبايل لكل فرع — **بلا** `mobile_link_sync_token`
        //    (بوابة مزامنة الفروع، لازم تفضل شركة). راجع db/context.js.
        'mobile_link_email', 'mobile_link_password', 'mobile_link_shop_id', 'mobile_machine_id',
        // ☁️ حالة الرفع السحابي — لكل جهاز. مفاتيح جديدة بعد الترحيل ده،
        //    فمفيش صفوف قديمة تتنقل؛ موجودة هنا عشان القايمتين يفضلوا
        //    مطابقين زي ما التعليق في db/context.js بيطلب.
        'cloud_backup_last_hash', 'cloud_backup_last_at', 'cloud_backup_last_status',
        // 🔓 درج الكاش — مفاتيح جديدة، موجودة عشان القايمتين يفضلوا مطابقين
        'cashDrawerPrinter', 'cashDrawerCommand', 'cashDrawerCustom',
        // 👻 «نضّف السحابة» — مفاتيح جديدة، موجودة عشان القايمتين يفضلوا مطابقين
        'syncCloudCleanupRequestedAt', 'syncCloudCleanupConfirmedAt',
      ];
      const placeholders = DEVICE_KEYS.map(() => '?').join(',');

      const fkWasOn = db.pragma('foreign_keys', { simple: true });
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          db.exec('DROP TABLE IF EXISTS settings_b139');
          db.exec(`
            CREATE TABLE settings_b139 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              branch_id INTEGER NOT NULL DEFAULT 0,
              key TEXT NOT NULL,
              value TEXT,
              category TEXT DEFAULT 'general',
              description TEXT,
              created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
              updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
              UNIQUE(branch_id, key)
            );
          `);
          // الإعدادات الموجودة كلها تخص الفرع 1 (الوحيد وقت الترحيل):
          // مفاتيح الجهاز تروح للفرع 1، والباقي يبقى على مستوى الشركة (0).
          db.prepare(`
            INSERT INTO settings_b139 (id, branch_id, key, value, category, description, created_at, updated_at)
            SELECT id,
                   CASE WHEN key IN (${placeholders}) THEN 1 ELSE 0 END,
                   key, value, category, description, created_at, updated_at
            FROM settings
          `).run(...DEVICE_KEYS);
          db.exec('DROP TABLE settings');
          db.exec('ALTER TABLE settings_b139 RENAME TO settings');
          db.exec('CREATE INDEX IF NOT EXISTS idx_settings_key ON settings(key)');
        })();
      } finally {
        db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
      }

      const moved = db.prepare('SELECT COUNT(*) n FROM settings WHERE branch_id = 1').get().n;
      const shared = db.prepare('SELECT COUNT(*) n FROM settings WHERE branch_id = 0').get().n;
      console.log(`[DB] Migration 139: settings اتقسمت — ${shared} شركة · ${moved} جهاز/فرع`);
    }

    console.log('[DB] ✅ Migration 139: settings scope ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 139 error (settings scope):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 140: نطاقات مفاتيح الفروع
  // ═══════════════════════════════════════════════════════════════════
  // 92 جدول بـ`INTEGER PRIMARY KEY AUTOINCREMENT`. فرعين أوفلاين هيعملوا
  // `sales.id = 5001` الاتنين، وعند الدمج تصادم. الحل: كل فرع يبدأ العدّ من
  // `branch_id × 10¹²` — المفاتيح تبقى **فريدة عالمياً** من غير تحويل لـUUID
  // ومن غير لمس أي واحد من الـ1,889 `prepare`، والـ`FOREIGN KEY` تفضل شغالة.
  //
  // بتتنفّذ **كل إقلاع** (رخيصة وآمنة للتكرار) عشان تداوي نفسها: أي جدول
  // اتعمل بعد ربط الجهاز بالفرع بياخد نطاقه تلقائياً بدل ما يفضل على الصفر.
  //
  // ⚠️ الفرع 1 no-op — راجع تعليق `seedBranchIdRanges`.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const sc = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    const myBranch = (sc && sc.branch_id) || 1;
    const r = seedBranchIdRanges(db, myBranch);
    if (r.seeded) {
      console.log(`[DB] Migration 140: نطاق مفاتيح الفرع ${myBranch} اتزرع في ${r.seeded} جدول`);
    }
    console.log('[DB] ✅ Migration 140: branch id ranges ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 140 error (branch id ranges):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 141: ختم الملكية + حارسها (triggers)
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 **الثغرة اللي بيسدها:** العمود اتعمل `NOT NULL DEFAULT 1` عشان الترحيل
  //    يبقى غير مدمّر. النتيجة إن أي `INSERT` مش محدد `branch_id` بياخد **1**
  //    — و**مفيش ولا واحد** من الـ1,889 موضع إدخال في `db.js` بيحدده. يعني
  //    على جهاز الفرع 2 كل البيانات كانت هتتختم «فرع 1» والعمود كله يبقى بلا
  //    قيمة، والأوحش إنها هتبان صح في الواجهة وتغلط بس عند الدمج.
  //
  // الحل: trigger `AFTER INSERT` بيصحّح الختم لفرع الجهاز. اتعمل بـtrigger
  // مش بتعديل الـ1,889 موضع — نفس مبدأ باقي الخطة.
  //
  // ومعاه حارس `UPDATE`/`DELETE`: الفرع مايقدرش يعدّل صف مملوك لفرع تاني
  // (نسخة القراءة فقط). ده اللي بيخلّي «ملكية بالفرع» مفروضة فعلاً مش اتفاق.
  //
  // ⚠️ **`applying` هو المخرج الضروري**: لما بنطبّق تغييرات جاية من فرع تاني
  //    لازم نقدر نكتب صفوفه. الفلاج في `sync_control` (Migration 135) بيتفع
  //    قبل التطبيق وينزل بعده، وكل الـtriggers دي بتحترمه.
  //
  // الفرع 1 على جهاز فرع 1: الختم no-op (`NEW.branch_id = 1` والفرع 1) والحارس
  // مابيمنعش حاجة — يعني الـ436 محل الشغالين مايحسّوش بأي فرق.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const CUR = "(SELECT branch_id FROM sync_control WHERE id = 1)";
    const APPLYING = "(SELECT applying FROM sync_control WHERE id = 1)";

    // 🔴 **الفخ اللي وقعنا فيه:** trigger الختم بيعمل `UPDATE` عشان يصحّح
    //    `branch_id`، والـ`UPDATE` ده **بيولّع حارس الملكية نفسه** (SQLite
    //    بيشغّل الـtriggers المتسلسلة حتى و`recursive_triggers` مقفول).
    //    الحارس بيشوف صف بختم 1 على جهاز فرع 2 → يرفض → **الإدخال متقفل
    //    تماماً على أي جهاز مش فرع 1**، يعني البرنامج مايشتغلش من أصله.
    //
    //    الحل: الحارس بيستثني **انتقال الختم بالظبط** (`1 → فرع الجهاز`) ولا
    //    حاجة تانية. أي تعديل تاني على صف فرع تاني بيفضل مرفوض.
    //    الثغرة الباقية ضيقة ومقبولة: `UPDATE ... SET branch_id = <فرعي>` على
    //    صف فرع 1 هيعدّي. مفيش سطر واحد في `db.js` بيكتب `branch_id` صراحةً
    //    (الختم كله بالـtriggers)، وأسوأ نتيجة نقل ملكية صف جوه نفس الشركة —
    //    مش فقد بيانات.
    const STAMP_EXCEPTION =
      `AND NOT (OLD.branch_id = 1 AND NEW.branch_id = ${CUR})`;

    const existingRows = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_branch_%'"
    ).all();

    // نسخة قديمة من الحرّاس (من غير استثناء الختم) = مكسورة → تتشال وتتعاد
    const stale = existingRows.some(
      r => r.name.startsWith('trg_branch_guard_upd_') && !/NOT \(OLD\.branch_id = 1/.test(r.sql || '')
    );
    if (stale) {
      db.transaction(() => {
        for (const r of existingRows) db.exec(`DROP TRIGGER IF EXISTS ${r.name}`);
      })();
      console.log('[DB] Migration 141: حرّاس قدام (بلا استثناء الختم) اتشالوا وهيتعادوا');
    }

    const existing = new Set(stale ? [] : existingRows.map(r => r.name));

    let made = 0;
    const tx = db.transaction(() => {
      for (const t of BRANCH_OWNED_TABLES) {
        const tbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
        if (!tbl) continue;
        const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
        if (!cols.includes('branch_id')) continue;

        // 1) الختم: الصف الجديد ياخد فرع الجهاز بدل الافتراضي 1
        if (!existing.has(`trg_branch_stamp_${t}`)) {
          db.exec(`
            CREATE TRIGGER trg_branch_stamp_${t} AFTER INSERT ON ${t}
            WHEN ${APPLYING} = 0 AND NEW.branch_id = 1 AND ${CUR} <> 1
            BEGIN
              UPDATE ${t} SET branch_id = ${CUR} WHERE rowid = NEW.rowid;
            END;
          `);
          made++;
        }

        // 2) الحارس: ممنوع تعديل/حذف صف مملوك لفرع تاني
        if (!existing.has(`trg_branch_guard_upd_${t}`)) {
          db.exec(`
            CREATE TRIGGER trg_branch_guard_upd_${t} BEFORE UPDATE ON ${t}
            WHEN ${APPLYING} = 0 AND OLD.branch_id <> ${CUR} ${STAMP_EXCEPTION}
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
          `);
          made++;
        }
        if (!existing.has(`trg_branch_guard_del_${t}`)) {
          db.exec(`
            CREATE TRIGGER trg_branch_guard_del_${t} BEFORE DELETE ON ${t}
            WHEN ${APPLYING} = 0 AND OLD.branch_id <> ${CUR}
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
          `);
          made++;
        }
      }
    });
    tx();

    if (made) console.log(`[DB] Migration 141: اتعمل ${made} trigger لختم وحراسة الملكية`);
    console.log('[DB] ✅ Migration 141: branch ownership triggers ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 141 error (ownership triggers):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 142: صندوق الصادر (sync_outbox) — أساس المزامنة
  // ═══════════════════════════════════════════════════════════════════
  // كل تغيير محلي بيتسجّل هنا عشان يترفع للـhub بعدين. اتعمل بـ**triggers على
  // مستوى SQLite** مش بتعديل الـ1,889 موضع كتابة في `db.js` — ده أهم قرار في
  // الخطة من ناحية المخاطرة: كل منطق الفلوس المجرَّب مايتلمسش.
  //
  // **مابنخزّنش نسخة من الصف**، بنخزّن (جدول، مفتاح، نوع العملية) بس ونقرا
  // الحالة وقت الإرسال. فايدتين: مفيش تكرار للداتا، و**دمج تلقائي** — صف
  // اتعدّل 10 مرات قبل المزامنة بيتبعت مرة واحدة بآخر حالة.
  //
  // 🔴 **الدمج عند الإرسال شرط مش تحسين.** الصندوق بيسجّل قيود مكررة لنفس
  //    الصف بشكل طبيعي، وأكتر مما تتوقع: الجداول اللي عليها trigger قديم
  //    لتحديث `updated_at` (زي `update_warehouses_timestamp`) بتعمل `UPDATE`
  //    جوّه الـtrigger، فكل تعديل واحد بيسجّل **قيدين**. المُرسِل لازم يعمل
  //    `GROUP BY (tbl, row_id)` وياخد آخر عملية — من غير كده بيبعت نفس الصف
  //    مرتين على الأقل في كل دفعة.
  // الحذف بيتسجّل كـ tombstone (`op='D'`) — وده بيحل مشكلة الـ17 جدول اللي
  // مافيهمش `deleted_at` من غير تعديل الـschema.
  //
  // ⚠️ `applying` بيمنع الحلقة: التغييرات الجاية من فرع تاني مابتترجّعش
  //    للصندوق تاني.
  // ⚠️ `audit_log` **مستثنى نهائياً** — حادثة سابقة وصلته 407 ألف صف/177 ميجا
  //    وتلّفت داتا بيز عميل؛ لو اتزامن تتكرر مضروبة في عدد الفروع.
  // ⚠️ `settings` بيتزامن **بشرط `branch_id = 0`** بس — إعدادات الشركة تنتشر
  //    وإعدادات العتاد (الطابعة) تفضل محلية.
  // ⚠️ العدّادات (`invoice_counters`/`barcode_config`) **مستثناة**: كل فرع
  //    بعدّاده، ومزامنتها معناها فرع يدوس على ترقيم فرع تاني.
  // ═══════════════════════════════════════════════════════════════════
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        tbl TEXT NOT NULL,
        row_id INTEGER NOT NULL,
        op TEXT NOT NULL CHECK(op IN ('I','U','D')),
        changed_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        sent_at TEXT,
        rev INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_sync_outbox_row ON sync_outbox(tbl, row_id);
      -- قيد واحد معلّق لكل صف: الدمج مفروض على مستوى التخزين مش متروك للمُرسِل
      CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_outbox_pending
        ON sync_outbox(tbl, row_id) WHERE sent_at IS NULL;
    `);

    // 🔴 **الصندوق مقفول لحد ما يبقى فيه فروع فعلاً.**
    //    العميل بفرع واحد (وده حال كل العملاء الحاليين) مفيش عنده hub يفرّغ
    //    الصندوق، فكل تغيير كان هيتسجّل ويفضل للأبد — نفس نمط حادثة
    //    `audit_log` (407 ألف صف / 177 ميجا / داتا بيز عميل اتلفت).
    //    `sync_enabled` بيتفتح لما فرع تاني يتعمل أو الجهاز يترتبط بفرع ≠ 1.
    //    شرط واحد بصف واحد (أرخص من استعلامين منفصلين على كل كتابة).
    const OUTBOX_ON = "(SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)";
    const SYNC_TABLES = [
      ...BRANCH_OWNED_TABLES,
      ...SHARED_APPEND_TABLES,
      ...HQ_OWNED_TABLES,
      'branches',
    ];

    // `rev` لقواعد اتعملت قبل ما العدّاد يتضاف
    const obCols = db.prepare('PRAGMA table_info(sync_outbox)').all().map(c => c.name);
    if (!obCols.includes('rev')) {
      db.exec('ALTER TABLE sync_outbox ADD COLUMN rev INTEGER NOT NULL DEFAULT 0');
    }

    // `sync_enabled` لقواعد اتعملت قبل المفتاح. القيمة الابتدائية مشتقة من
    // الواقع: فيه أكتر من فرع أو الجهاز مربوط بفرع ≠ 1 → مفتوح، غير كده مقفول.
    const scCols = db.prepare('PRAGMA table_info(sync_control)').all().map(c => c.name);
    if (!scCols.includes('sync_enabled')) {
      db.exec('ALTER TABLE sync_control ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 0');
      db.exec(`
        UPDATE sync_control SET sync_enabled = 1
        WHERE id = 1 AND (branch_id <> 1 OR (SELECT COUNT(*) FROM branches) > 1)
      `);
      // الصندوق اللي اتجمع وهو مقفول أصلاً مالوش لازمة — يتنضّف
      const cleared = db.prepare(
        'DELETE FROM sync_outbox WHERE (SELECT sync_enabled FROM sync_control WHERE id = 1) = 0'
      ).run().changes;
      if (cleared) console.log(`[DB] Migration 142: اتشال ${cleared} قيد صندوق (المزامنة مقفولة — فرع واحد)`);
    }

    // نسخة قديمة (بلا دمج أو بلا عدّاد نسخة) → تتشال وتتعاد
    const outRows = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_outbox_%'"
    ).all();
    const staleOut = outRows.some(r =>
      !/ON CONFLICT\(tbl, row_id\)/.test(r.sql || '') ||
      !/rev = sync_outbox\.rev \+ 1/.test(r.sql || '') ||
      !/sync_enabled = 1/.test(r.sql || '')
    );
    if (staleOut) {
      db.transaction(() => {
        for (const r of outRows) db.exec(`DROP TRIGGER IF EXISTS ${r.name}`);
      })();
      console.log('[DB] Migration 142: triggers قديمة (بلا دمج) اتشالت وهتتعاد');
    }

    const existing = new Set(staleOut ? [] : outRows.map(r => r.name));

    let made = 0, skipped = [];
    const tx = db.transaction(() => {
      for (const t of SYNC_TABLES) {
        const tbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
        if (!tbl) { skipped.push(t); continue; }

        // مفتاح الصف = عمود المفتاح الأساسي الحقيقي، مش `id` بالافتراض.
        // (`user_permissions` مفتاحه `user_id` — الافتراض كان هيتخطاه بالصمت
        //  والفروع ماكانتش هتاخد الصلاحيات.)
        const info = db.prepare(`PRAGMA table_info(${t})`).all();
        const pks = info.filter(c => c.pk > 0);
        if (pks.length !== 1) { skipped.push(`${t} (مفتاح مركّب/مفيش)`); continue; }
        const pk = pks[0].name;

        for (const [op, evt, ref] of [['I', 'INSERT', 'NEW'], ['U', 'UPDATE', 'NEW'], ['D', 'DELETE', 'OLD']]) {
          const name = `trg_outbox_${op.toLowerCase()}_${t}`;
          if (existing.has(name)) continue;
          db.exec(`
            CREATE TRIGGER ${name} AFTER ${evt} ON ${t}
            WHEN ${OUTBOX_ON}
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('${t}', ${ref}.${pk}, '${op}')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
          `);
          made++;
        }
      }

      // `settings` حالة خاصة: إعدادات الشركة بس (branch_id = 0)
      const sCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
      if (sCols.includes('branch_id') && sCols.includes('id')) {
        for (const [op, evt, ref] of [['I', 'INSERT', 'NEW'], ['U', 'UPDATE', 'NEW'], ['D', 'DELETE', 'OLD']]) {
          const name = `trg_outbox_${op.toLowerCase()}_settings`;
          if (existing.has(name)) continue;
          db.exec(`
            CREATE TRIGGER ${name} AFTER ${evt} ON settings
            WHEN ${OUTBOX_ON} AND ${ref}.branch_id = 0
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('settings', ${ref}.id, '${op}')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
          `);
          made++;
        }
      }
    });
    tx();

    if (made) console.log(`[DB] Migration 142: اتعمل ${made} trigger للصندوق`);
    if (skipped.length) console.log(`[DB] Migration 142: اتخطى ${skipped.length} جدول (مش موجود/بلا id): ${skipped.join(', ')}`);
    console.log('[DB] ✅ Migration 142: sync_outbox ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 142 error (sync_outbox):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 143: تحويل البضاعة بين الفروع — تسليم على مرحلتين
  // ═══════════════════════════════════════════════════════════════════
  // التحويل الحالي **ذرّي**: يخصم من المصدر ويضيف للوجهة في transaction
  // واحدة. ده شغّال بين مخازن نفس الفرع، و**مستحيل** بين فرعين: حارس الملكية
  // (Migration 141) بيمنع الفرع المرسل من الكتابة في مخزن فرع تاني — وده صح،
  // لأن الفرعين ممكن يكونوا أوفلاين ومفيش حد يقدر يضمن إن الطرف التاني استلم.
  //
  // فالتقسيم لمرحلتين مفروض بالتصميم مش اختيار:
  //   1. **الإرسال** (الفرع المرسل): البضاعة تخرج من مخزنه **فوراً** وتتسجّل
  //      «في الطريق». مايلمسش مخزن الفرع التاني خالص.
  //   2. **الاستلام** (الفرع المستلم): يضيف البضاعة لمخزنه ويكتب **سطر استلام
  //      منفصل يملكه هو**. مش بيعدّل سطر الإرسال (مش بتاعه).
  //
  // النتيجة: **التعارض مستحيل** — كل طرف بيكتب في صفوفه بس. والبضاعة عمرها
  // ما تبقى في مخزنين في نفس الوقت ولا تختفي: هي إما في مخزن المرسل، أو «في
  // الطريق» (مسؤولية المرسل وظاهرة في تقاريره)، أو في مخزن المستلم.
  //
  // التحويل الداخلي (نفس الفرع) **ما اتغيّرش** — `to_branch_id` بيفضل NULL
  // وبيشتغل ذرّي زي ما هو.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const wtInfo = db.prepare('PRAGMA table_info(warehouse_transfers)').all();
    const wtCols = wtInfo.map(c => c.name);
    if (!wtCols.includes('to_branch_id')) {
      db.exec(`ALTER TABLE warehouse_transfers ADD COLUMN to_branch_id INTEGER`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_wt_to_branch ON warehouse_transfers(to_branch_id) WHERE to_branch_id IS NOT NULL`);
      console.log('[DB] Migration 143: warehouse_transfers.to_branch_id اتضاف');
    }
    // 🔎 الشحنة اللي بتلبّي طلب فرع بتشاور عليه (2026-09-21) — عمود اختياري،
    //    النسخ الأقدم بتتجاهله في المزامنة (التطبيق بيستخدم الأعمدة المشتركة بس).
    if (!wtCols.includes('request_id')) {
      db.exec(`ALTER TABLE warehouse_transfers ADD COLUMN request_id INTEGER`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_wt_request ON warehouse_transfers(request_id) WHERE request_id IS NOT NULL`);
      console.log('[DB] warehouse_transfers.request_id اتضاف (طلبات الفروع)');
    }

    // 🔴 `to_warehouse_id` لازم يبقى NULL-able: في التحويل بين الفروع **مفيش
    //    مخزن وجهة وقت الإرسال** — المستلم هو اللي بيختاره وقت الاستلام.
    //    الجدول اتعمل `NOT NULL` أيام التحويل الداخلي بس (المخزنين معروفين).
    //    SQLite مابيعرفش يشيل NOT NULL بـALTER → إعادة بناء.
    const toWh = db.prepare('PRAGMA table_info(warehouse_transfers)').all()
      .find(c => c.name === 'to_warehouse_id');
    if (toWh && toWh.notnull === 1) {
      const fkWasOn = db.pragma('foreign_keys', { simple: true });
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          db.exec('DROP TABLE IF EXISTS warehouse_transfers_b143');
          db.exec(`
            CREATE TABLE warehouse_transfers_b143 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              from_warehouse_id INTEGER NOT NULL,
              to_warehouse_id INTEGER,
              item_type TEXT NOT NULL CHECK(item_type IN ('device','accessory','warehouse_item','repair_part')),
              item_id INTEGER NOT NULL,
              item_name TEXT,
              quantity INTEGER NOT NULL DEFAULT 1,
              unit_price REAL DEFAULT 0,
              total_value REAL DEFAULT 0,
              status TEXT DEFAULT 'completed' CHECK(status IN ('pending','completed','cancelled')),
              notes TEXT,
              created_by TEXT,
              created_at TEXT DEFAULT (datetime('now', 'localtime')),
              branch_id INTEGER NOT NULL DEFAULT 1,
              to_branch_id INTEGER
            );
            INSERT INTO warehouse_transfers_b143
              (id, from_warehouse_id, to_warehouse_id, item_type, item_id, item_name,
               quantity, unit_price, total_value, status, notes, created_by, created_at,
               branch_id, to_branch_id)
              SELECT id, from_warehouse_id, to_warehouse_id, item_type, item_id, item_name,
                     quantity, unit_price, total_value, status, notes, created_by, created_at,
                     COALESCE(branch_id, 1), to_branch_id
              FROM warehouse_transfers;
            DROP TABLE warehouse_transfers;
            ALTER TABLE warehouse_transfers_b143 RENAME TO warehouse_transfers;
            CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_from ON warehouse_transfers(from_warehouse_id);
            CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_to ON warehouse_transfers(to_warehouse_id);
            CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_date ON warehouse_transfers(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_warehouse_transfers_branch ON warehouse_transfers(branch_id);
            CREATE INDEX IF NOT EXISTS idx_wt_to_branch ON warehouse_transfers(to_branch_id) WHERE to_branch_id IS NOT NULL;
          `);

          // ⚠️ الـtriggers بتتشال مع الجدول القديم، وMigrations 141/142 اشتغلوا
          //    **قبل** دي — فلازم نعيدها هنا وإلا الجدول يفضل بلا حارس ملكية
          //    ولا تسجيل مزامنة لحد الإقلاع اللي بعده.
          const CUR = "(SELECT branch_id FROM sync_control WHERE id = 1)";
          const APP = "(SELECT applying FROM sync_control WHERE id = 1)";
          const BOX = "(SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)";
          db.exec(`
            CREATE TRIGGER trg_branch_stamp_warehouse_transfers AFTER INSERT ON warehouse_transfers
            WHEN ${APP} = 0 AND NEW.branch_id = 1 AND ${CUR} <> 1
            BEGIN UPDATE warehouse_transfers SET branch_id = ${CUR} WHERE rowid = NEW.rowid; END;

            CREATE TRIGGER trg_branch_guard_upd_warehouse_transfers BEFORE UPDATE ON warehouse_transfers
            WHEN ${APP} = 0 AND OLD.branch_id <> ${CUR} AND NOT (OLD.branch_id = 1 AND NEW.branch_id = ${CUR})
            BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح'); END;

            CREATE TRIGGER trg_branch_guard_del_warehouse_transfers BEFORE DELETE ON warehouse_transfers
            WHEN ${APP} = 0 AND OLD.branch_id <> ${CUR}
            BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح'); END;
          `);
          for (const [op, evt, ref] of [['I', 'INSERT', 'NEW'], ['U', 'UPDATE', 'NEW'], ['D', 'DELETE', 'OLD']]) {
            db.exec(`
              CREATE TRIGGER trg_outbox_${op.toLowerCase()}_warehouse_transfers AFTER ${evt} ON warehouse_transfers
              WHEN ${BOX}
              BEGIN
                INSERT INTO sync_outbox (tbl, row_id, op)
                VALUES ('warehouse_transfers', ${ref}.id, '${op}')
                ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
                DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                              rev = sync_outbox.rev + 1;
              END;
            `);
          }
        })();
      } finally {
        db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
      }
      console.log('[DB] Migration 143: warehouse_transfers.to_warehouse_id بقى NULL-able (تحويل بين الفروع)');
    }

    // الجدول نفسه متعرّف في الـschema الأساسي (فوق) عشان ياخد حارس الملكية
    // وtrigger الصندوق من Migrations 141/142 في **نفس** الإقلاع.
    // ⚠️ `UNIQUE(transfer_id)` مقصود: استلام واحد لكل شحنة. من غيره ضغطتين
    //    على «استلام» بيدخّلوا البضاعة مرتين — وده أوجع من رفض الضغطة التانية.

    console.log('[DB] ✅ Migration 143: two-phase branch transfers ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 143 error (branch transfers):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 144: بصمة رسالة المحفظة تبقى فريدة **لكل فرع**
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 اللغم: `wallet_sms_transfers.dedupe_hash TEXT NOT NULL UNIQUE` —
  //    فريد على مستوى القاعدة كلها. والجدول **مملوك للفرع وبيتزامن**.
  //    رسايل المحفظة بتتسحب من طابور واحد على الـproxy بتوكن المحل
  //    (`.eq('shop_id', …)` — مفيش فرع ومفيش claim)، فأي فرعين شغالين
  //    بيسحبوا **نفس** الرسالة وكل واحد بيدخّلها بفرعه.
  //    ساعتها المزامنة بتحاول تنقل صف الفرع التاني → `UNIQUE` بيرفض →
  //    **الصف يترفض بصمت والمزامنة تسيبه ورا**. نفس عيلة اللغم بتاعة
  //    `invoice_counters`/`barcode_config` في Migration 137.
  //
  //    منع التكرار المطلوب هو «مش مرتين في **نفس** الفرع» — والـ hash
  //    نفسه بيتحسب من نص الرسالة فبيتكرر بين الفروع طبيعي.
  // ⚠️ `NULL`s في SQLite مختلفة في `UNIQUE`، فالعمود لازم يفضل NOT NULL.
  try {
    const cols = db.prepare("PRAGMA table_info(wallet_sms_transfers)").all();
    if (cols.length) {
      // القيد القديم بيتشال بإعادة البناء (SQLite مابيسمحش بـDROP CONSTRAINT)
      const ddl = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='wallet_sms_transfers'"
      ).get();
      const needsRebuild = ddl && /dedupe_hash\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(ddl.sql);
      if (needsRebuild) {
        const fkWasOn = db.pragma('foreign_keys', { simple: true });
        db.pragma('foreign_keys = OFF');
        try {
          db.transaction(() => {
            db.exec(`
              CREATE TABLE wallet_sms_transfers_b144(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dedupe_hash TEXT NOT NULL,
                provider TEXT,
                direction TEXT CHECK(direction IN ('in','out')),
                amount REAL,
                counterparty TEXT,
                reference_id TEXT,
                balance_after REAL,
                raw_text TEXT NOT NULL,
                sender_id TEXT,
                parsed INTEGER NOT NULL DEFAULT 1,
                received_at TEXT,
                uploaded_at TEXT,
                status TEXT NOT NULL DEFAULT 'pending'
                  CHECK(status IN ('pending','linked','created','ignored')),
                matched_transfer_id INTEGER,
                match_confidence REAL,
                reviewed_by TEXT,
                reviewed_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
                branch_id INTEGER NOT NULL DEFAULT 1,
                UNIQUE(branch_id, dedupe_hash)
              );
              INSERT OR IGNORE INTO wallet_sms_transfers_b144
                (id, dedupe_hash, provider, direction, amount, counterparty, reference_id,
                 balance_after, raw_text, sender_id, parsed, received_at, uploaded_at, status,
                 matched_transfer_id, match_confidence, reviewed_by, reviewed_at, created_at, branch_id)
                SELECT id, dedupe_hash, provider, direction, amount, counterparty, reference_id,
                       balance_after, raw_text, sender_id, parsed, received_at, uploaded_at, status,
                       matched_transfer_id, match_confidence, reviewed_by, reviewed_at, created_at,
                       COALESCE(branch_id, 1)
                FROM wallet_sms_transfers;
              DROP TABLE wallet_sms_transfers;
              ALTER TABLE wallet_sms_transfers_b144 RENAME TO wallet_sms_transfers;
              CREATE INDEX IF NOT EXISTS idx_wallet_sms_status ON wallet_sms_transfers(status);
              CREATE INDEX IF NOT EXISTS idx_wallet_sms_received ON wallet_sms_transfers(received_at);
              CREATE INDEX IF NOT EXISTS idx_wallet_sms_transfers_branch ON wallet_sms_transfers(branch_id);
            `);
            // ⚠️ الـtriggers راحت مع الجدول القديم (زي Migration 143 بالظبط)
            const CUR = "(SELECT branch_id FROM sync_control WHERE id = 1)";
            const APP = "(SELECT applying FROM sync_control WHERE id = 1)";
            const BOX = "(SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)";
            db.exec(`
              CREATE TRIGGER trg_branch_stamp_wallet_sms_transfers AFTER INSERT ON wallet_sms_transfers
              WHEN ${APP} = 0 AND NEW.branch_id = 1 AND ${CUR} <> 1
              BEGIN UPDATE wallet_sms_transfers SET branch_id = ${CUR} WHERE rowid = NEW.rowid; END;

              CREATE TRIGGER trg_branch_guard_upd_wallet_sms_transfers BEFORE UPDATE ON wallet_sms_transfers
              WHEN ${APP} = 0 AND OLD.branch_id <> ${CUR} AND NOT (OLD.branch_id = 1 AND NEW.branch_id = ${CUR})
              BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح'); END;

              CREATE TRIGGER trg_branch_guard_del_wallet_sms_transfers BEFORE DELETE ON wallet_sms_transfers
              WHEN ${APP} = 0 AND OLD.branch_id <> ${CUR}
              BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح'); END;
            `);
            for (const [op, evt, ref] of [['I', 'INSERT', 'NEW'], ['U', 'UPDATE', 'NEW'], ['D', 'DELETE', 'OLD']]) {
              db.exec(`
                CREATE TRIGGER trg_outbox_${op.toLowerCase()}_wallet_sms_transfers AFTER ${evt} ON wallet_sms_transfers
                WHEN ${BOX}
                BEGIN
                  INSERT INTO sync_outbox (tbl, row_id, op, rev)
                  VALUES ('wallet_sms_transfers', ${ref}.id, '${op}', 1)
                  ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                    op = excluded.op,
                    rev = sync_outbox.rev + 1;
                END;
              `);
            }
          })();
        } finally {
          db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
        }
        console.log('[DB] Migration 144: wallet_sms_transfers.dedupe_hash بقى UNIQUE(branch_id, hash)');
      }
    }
    console.log('[DB] ✅ Migration 144: wallet sms dedupe scoped per branch');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 144 error (wallet sms dedupe):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 145: حساب الموبايل ينتقل من نطاق الشركة لنطاق الفرع
  // ═══════════════════════════════════════════════════════════════════
  // المفاتيح دي بقت في `BRANCH_SCOPED_SETTINGS` (كل فرع بتليفونه)، بس
  // `DEVICE_KEYS` في Migration 139 بيشتغل مرة واحدة على التركيبات الجديدة
  // بس. فالتركيبات القايمة صفوفها لسه على `branch_id = 0`، و`readSetting`
  // هيدوّر تحت رقم الفرع ومايلاقيش → **الجهاز يبان فجأة مش مربوط بالتليفون**.
  //
  // 🔑 بتروح للفرع **1** مش لفرع الجهاز الحالي: الحساب ده اتعمل للمحل
  //    الأصلي، والفروع التانية وصلها بالمزامنة (لأنه كان إعداد شركة).
  //    نقله لفرع الجهاز كان هيدّي كل فرع **نفس** حساب الرئيسي — وهو
  //    بالظبط اللي بنحاول نمنعه. الفرع التاني مايلاقيش حساب → يربط
  //    تليفونه هو. وبعد النقل الصفوف دي **بتبطّل تتزامن** (المزامنة
  //    بتاعت `settings` بشرط `branch_id = 0`)، فحساب كل فرع بيفضل عنده.
  //
  // ⚠️ `mobile_link_sync_token` **مستثنى بقصد** — بوابة مزامنة الفروع،
  //    لازم تفضل إعداد شركة ومشتركة (شوف التعليق في db/context.js).
  try {
    const setCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
    if (setCols.includes('branch_id')) {
      const MOVE = ['mobile_link_email', 'mobile_link_password', 'mobile_link_shop_id', 'mobile_machine_id'];
      const ph = MOVE.map(() => '?').join(',');
      // لو الفرع 1 عنده الصف أصلاً، الصف بتاع الشركة بيتشال (مفيش UNIQUE يتكسر)
      const moved = db.transaction(() => {
        db.prepare(`
          DELETE FROM settings WHERE branch_id = 0 AND key IN (${ph})
            AND EXISTS (SELECT 1 FROM settings s2 WHERE s2.branch_id = 1 AND s2.key = settings.key)
        `).run(...MOVE);
        return db.prepare(`
          UPDATE settings SET branch_id = 1 WHERE branch_id = 0 AND key IN (${ph})
        `).run(...MOVE).changes;
      })();
      if (moved > 0) console.log(`[DB] Migration 145: ${moved} مفتاح ربط موبايل اتنقل لنطاق الفرع`);
    }
    console.log('[DB] ✅ Migration 145: mobile link scoped per branch');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 145 error (mobile link scope):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 146: اسم المخزن يبقى فريد **لكل فرع** + مخازن الفرع
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 اللغم: `warehouses.name TEXT NOT NULL UNIQUE` — فريد على مستوى
  //    القاعدة كلها، وأسماء المخازن الافتراضية ثابتة. فأول ما الفرع
  //    التاني يحاول ياخد مخازنه، القيد يرفض.
  //    **وقع فعلاً**: فرع طنطا فضل بلا أي مخزن افتراضي — مفيش مكان
  //    يستقبل أجهزة ولا إكسسوار ولا قطع غيار.
  //    القيد هو الحاجز الحقيقي مش الفحص: حتى بعد تظبيط الفحص، الإدخال
  //    كان هيفضل يترفض. نفس عيلة M137 و M144.
  // ⚠️ وبيكسر المزامنة كمان: مخزن فرع 2 اسمه «الأجهزة» مايقدرش ينزل عند
  //    الفرع 1 لأن الاسم محجوز — الصف يترفض بصمت.
  try {
    const ddl = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='warehouses'"
    ).get();

    if (ddl && /name\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(ddl.sql)) {
      const cols = db.prepare('PRAGMA table_info(warehouses)').all().map(c => c.name).join(', ');
      // ⚠️ فيه views معتمدة على الجدول — SQLite بيرفض الـDROP من غير ما
      //    نشيلها الأول («error in view … no such table»).
      const views = db.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='view' AND sql LIKE '%warehouses%'"
      ).all();
      const fkWasOn = db.pragma('foreign_keys', { simple: true });
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          for (const v of views) db.exec(`DROP VIEW IF EXISTS ${v.name};`);
          const newDdl = ddl.sql
            .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?warehouses["`]?/i, 'CREATE TABLE warehouses_b146')
            .replace(/name\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i, 'name TEXT NOT NULL')
            .replace(/\)\s*$/, ', UNIQUE(branch_id, name))');
          db.exec(newDdl);
          db.exec(`INSERT OR IGNORE INTO warehouses_b146 (${cols}) SELECT ${cols} FROM warehouses;`);
          db.exec('DROP TABLE warehouses;');
          db.exec('ALTER TABLE warehouses_b146 RENAME TO warehouses;');
          db.exec('CREATE INDEX IF NOT EXISTS idx_warehouses_branch ON warehouses(branch_id);');

          // الـtriggers راحت مع الجدول القديم (نفس درس M143/M144)
          const CUR = "(SELECT branch_id FROM sync_control WHERE id = 1)";
          const APP = "(SELECT applying FROM sync_control WHERE id = 1)";
          const BOX = "(SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)";
          db.exec(`
            CREATE TRIGGER trg_branch_stamp_warehouses AFTER INSERT ON warehouses
            WHEN ${APP} = 0 AND NEW.branch_id = 1 AND ${CUR} <> 1
            BEGIN UPDATE warehouses SET branch_id = ${CUR} WHERE rowid = NEW.rowid; END;

            CREATE TRIGGER trg_branch_guard_upd_warehouses BEFORE UPDATE ON warehouses
            WHEN ${APP} = 0 AND OLD.branch_id <> ${CUR} AND NOT (OLD.branch_id = 1 AND NEW.branch_id = ${CUR})
            BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح'); END;

            CREATE TRIGGER trg_branch_guard_del_warehouses BEFORE DELETE ON warehouses
            WHEN ${APP} = 0 AND OLD.branch_id <> ${CUR}
            BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح'); END;
          `);
          for (const [op, evt, ref] of [['I', 'INSERT', 'NEW'], ['U', 'UPDATE', 'NEW'], ['D', 'DELETE', 'OLD']]) {
            db.exec(`
              CREATE TRIGGER trg_outbox_${op.toLowerCase()}_warehouses AFTER ${evt} ON warehouses
              WHEN ${BOX}
              BEGIN
                INSERT INTO sync_outbox (tbl, row_id, op, rev)
                VALUES ('warehouses', ${ref}.id, '${op}', 1)
                ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                  op = excluded.op, rev = sync_outbox.rev + 1;
              END;
            `);
          }
          for (const v of views) if (v.sql) db.exec(v.sql);
        })();
      } finally {
        db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
      }
      console.log('[DB] Migration 146: warehouses.name بقى UNIQUE(branch_id, name)');
    }

    // 🔑 زرع مخازن **فرع الجهاز** — بره شرط إعادة البناء وبيتنفّذ كل إقلاع.
    //    بلوك المخازن الافتراضية بيشتغل **قبل** الميجريشن دي، فأول إقلاع
    //    بعد التحديث بيلاقي القيد القديم والإدخال يترفض. ولو الزرع كان
    //    جوّه شرط إعادة البناء مكانش هيتنفّذ تاني والفرع يفضل بلا مخازن.
    //
    // ⚠️ **`branch_id` بيتحدد صراحةً** مش سايبينه للـtrigger: العمود
    //    افتراضيه 1 وtrigger الختم بيشتغل **AFTER INSERT** — يعني الصف
    //    بيتقدّم بـ`branch_id=1` والاسم محجوز عند الفرع 1، فالقيد يرفض
    //    **قبل** ما الـtrigger يلحق يصحّح الختم.
    {
      const my = currentBranchOrDefault(db);
      const made = provisionBranchWarehouses(db, my);
      if (made) console.log(`[DB] Migration 146: اتعمل ${made} مخزن افتراضي للفرع ${my}`);

      // ولكل فرع تاني معرَّف ومفعّل ومالوش مخازن — عشان الفروع اللي
      // اتعملت قبل الإصلاح ده تلحق من غير ما أجهزتها تفتح.
      try {
        const others = db.prepare(
          'SELECT id FROM branches WHERE is_active = 1 AND id <> ?').all(my);
        for (const b of others) {
          const n = provisionBranchWarehouses(db, b.id);
          if (n) console.log(`[DB] Migration 146: اتعمل ${n} مخزن افتراضي للفرع ${b.id}`);
        }
      } catch (_) { /* جدول الفروع لسه ماتعملش — الإقلاع اللي بعده يلحقها */ }

      // ═══════════════════════════════════════════════════════════════
      // 🔴 مخازن الجهاز لازم **تترفع** — مش تتزرع محلياً وخلاص (SYNC-014)
      // ───────────────────────────────────────────────────────────────
      // الزرع فوق بيحصل جوّه نافذة الترقيات (`applying = 1`)، وtrigger
      // الصندوق شرطه `applying = 0` — يعني مخازن الفرع بتتولد **بلا أي قيد
      // في صندوق الصادر وعمرها ما بتوصل للإدارة**. (ونفس النتيجة من
      // `branches/set-device` اللي كان بيزرع قبل ما يفتح المزامنة.)
      //
      // النتيجة عند الإدارة: بتفضل شايفة «سقّالة» المخازن اللي عملتها هي
      // للفرع بمفاتيحها هي، بينما بضاعة الفرع كلها بتشاور على مفاتيح مخازن
      // الفرع الحقيقية. أي شاشة بتفلتر بـ`warehouse_id` بتطلع **فاضية**،
      // بينما الأرقام اللي مافيهاش فلتر مخزن بتبقى صح — «البضاعة في
      // الإجمالي ومش في المخزن». وبيبان بوضوح مع استيراد إكسل لأن الاستيراد
      // بيتعمل من شاشة المخزن نفسها.
      //
      // القيد بيتكتب بإيدنا بنفس شكل الـtrigger. `NOT EXISTS` بيخلّيها
      // آمنة للتكرار: كل إقلاع مابيقيّدش غير المخزن اللي **عمره ما اتقيّد**،
      // فمفيش رفع متكرر كل تشغيلة — والأجهزة المكسورة أصلاً بتتصلّح لوحدها
      // من أول إقلاع بعد التحديث.
      try {
        const on = db.prepare('SELECT sync_enabled FROM sync_control WHERE id = 1').get();
        if (on && Number(on.sync_enabled) === 1) {
          const queued = db.prepare(`
            INSERT INTO sync_outbox (tbl, row_id, op)
            SELECT 'warehouses', w.id, 'U' FROM warehouses w
            WHERE w.branch_id = ?
              AND NOT EXISTS (
                SELECT 1 FROM sync_outbox o WHERE o.tbl = 'warehouses' AND o.row_id = w.id
              )
          `).run(my).changes;
          if (queued) console.log(`[DB] Migration 146: اتقيّد ${queued} مخزن للرفع (فرع ${my})`);
        }
      } catch (_) { /* قاعدة قبل M142 — الإقلاع اللي بعده يلحقها */ }
    }
    console.log('[DB] ✅ Migration 146: warehouse names scoped per branch');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 146 error (warehouse name scope):', e);
  }


  // ═══════════════════════════════════════════════════════════════════
  // Migration 147: باركود الصنف (`short_code`) يبقى فريد **لكل فرع**
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 نفس عيلة M146 لكن على المزامنة مباشرة: الباركود بيتولّد من `MAX`
  //    محلي بلا نطاق فرع، فتنصيبين جديدين بيبدأوا من نفس الرقم **حتماً**
  //    (الأجهزة من 000001 والإكسسوار من 500001). والفهرس الفريد كان على
  //    مستوى الشركة كلها، فأول ما صف الفرع ينزل عند المركز:
  //      UNIQUE constraint failed: accessories.short_code
  //    والـapplier بيسجّله في `skipped` والدفعة بتتأكد عادي → **الصنف
  //    مايوصلش أبداً وحد ما بيتبلّغ**. (اتمسك في SYNC-011.)
  //
  // القيد الجديد أضعف من القديم (مجموعة فرعية منه)، فأي بيانات كانت
  // ماشية معاه هتعدّي — مفيش خطر فشل على قاعدة قايمة.
  //
  // ℹ️ توليد الرقم نفسه سايبينه على `MAX` العام بقصد: كده التكرار بيفضل
  //    نادر في الواقع (بيحصل بس لو الفرعين عملوا صنف وهما أوفلاين)،
  //    والسكانر في العرض المجمّع مايلاقيش صنفين بنفس الرقم إلا في الحالة دي.
  try {
    const scoped = (table, extraWhere) => {
      const name = `idx_${table}_short_code`;
      const cur = db.prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`
      ).get(name);
      // اتعمل خلاص بالنطاق الجديد؟
      if (cur && /branch_id/i.test(cur.sql || '')) return false;
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes('branch_id') || !cols.includes('short_code')) return false;

      db.exec(`DROP INDEX IF EXISTS ${name}`);
      db.exec(`
        CREATE UNIQUE INDEX ${name}
        ON ${table}(branch_id, short_code)
        WHERE short_code IS NOT NULL${extraWhere ? ' AND ' + extraWhere : ''}
      `);
      return true;
    };

    const changedAcc = scoped('accessories', 'is_active = 1');
    const changedDev = scoped('devices', null);
    if (changedAcc || changedDev) {
      console.log(`[DB] Migration 147: short_code بقى UNIQUE(branch_id, short_code)` +
        `${changedAcc ? ' [accessories]' : ''}${changedDev ? ' [devices]' : ''}`);
    }
    console.log('[DB] ✅ Migration 147: short_code uniqueness scoped per branch');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 147 error (short_code scope):', e);
  }


  // ═══════════════════════════════════════════════════════════════════
  // Migration 148: رقم نسخة (`rev`) للعميل والمورد — يمنع ضياع تعديل
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 شاشة التعديل بتبعت **الفورم كله** (اسم + تليفون + عنوان + ملاحظات)،
  //    والراوت بيكتبهم كلهم. فلو موظفين فتحوا نفس المورد مع بعض، اللي بيحفظ
  //    تاني بيدوس على الحقول اللي هو أصلاً ماغيّرهاش بالقيم القديمة اللي كانت
  //    على شاشته — التعديل الأول بيضيع **في صمت** (اتمسك في AUTH-004).
  //    الحل: كل صف له `rev` بيزيد مع كل تعديل، والواجهة بتبعت النسخة اللي
  //    قرأتها؛ لو اتغيرت في الوقت ده الحفظ بيترفض برسالة واضحة بدل ما يدوس.
  try {
    for (const table of ['suppliers', 'clients']) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes('rev')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN rev INTEGER NOT NULL DEFAULT 0`);
        console.log(`[DB] Migration 148: ${table}.rev added`);
      }
    }
    console.log('[DB] ✅ Migration 148: concurrent-edit revision ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 148 error (rev column):', e);
  }


  // ═══════════════════════════════════════════════════════════════════
  // Migration 149: أصناف مركونة في مخزن **فرع تاني** — إصلاح ذاتي
  // ───────────────────────────────────────────────────────────────────
  // العطل: الصف بيتختم بفرع الجهاز (trigger M141) بينما `warehouse_id`
  // بتاع فرع تاني (العميل بعت رقم مخزن قديم). النتيجة صنف **مخفي في كل
  // الشاشات**: مخزن فرعه مافيهوش، والفرع التاني بيستبعده لاختلاف الختم.
  // الثقب اتقفل في `ownWarehouseId` (db.js)، ودي بتداوي اللي حصل قبله.
  //
  // 🔑 كل جهاز بيصلّح **صفوفه هو بس** (`branch_id` = فرع الجهاز): حارس
  //    الملكية بيرفض غير كده أصلاً، والتصحيح بيتنقل للفروع التانية
  //    بالمزامنة عن طريق صندوق الصادر زي أي تعديل عادي.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const cur = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    const CUR = cur ? Number(cur.branch_id) || 1 : 1;
    const TARGETS = [
      ['devices', 'devices'],
      ['accessories', 'accessories'],
      ['repair_parts', 'repair_parts'],
    ];
    let moved = 0;
    for (const [table, whType] of TARGETS) {
      const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (!exists) continue;
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes('warehouse_id') || !cols.includes('branch_id')) continue;

      const home = db.prepare(
        `SELECT id FROM warehouses
         WHERE branch_id = ? AND type = ? AND COALESCE(is_storage_only,0) = 0
           AND COALESCE(is_active,1) = 1
         ORDER BY id ASC LIMIT 1`
      ).get(CUR, whType);
      if (!home) continue;               // الفرع لسه مالوش مخزن من النوع ده

      const r = db.prepare(`
        UPDATE ${table} SET warehouse_id = ?
        WHERE branch_id = ?
          AND warehouse_id IS NOT NULL
          AND warehouse_id IN (SELECT id FROM warehouses WHERE branch_id <> ?)
      `).run(home.id, CUR, CUR);
      if (r.changes) {
        moved += r.changes;
        console.log(`[DB] Migration 149: ${r.changes} صف في ${table} رجعوا لمخزن الفرع ${CUR}`);
      }
    }
    if (moved) console.log(`[DB] ✅ Migration 149: ${moved} صنف كان مخفي بقى ظاهر`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 149 error (cross-branch warehouse):', e);
  }


  // ═══════════════════════════════════════════════════════════════════
  // Migration 150: دفعة صيانة ضاع منها ختم الفرع
  // ───────────────────────────────────────────────────────────────────
  // السبب: Migration 73 كان بيعيد بناء `repair_payments` **كل إقلاع**
  // وبيفقد عمود `branch_id`، فبيترجع بـ`DEFAULT 1` (اتصلح فوق). الدفعة
  // بتبقى فلوس **الإدارة** رغم إن التذكرة بتاعة الفرع → الإدارة تشوف
  // إيراد من غير تكلفة، والفرع يشوف تكلفة من غير إيراد.
  //
  // 🔑 **الدليل في المفتاح نفسه**: كل جهاز بيولّد مفاتيح من نطاق يملكه
  //    (M140)، فمفتاح الدفعة بيقول **الجهاز اللي أنشأها تابع لأنهي فرع**
  //    — ودي معلومة جوّه الصف مش محتاجة أي جهاز معيّن يقراها. عشان كده
  //    التصحيح ده بيشتغل على **أي جهاز**، وكله بيوصل لنفس القيمة فمفيش
  //    تعارض. (النسخة الأولى كانت بتصلّح من جهاز الفرع بس، فالإدارة كانت
  //    تفضل غلط لحد ما الفرع يفتح البرنامج.)
  //
  // ⚠️ **مابنساويش الدفعة بفرع التذكرة**: دفعة اتحصّلت في فرع تاني غير
  //    فرع التذكرة دي حالة مشروعة (الفلوس تدخل درج الفرع اللي حصّلها).
  //    المعيار هنا هو نطاق المفتاح — مش التذكرة.
  try {
    const cols = db.prepare('PRAGMA table_info(repair_payments)').all().map(c => c.name);
    if (cols.includes('branch_id')) {
      const curRow = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      const CUR = curRow ? Number(curRow.branch_id) || 1 : 1;
      const rows = db.prepare('SELECT id, branch_id FROM repair_payments').all();
      const fix = db.prepare('UPDATE repair_payments SET branch_id = ? WHERE id = ?');
      let fixed = 0;
      db.transaction(() => {
        for (const row of rows) {
          const owner = blockOwner(Math.floor(Number(row.id) / BRANCH_ID_BLOCK));
          // الفرع 1 بيفضل في المدى القديم [1, 10¹²) فمفتاحه مايدلّش على غيره
          if (!owner || owner === Number(row.branch_id)) continue;
          // حارس الملكية (M141) بيسمح بحالتين بس: الصف بتاع فرعي، أو انتقال
          // الختم من 1 لفرعي. أي غير كده الجهاز ده مش من حقه يصلّحه — يسيبه
          // للجهاز اللي يقدر (والتصحيح بيوصله بالمزامنة بعدين).
          const allowed = Number(row.branch_id) === CUR
                       || (Number(row.branch_id) === 1 && owner === CUR);
          if (!allowed) continue;
          fix.run(owner, row.id);
          fixed++;
        }
      })();
      if (fixed) console.log(`[DB] ✅ Migration 150: ${fixed} دفعة صيانة رجعت لفرعها`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 150 error (payment branch):', e);
  }


  // ═══════════════════════════════════════════════════════════════════
  // Migration 151: فرع عمل المستخدم — مين يقدر يدخل من أنهي جهاز
  // ───────────────────────────────────────────────────────────────────
  // `users` جدول **إدارة** بيتنسخ لكل الفروع بقصد، عشان الدخول يشتغل
  // أوفلاين عند الفرع (راجع `docs/multi-branch-table-classification.md`).
  // بس النسخ ده كان معناه إن **أي يوزر يدخل من أي جهاز**: كاشير الإدارة
  // يبان في شاشة دخول الفرع والعكس. النسخ لازم يفضل، اللي كان ناقص هو
  // **تحديد مكان العمل**.
  //
  // `work_branch_id`:  0 = كل الفروع (المالك/الإدارة)  ·  N = فرع محدد
  //
  // 🔑 الردم بيستخدم **نطاق مفتاح الصف**: كل جهاز بيولّد مفاتيح من نطاق
  //    يملكه (M140)، فمفتاح اليوزر بيقول اتعمل على جهاز أنهي فرع.
  //    بنقيّد **بس** اليوزرات اللي اتعملت على جهاز فرع (مش الإدارة) وغير
  //    أدمن — أي حد اتعمل على الإدارة بيفضل 0 عشان **محدش يتقفل بره**
  //    بالغلط في محل شغّال. الأدمن يضيّق اللي عايزه من صفحة المستخدمين.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const ucols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
    if (!ucols.includes('work_branch_id')) {
      db.exec('ALTER TABLE users ADD COLUMN work_branch_id INTEGER NOT NULL DEFAULT 0');
      const rows = db.prepare("SELECT id, role FROM users").all();
      const upd = db.prepare('UPDATE users SET work_branch_id = ? WHERE id = ?');
      let scoped = 0;
      db.transaction(() => {
        for (const u of rows) {
          if (u.role === 'admin') continue;                     // الإدارة بتشتغل في كل مكان
          const owner = blockOwner(Math.floor(Number(u.id) / BRANCH_ID_BLOCK));
          if (!owner || owner === 1) continue;                  // اتعمل على الإدارة → سيبه مفتوح
          upd.run(owner, u.id);
          scoped++;
        }
      })();
      console.log(`[DB] ✅ Migration 151: users.work_branch_id ready (${scoped} مستخدم اتقيّد بفرعه)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 151 error (user work branch):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 152: العمولة من المبلغ ولا زيادة عليه
  // ───────────────────────────────────────────────────────────────────
  // كان فيه سياسة واحدة بس: العمولة **زيادة** على المبلغ (المحفظتين
  // بيتحركوا بالمبلغ كامل، والعمولة حركة كاش مستقلة). محلات كتير بتشتغل
  // بالعكس: العمولة **مخصومة من المبلغ** — الزبون يدفع 1000 ويوصله 990.
  //
  // العمود بيسجّل السياسة وقت العملية عشان السجل يفضل صادق لو الإعداد
  // اتغيّر بعدين. الحسابات القديمة كلها 0 = «زيادة» وهو السلوك اللي كانوا
  // شغالين بيه فعلاً، فالترحيل مابيغيّرش أي رصيد.
  //
  // ⚠️ إلغاء التحويل مابيتأثرش: بيعكس حركات المحافظ المسجّلة نفسها
  //    (`transfer_wallet_movements`) مش بيعيد حساب من المبلغ والعمولة.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const mtCols = db.prepare('PRAGMA table_info(money_transfers)').all().map(c => c.name);
    if (mtCols.length && !mtCols.includes('commission_included')) {
      db.exec('ALTER TABLE money_transfers ADD COLUMN commission_included INTEGER NOT NULL DEFAULT 0');
      console.log('[DB] ✅ Migration 152: money_transfers.commission_included ready');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 152 error (commission included):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 153: مورد قطعة الغيار — **للعلم بس**
  // ───────────────────────────────────────────────────────────────────
  // مودال إضافة القطعة ماكانش فيه مورد خالص، فالمستخدم بيضيف قطعة
  // ومش عارف بعد شهر جابها منين.
  //
  // ⚠️ العمود ده **بيانات مرجعية مش محاسبة**: إضافة القطعة من المخزن
  //    مابتحركش فلوس (حركة نوعها `initial` من غير خزينة ولا دين)، وده
  //    مقصود. المورد الحقيقي بتاع أي **شراء** بيتسجّل زي ما هو على
  //    `repair_parts_movements.supplier_id` مع `supplier_transactions`
  //    (Migration 63) — القطعة ممكن تتشترى من موردين مختلفين، والعمود
  //    ده بيقول «بنجيبها من مين عادةً» بس.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rpCols = db.prepare('PRAGMA table_info(repair_parts)').all().map(c => c.name);
    if (rpCols.length && !rpCols.includes('supplier_id')) {
      db.exec('ALTER TABLE repair_parts ADD COLUMN supplier_id INTEGER');
      console.log('[DB] ✅ Migration 153: repair_parts.supplier_id ready');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 153 error (repair part supplier):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 154: اسم مستلم الجهاز في تذكرة الصيانة
  // ───────────────────────────────────────────────────────────────────
  // خانة «اسم المستلم» في فورم الاستلام — يختار من الموظفين أو يكتب أي
  // اسم حر. مختلفة عن `created_by` (حساب البرنامج اللي سجّل التذكرة):
  // الكاشير ممكن يسجّل والجهاز استلمه فني أو حد تاني خالص.
  // نص للعلم بس — مش مربوط بعمولات ولا حسابات.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols = db.prepare('PRAGMA table_info(repair_tickets)').all().map(c => c.name);
    if (rtCols.length && !rtCols.includes('received_by')) {
      db.exec('ALTER TABLE repair_tickets ADD COLUMN received_by TEXT');
      console.log('[DB] ✅ Migration 154: repair_tickets.received_by ready');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 154 error (ticket receiver name):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 155: باركود قطع الغيار بقى فريد **لكل فرع** (كان عاماً)
  // ───────────────────────────────────────────────────────────────────
  // نفس عيلة حادثة المخازن المزدوجة: قيد UNIQUE عام على جدول متزامن =
  // صف وارد من فرع تاني بنفس القيمة بيترفض **بصمت** والعدّاد بيتقدم فيضيع.
  // فرعين مخزّنين نفس القطعة بنفس الباركود (نفس المنتج — طبيعي جداً) →
  // قطعة الفرع التاني عمرها ما توصل للرئيسي. الإكسسوارات والأجهزة اتصلحوا
  // قبل كده (short_code متفرّع بالفرع) وقطع الغيار اتنست. القراءات مفلترة
  // بالفرع أصلاً فالتفريع مالوش أثر على الاستخدام اليومي.
  // القيد القديم أصرم من الجديد، فإعادة الإنشاء دايماً بتنجح على داتا قديمة.
  try {
    const idx = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_repair_parts_barcode'"
    ).get();
    if (idx && idx.sql && !/branch_id/.test(idx.sql)) {
      db.transaction(() => {
        db.exec('DROP INDEX idx_repair_parts_barcode');
        db.exec(
          'CREATE UNIQUE INDEX idx_repair_parts_barcode ON repair_parts(branch_id, barcode) WHERE barcode IS NOT NULL'
        );
      })();
      console.log('[DB] ✅ Migration 155: repair_parts barcode بقى فريد لكل فرع');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 155 error (repair parts barcode scope):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 156: صور مرفقة بتذكرة الصيانة
  // ───────────────────────────────────────────────────────────────────
  // صورة الجهاز عند الاستلام أو بطاقة صاحبه — مصفوفة data URLs مضغوطة
  // (نفس نمط installment_plans.documents): بتتزامن مع الداتابيز وبتشتغل
  // في وضع الشبكة من غير ملفات على الديسك. الضغط في الرندرر (≤1000px
  // JPEG 0.7) والراوت بيحرس الحجم والعدد.
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols = db.prepare('PRAGMA table_info(repair_tickets)').all().map(c => c.name);
    if (rtCols.length && !rtCols.includes('attachments')) {
      db.exec('ALTER TABLE repair_tickets ADD COLUMN attachments TEXT');
      console.log('[DB] ✅ Migration 156: repair_tickets.attachments ready');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 156 error (ticket attachments):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 157: نوع شراكة «تحويلات فقط» — توسيع CHECK بتاع partnership_type
  // ───────────────────────────────────────────────────────────────────
  // النوع لابل عرض بس (الاستحقاق بالنسبة من M84)، بس كارت «تحويلات فقط»
  // في مودال الشريك محتاج يتخزن والـCHECK القديم بيرفض القيمة. SQLite
  // مابتعدلش CHECK فلازم إعادة بناء — بس **ديناميكية** مش بقايمة أعمدة
  // مكتوبة بإيد زي M78: أي عمود ضافته migration لاحقة (زي
  // profit_share_transfers من M84) كان هيضيع، وكذلك triggers صندوق
  // الصادر (M142) اللي DROP TABLE بيشيلها بالصمت — فبنلقط SQL بتاع
  // الفهارس والـtriggers قبل الحذف ونرجّعه بالحرف جوه نفس الـtransaction.
  try {
    const pTbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='partners'").get();
    if (pTbl && pTbl.sql && /partnership_type[^,]*CHECK/i.test(pTbl.sql) && !pTbl.sql.includes("'transfers'")) {
      console.log("[DB] Migration 157: توسيع partners.partnership_type للسماح بـ'transfers'...");
      const deps = db.prepare(
        "SELECT sql FROM sqlite_master WHERE tbl_name='partners' AND type IN ('index','trigger') AND sql IS NOT NULL"
      ).all();
      const cols = db.prepare('PRAGMA table_info(partners)').all().map(c => `"${c.name}"`).join(', ');
      // ⚠️ جدول عدّى على RENAME TO (زي M78 عند كل العملاء القدام) بيتخزن في
      //    sqlite_master بالاسم **مقتبس**: `CREATE TABLE "partners" (` —
      //    و`\b` بعد علامة التنصيص مابيطابقش (حدود الكلمات بين رمزين مش حروف).
      //    ده وقّع الترقية عند العملاء رغم نجاحها على قاعدة الفحص المبنية من
      //    السكيما الأساسية (اسم من غير تنصيص). فالمطابقة بتغطي الشكلين
      //    وأشكال الاقتباس التانية، من غير \b.
      const newSql = pTbl.sql
        .replace(/^CREATE TABLE\s+(?:"partners"|\[partners\]|`partners`|partners)/i, 'CREATE TABLE partners_new157')
        .replace(/('repairs'\s*,\s*'all')/, "$1,'transfers'");
      // لو نص الـCHECK مش بالشكل المتوقع نفضّل نفشل صريح على ما نبني جدول ناقص
      if (!newSql.includes("'transfers'") || !newSql.startsWith('CREATE TABLE partners_new157')) {
        throw new Error('partners CREATE sql بشكل غير متوقع — التوسيع اتلغى: ' + pTbl.sql.slice(0, 120));
      }

      db.exec('PRAGMA foreign_keys = OFF');
      db.transaction(() => {
        db.exec(newSql);
        db.exec(`INSERT INTO partners_new157 (${cols}) SELECT ${cols} FROM partners`);
        db.exec('DROP TABLE partners');
        db.exec('ALTER TABLE partners_new157 RENAME TO partners');
        for (const d of deps) db.exec(d.sql);
      })();
      db.exec('PRAGMA foreign_keys = ON');
      console.log("[DB] ✅ Migration 157: partnership_type بقى يقبل 'transfers'");
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 157 error (partnership_type transfers):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 158: رقم فاتورة المرتجع — محفوظ على البيعة
  // ═══════════════════════════════════════════════════════════════════
  // 🔴 المرتجع كان بلا رقم يتقال للعميل أو يتطبع. عدّاد `RET-` موجود من
  //    الأول في `invoice_counters`، بس الرقم كان بيتولّد في راوت
  //    `return-invoice` **بس** وبيتخزّن في `return_request_keys` (جدول منع
  //    التكرار) — مافيش عمود ليه على `sales` خالص. والمسار القديم
  //    (`return-sale`) ماكانش بيولّد رقم أصلاً. النتيجة: تقرير الفواتير كان
  //    بيلفّق رقم عرض (`SAL-` → `RET-`) مش موجود في القاعدة، وأول ما حد
  //    يدوس «عرض» أو «طباعة» بيجيله 404.
  //
  // الترقيم الرجعي: المرتجعات القديمة بتاخد أرقامها بترتيب **تاريخ
  // الإرجاع** — أقرب حاجة للحقيقة، وأحسن من خانة فاضية على كل صف قديم.
  try {
    const cols = db.prepare('PRAGMA table_info(sales)').all().map(c => c.name);
    if (!cols.includes('return_invoice_number')) {
      db.exec('ALTER TABLE sales ADD COLUMN return_invoice_number TEXT');
      console.log('[DB] Migration 158: sales.return_invoice_number added');
    }

    // فهرس للبحث برقم المرتجع — جزئي عشان مايكبرش على الصفوف الفاضية
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_return_invoice
             ON sales(return_invoice_number) WHERE return_invoice_number IS NOT NULL`);

    // ── الترقيم الرجعي ────────────────────────────────────────────
    // ⚠️ **صفوف الفرع ده بس**: حارس الملكية (M141) بيرفض تعديل صف فرع تاني،
    //    والعدّاد نفسه مقيّد بالفرع — فكل جهاز بيرقّم اللي يخصه بعدّاده هو.
    const bid = (() => {
      try { const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get(); return (r && r.branch_id) || 1; }
      catch (_) { return 1; }
    })();

    const pending = db.prepare(`
      SELECT id FROM sales
      WHERE status = 'returned' AND return_invoice_number IS NULL
        AND COALESCE(branch_id, 1) = ?
      ORDER BY COALESCE(returned_at, created_at), id
    `).all(bid);

    if (pending.length) {
      const counter = db.prepare(
        "SELECT last_number, prefix, padding FROM invoice_counters WHERE branch_id = ? AND type = 'return'"
      ).get(bid);
      if (counter) {
        const setNum = db.prepare('UPDATE sales SET return_invoice_number = ? WHERE id = ?');
        let n = counter.last_number || 0;
        db.transaction(() => {
          for (const row of pending) {
            n += 1;
            setNum.run(`${counter.prefix}${String(n).padStart(counter.padding, '0')}`, row.id);
          }
          db.prepare(
            "UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'return'"
          ).run(n, bid);
        })();
        console.log(`[DB] Migration 158: ${pending.length} مرتجع قديم اتّرقّم (لغاية ${counter.prefix}${String(n).padStart(counter.padding, '0')})`);
      } else {
        console.warn('[DB] Migration 158: مافيش عدّاد مرتجعات للفرع', bid, '— الترقيم الرجعي اتأجّل');
      }
    }
    console.log('[DB] ✅ Migration 158: return invoice numbers ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 158 error (return invoice number):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // Migration 159: البيع للمورد من نقطة البيع
  // ───────────────────────────────────────────────────────────────
  // المحل بيبيع للمورد زي ما بيشتري منه (أجهزة تريد-إن أو فايض)، والمطلوب
  // إن البيعة الآجلة **تخصم من اللي إحنا مدينين له** بدل ما تعمل دين جديد.
  //
  // 🔴 **العمود اسمه `buyer_supplier_id` مش `supplier_id`** لأن
  //    `accessory_movements.supplier_id` موجود من زمان بمعنى **عكسي تماماً**
  //    («اشترينا منه»)، وفيه 12 استعلام بيربطه بجدول الموردين لتقارير
  //    المشتريات. لو حمّلناه المعنى التاني كانت مبيعاتنا للمورد هتتحسب
  //    مشتريات منه.
  //
  // و`client_id` بيفضل NULL في البيعة دي — وده مقصود: `clientBalanceSQL`
  // بيجمع على `client_id`، فالبيعة **مابتدخلش ذمم العملاء** تلقائياً من
  // غير ما نلمس الاستعلام. والاسم بيتكتب في `customer_name` زي ما هو
  // فالفواتير والإيصالات والتقارير بتشتغل من غير أي تعديل.
  try {
    const posSupplierCols = [
      ['sales', 'buyer_supplier_id'],
      ['accessory_movements', 'buyer_supplier_id'],
      ['repair_parts_pos_sales', 'buyer_supplier_id'],
      // ℹ️ التحويلات المالية **مش** في نقطة البيع — اتنقلت لقسم مستقل
      //    (pos.html: «transfer panel moved to standalone Transfers section»)،
      //    فمالهاش مسار بيع للمورد ومحطّيناش لها عمود.
    ];
    for (const [table, col] of posSupplierCols) {
      const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table);
      if (!exists) continue;
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes(col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} INTEGER`);
        console.log(`[DB] Migration 159: ${table}.${col} added`);
      }
      db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_buyer_supplier ON ${table}(${col}) WHERE ${col} IS NOT NULL`);
    }

    // ── توسيع CHECK بتاع supplier_transactions.type ──────────────
    // نفس أسلوب Migration 122 بالظبط (إعادة بناء الجدول) — SQLite
    // مابتعدّلش CHECK بـALTER.
    const stSql = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='supplier_transactions'`).get();
    if (stSql && stSql.sql && !stSql.sql.includes("'sale'")) {
      console.log('[DB] Migration 159: توسيع supplier_transactions.type لـsale/sale_return...');
      db.exec(`
        CREATE TABLE IF NOT EXISTS supplier_transactions_m159(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('purchase','payment','opening_balance','adjustment','return','receipt','sale','sale_return')),
          amount REAL NOT NULL DEFAULT 0,
          balance_before REAL DEFAULT 0,
          balance_after REAL DEFAULT 0,
          reference_type TEXT,
          reference_id INTEGER,
          payment_method TEXT DEFAULT 'cash',
          notes TEXT,
          created_by TEXT DEFAULT 'system',
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          -- 🔴 عمود branch_id **لازم** يفضل في إعادة البناء. Migration 136 بتضيفه
          --    لـ61 جدول، وM141 بيعمل عليه ختم الملكية وحارس التعديل والحذف.
          --    أول نسخة من الترقية دي نسيته، فالجدول خرج من إعادة البناء:
          --      · بلا عمود فرع → كل صفوف دفتر الموردين فقدت فرعها
          --      · وبلا الحرّاس التلاتة (بيروحوا مع الجدول القديم في DROP)
          --    يعني على تثبيت متعدد الفروع: فرع يقدر يعدّل ويمسح دفتر فرع
          --    تاني، والصفوف الجديدة مش بتتختم بفرعها.
          --    (Migration 162 بتصلّح القواعد اللي اتضربت في 4.0.4/4.0.5.)
          branch_id INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY(supplier_id) REFERENCES suppliers(id)
        )
      `);
      db.exec(`
        INSERT INTO supplier_transactions_m159
          (id, supplier_id, type, amount, balance_before, balance_after, reference_type,
           reference_id, payment_method, notes, created_by, created_at, branch_id)
        SELECT id, supplier_id, type, amount, balance_before, balance_after, reference_type,
               reference_id, payment_method, notes, created_by, created_at,
               COALESCE(branch_id, 1)
        FROM supplier_transactions
      `);
      db.exec(`DROP TABLE supplier_transactions`);
      db.exec(`ALTER TABLE supplier_transactions_m159 RENAME TO supplier_transactions`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_supplier_transactions_supplier ON supplier_transactions(supplier_id)`);
      // 🔴 وفهرس الفرع كمان: بيتمسح مع الجدول القديم، وaddBranchColumn
      //    بتعمله مع العمود بس — فمن غيره التثبيت الجديد بيخرج ناقصه.
      db.exec(`CREATE INDEX IF NOT EXISTS idx_supplier_transactions_branch ON supplier_transactions(branch_id)`);
      console.log('[DB] ✅ Migration 159: supplier_transactions بقى يقبل sale/sale_return');
    }
    console.log('[DB] ✅ Migration 159: POS supplier sales ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 159 error (POS supplier sales):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // Migration 160: نتيجة الصيانة — حقل مستقل عن الحالة
  // ───────────────────────────────────────────────────────────────
  // رسالة الواتساب فيها متغير {repair_result}، وكان **مشتق من الحالة**:
  //   ملغي/مسترد → «لم يتم التصليح» · جاهز/متسلم → «تم التصليح»
  //
  // 🔴 والاشتقاق ده بيكدب في حالة شائعة: جهاز اتفحص وماتصلحش والعميل
  //    استلمه زي ما هو. الحالة `delivered` — فالرسالة بتقول للعميل
  //    «تم التصليح» وهو ماسك جهاز عطلان. الحالة بتقول **فين** التذكرة،
  //    مش **إيه** اللي حصل للجهاز؛ دول معلومتين مختلفتين.
  //
  // القيم: 'repaired' | 'not_repaired' | NULL.
  // 🔑 NULL = «تلقائي» — بيرجع للاشتقاق القديم. فكل التذاكر القديمة
  //    (والمستخدمين اللي مش هيلمسوا الحقل) بيفضلوا شغالين زي ما هم.
  try {
    const rtCols = db.prepare(`PRAGMA table_info(repair_tickets)`).all().map(c => c.name);
    if (!rtCols.includes('repair_result')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN repair_result TEXT`);
      console.log('[DB] Migration 160: repair_tickets.repair_result added');
    }
    console.log('[DB] ✅ Migration 160: repair result ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 160 error (repair result):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // Migration 161: فئة سادسة للشركاء — «إيرادات أخرى»
  // ───────────────────────────────────────────────────────────────
  // 🔴 الإيراد الخارجي (إيداعات الخزنة المعلَّمة إيراد/ربح) كان داخل في
  //    **مجمل الربح** في تقرير الأرباح والخسائر و**مش داخل خالص** في
  //    تقرير الشركاء. النتيجة: نفس الفترة بتدّي رقمين مختلفين، والفرق
  //    بيتنقل بحاله لصافي الربح فالشركاء بياخدوا نسبة من قاعدة أقل.
  //
  //    (مقيس على قاعدة عميل: أغسطس 2026 → فرق 6,235.00 مفسَّر بالكامل
  //     بالبند ده، وباقي البنود متطابقة للقرش.)
  //
  // النسبة **مستقلة** عن باقي الفئات: الإيراد ده مش بيع بضاعة، فمينفعش
  // ياخد نسبة الأجهزة أو الإكسسوار. والافتراضي صفر — يعني مفيش شريك
  // بياخد منه حاجة لحد ما صاحب المحل يحدد النسب بنفسه.
  try {
    const pCols = db.prepare(`PRAGMA table_info(partners)`).all().map(c => c.name);
    if (!pCols.includes('profit_share_other')) {
      db.exec(`ALTER TABLE partners ADD COLUMN profit_share_other REAL NOT NULL DEFAULT 0`);
      console.log('[DB] Migration 161: partners.profit_share_other added');
    }
    console.log('[DB] ✅ Migration 161: other-revenue partner share ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 161 error (partner other share):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // Migration 162: إصلاح ما أفسدته Migration 159 في supplier_transactions
  // ───────────────────────────────────────────────────────────────
  // 🔴 إعادة بناء الجدول في M159 خرجت **بلا `branch_id`** وبلا حرّاس
  //    الملكية التلاتة (الـtriggers بتتمسح مع الجدول القديم في DROP).
  //    القواعد اللي اشتغل عليها بيلد 4.0.4/4.0.5 محتاجة إصلاح:
  //      · العمود يرجع، والصفوف تتنسب لفرع **المورد** بتاعها — ده أصدق
  //        مصدر متاح: قيد الدفتر بيخص المورد، والمورد بيخص فرع.
  //      · والحرّاس يترجعوا (نفس تعريف M141 بالحرف).
  //
  //    الترقية آمنة للتكرار: بتتخطى لو العمود موجود والحرّاس موجودين.
  try {
    // العمود نفسه بترجّعه M136 فوق (بـ`DEFAULT 1`) — اللي فاضل هو **النسبة**:
    // كل قيد يرجع لفرع مورده. بنعتمد على علامة الكشف اللي اتحطّت قبل 136،
    // لأن الفرق بين «صف اتضرب» و«صف فرع 1 شرعي عند مورد فرع 2» مش ظاهر
    // من الداتا: فرع 1 فعلاً بيقدر يشتري من مورد فرع تاني.
    const stCols = db.prepare("PRAGMA table_info(supplier_transactions)").all().map(c => c.name);
    if (!stCols.includes('branch_id')) {
      db.exec('ALTER TABLE supplier_transactions ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1');
    }
    const needsRepair = db.prepare(
      "SELECT value FROM settings WHERE key = 'migration_162_repair_needed'"
    ).get();
    if (needsRepair && String(needsRepair.value) === '1') {
      const fixed = db.prepare(`
        UPDATE supplier_transactions
           SET branch_id = COALESCE(
                 (SELECT s.branch_id FROM suppliers s WHERE s.id = supplier_transactions.supplier_id), 1)
      `).run().changes;
      db.prepare("DELETE FROM settings WHERE key = 'migration_162_repair_needed'").run();
      console.log(`[DB] Migration 162: ${fixed} صف في دفتر الموردين اترجع لفرع مورده`);
    }

    // والحرّاس — نفس تعريف Migration 141
    const CUR162 = "(SELECT branch_id FROM sync_control WHERE id = 1)";
    const APPLYING162 = "(SELECT applying FROM sync_control WHERE id = 1)";
    const EXC162 = `AND NOT (OLD.branch_id = 1 AND NEW.branch_id = ${CUR162})`;
    const have = new Set(db.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_branch_%_supplier_transactions'"
    ).all().map(r => r.name));

    if (!have.has('trg_branch_stamp_supplier_transactions')) {
      db.exec(`
        CREATE TRIGGER trg_branch_stamp_supplier_transactions AFTER INSERT ON supplier_transactions
        WHEN ${APPLYING162} = 0 AND NEW.branch_id = 1 AND ${CUR162} <> 1
        BEGIN
          UPDATE supplier_transactions SET branch_id = ${CUR162} WHERE rowid = NEW.rowid;
        END;
      `);
    }
    if (!have.has('trg_branch_guard_upd_supplier_transactions')) {
      db.exec(`
        CREATE TRIGGER trg_branch_guard_upd_supplier_transactions BEFORE UPDATE ON supplier_transactions
        WHEN ${APPLYING162} = 0 AND OLD.branch_id <> ${CUR162} ${EXC162}
        BEGIN
          SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
        END;
      `);
    }
    if (!have.has('trg_branch_guard_del_supplier_transactions')) {
      db.exec(`
        CREATE TRIGGER trg_branch_guard_del_supplier_transactions BEFORE DELETE ON supplier_transactions
        WHEN ${APPLYING162} = 0 AND OLD.branch_id <> ${CUR162}
        BEGIN
          SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
        END;
      `);
    }
    // والفهرس كمان: بيروح مع الجدول في DROP، وaddBranchColumn بتعمله
    // **مع العمود بس** — فلما M136 تلاقي العمود موجود مابتوصلش للفهرس.
    db.exec('CREATE INDEX IF NOT EXISTS idx_supplier_transactions_branch ON supplier_transactions(branch_id)');
    console.log('[DB] ✅ Migration 162: supplier_transactions ownership restored');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 162 error (supplier_transactions ownership):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // 🧾 Migration 163: ضريبة القيمة المضافة على المبيعات (اختيارية)
  // ───────────────────────────────────────────────────────────────
  // `vat_amount` مبلغ الضريبة **الداخل ضمن** سعر البيع المخزّن
  // (sell_price / total_price شاملين الضريبة) — عشان كل معادلات «المستحق
  // على العميل» والمرتجع والأقساط والدرج تفضل صح من غير لمسة، والإيراد
  // والربح بيطرحوها في مكان واحد (`stats.EXPR`). `vat_rate` النسبة وقت البيع.
  // ═══════════════════════════════════════════════════════════════
  try {
    const addVatCols = (table) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes('vat_amount')) db.prepare(`ALTER TABLE ${table} ADD COLUMN vat_amount REAL NOT NULL DEFAULT 0`).run();
      if (!cols.includes('vat_rate')) db.prepare(`ALTER TABLE ${table} ADD COLUMN vat_rate REAL NOT NULL DEFAULT 0`).run();
    };
    addVatCols('sales');
    addVatCols('accessory_movements');
    addVatCols('repair_parts_pos_sales');
    console.log('[DB] ✅ Migration 163: VAT columns ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 163 error (VAT columns):', e);
  }

  // ═══════════════════════════════════════════════════════════════
  // ⏰ Migration 165: مواعيد الحضور والانصراف وخصم التأخير (db/lateness.js)
  //    على الموظف: shift_start/shift_end + late_grace_minutes + late_deduct_mode/value
  //    على الحضور: late_minutes + late_deduction_id (الخصم اللي اتعمل تلقائيًا)
  // ═══════════════════════════════════════════════════════════════
  try {
    const addCol165 = (table, col, ddl) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes(col)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run();
    };
    addCol165('employees', 'shift_start', 'shift_start TEXT');
    addCol165('employees', 'shift_end', 'shift_end TEXT');
    addCol165('employees', 'late_grace_minutes', 'late_grace_minutes INTEGER NOT NULL DEFAULT 0');
    addCol165('employees', 'late_deduct_mode', "late_deduct_mode TEXT NOT NULL DEFAULT 'none'");
    addCol165('employees', 'late_deduct_value', 'late_deduct_value REAL NOT NULL DEFAULT 0');
    addCol165('employee_attendance', 'late_minutes', 'late_minutes INTEGER NOT NULL DEFAULT 0');
    addCol165('employee_attendance', 'late_deduction_id', 'late_deduction_id INTEGER');
    console.log('[DB] ✅ Migration 165: employee shift & lateness columns ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 165 error (employee shifts):', e);
  }

  // ═════════════════════════════════════════════
  // 📒 Migration 166: تسوية دفتر المورد بالرصيد المخزّن
  // ═════════════════════════════════════════════
  // صفحة الموردين والحسابات العامة بيقروا **المشتق** من `supplier_transactions`
  // (`stats.supplierBalanceSQL`)، والرصيد المخزّن `suppliers.balance` هو اللي كل
  // الراوتات بتحدّثه ذرّيًا مع الحركة. اتضح في قاعدة عميل (2026-09-07) إن الدفتر
  // ممكن يفترق عن المخزّن بحركات مالهاش قيد: عكس حذف توريد placeholder قديم
  // (بيزحزح المخزّن بلا قيد)، وتسوية يدوية من المستخدم بقبض تعويضي. النتيجة رصيد
  // مورد صفر في المخزّن و207,000 في القائمة. المخزّن هو اللي المستخدم شايفه في كشف
  // الحساب وعمل عليه تسوياته، فبنقفل الفرق بقيد `adjustment` واحد لكل مورد مختلف
  // (idempotent: الفرق بعدها صفر، والقيد بيتعلّم created_by='migration').
  // ⚠️ لازم بعد تصحيح إشارة «قبض» في supplierBalanceSQL وبعد M133/M164 — وإلا هتتكتب
  //    تسويات لفروق كانت هتتصلح لوحدها.
  try {
    const stxCols166 = db.prepare(`PRAGMA table_info(supplier_transactions)`).all().map(c => c.name);
    if (stxCols166.includes('type') && !db.prepare("SELECT value FROM settings WHERE key = 'migration_166_supplier_ledger_reconciled'").get()) {
      const stats166 = require('./stats');
      const drift = db.prepare(`
        SELECT s.id, s.branch_id, ROUND(COALESCE(s.balance, 0), 2) AS stored, ROUND(${stats166.supplierBalanceSQL('s')}, 2) AS derived
        FROM suppliers s
      `).all().filter(r => Math.abs((r.stored || 0) - (r.derived || 0)) > 0.01);
      const ins = db.prepare(`INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, notes, created_by
        ${stxCols166.includes('branch_id') ? ', branch_id' : ''})
        VALUES (?, 'adjustment', ?, ?, ?, 'reconcile', ?, 'migration'${stxCols166.includes('branch_id') ? ', ?' : ''})`);
      const tx166 = db.transaction(() => {
        for (const r of drift) {
          const delta = Math.round((r.stored - r.derived) * 100) / 100;
          const args = [r.id, delta, r.derived, r.stored, `تسوية تلقائية (ترقية 166): مطابقة دفتر المورد بالرصيد المخزّن — فرق ${delta}`];
          if (stxCols166.includes('branch_id')) args.push(r.branch_id || 1);
          ins.run(...args);
        }
      });
      tx166();
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_166_supplier_ledger_reconciled', ?)").run(String(drift.length));
      console.log(`[DB] ✅ Migration 166: supplier ledger reconciled — ${drift.length} adjustment row(s)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 166 error (supplier ledger reconcile):', e);
  }

  // ═════════════════════════════════════════════
  // 🔤 Migration 167: فك الترميز المتراكم (&amp;amp; …) في الأعمدة النصية
  // ═════════════════════════════════════════════
  // `sanitizeText` بتخزّن النص مرمّزًا (`&` → `&amp;`). لما صنف بيتعدّل من
  // الواجهة، القيمة المخزّنة بترجع للسيرفر وكانت بتترمّز **تاني** مع كل حفظ،
  // فاتراكم: قاعدة عميل (2026-09-09) فيها `repair_parts.category = 'VOL&amp;amp;POWER'`
  // والأصل `VOL&POWER`. المصدر اتسدّ (sanitizeText بقت idempotent في db/context.js)،
  // ودي بتصلّح اللي اتراكم: كل `&amp;` قبل كيان معروف بتتقلّص لحد ما القيمة تثبت
  // على الترميز الفردي اللي sanitizeText بتخزّنه. idempotent: بعد الإصلاح مفيش
  // `&amp;amp;` ولا `&amp;lt;` … فالتشغيل التاني بيلاقي صفر صفوف.
  try {
    const TABLES167 = ['accessories', 'repair_parts', 'devices', 'clients', 'suppliers'];
    const doubleRe = /&amp;(amp|lt|gt|quot|apos|#39|#x27|#x2f|#47);/gi;
    const collapse = (v) => {
      let s = String(v), prev;
      do { prev = s; s = s.replace(doubleRe, '&$1;'); } while (s !== prev);
      return s;
    };
    let fixed167 = 0;
    const tx167 = db.transaction(() => {
      for (const table of TABLES167) {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(table)) continue;
        const textCols = db.prepare(`PRAGMA table_info(${table})`).all()
          .filter(c => /TEXT|CHAR|CLOB/i.test(c.type || '') && !/_at$/.test(c.name))
          .map(c => c.name);
        for (const col of textCols) {
          const rows = db.prepare(`SELECT rowid AS rid, "${col}" AS v FROM ${table} WHERE "${col}" LIKE '%&amp;%'`).all();
          if (!rows.length) continue;
          const upd = db.prepare(`UPDATE ${table} SET "${col}" = ? WHERE rowid = ?`);
          for (const r of rows) {
            const clean = collapse(r.v);
            if (clean !== r.v) { upd.run(clean, r.rid); fixed167++; }
          }
        }
      }
    });
    tx167();
    if (fixed167 > 0) {
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_167_html_entities_fixed', ?)").run(String(fixed167));
    }
    console.log(`[DB] ✅ Migration 167: ${fixed167} قيمة نصية اتصلح فيها الترميز المتراكم`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 167 error (html entity collapse):', e);
  }

  // ═════════════════════════════════════════════
  // 🧾 Migration 168: استرجاع تواريخ دفعات الصيانة اللي Migration 76 لفّتها
  // ═════════════════════════════════════════════
  // الحارس القديم في Migration 76 كان بيلف أعمدة `repair_payments` كل إقلاع
  // (الشرح فوق عند الترقية نفسها)، فـ`created_at` بقت '1' أو '2026' و`created_by`
  // و`note` بقوا 'cash' و`wallet_id` بقى 2026. الطابع الأصلي مش موجود في الصف،
  // لكنه متسجّل في أماكن تانية بنفس القاعدة — بالترتيب من الأدق للأعم:
  //   1. `audit_log` (REPAIR_PAYMENT_ADDED فيه payment_id) → طابع + مستخدم.
  //   2. `repair_invoices.payment_summary_json` (نسخة من الدفعات وقت الفاتورة).
  //   3. `repair_events` (payment / payment_refund — المبلغ في النص).
  //   4. التذكرة نفسها: العربون = وقت الاستلام، غيره = وقت التسليم.
  // idempotent: بتلمس بس الصفوف اللي `created_at` فيها مش تاريخ، وبعد الإصلاح
  // مفيش صف زي كده. اللي مالوش أي مصدر (دفعة لتذكرة مش موجودة) بيتساب زي ما هو.
  try {
    const isTs168 = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
    const junk168 = v => v == null || v === '' || ['cash', 'mobile_wallet', 'bank'].includes(String(v));
    const bad168 = db.prepare(`
      SELECT rp.id, rp.ticket_id, rp.kind, rp.amount, rp.wallet_type, rp.wallet_id, rp.note, rp.created_by,
             rt.created_at AS t_created, rt.delivered_at AS t_delivered, rt.updated_at AS t_updated,
             rt.created_by AS t_by, rt.received_by AS t_recv
      FROM repair_payments rp
      LEFT JOIN repair_tickets rt ON rt.id = rp.ticket_id
      WHERE rp.created_at IS NULL OR rp.created_at NOT LIKE '____-__-__%'
      ORDER BY rp.ticket_id, rp.id
    `).all();
    const stats168 = { audit: 0, invoice: 0, event: 0, ticket: 0, orphan: 0 };
    if (bad168.length > 0) {
      const users168 = new Map(db.prepare('SELECT id, username FROM users').all().map(u => [String(u.id), u.username]));
      // (1) سجل التدقيق — مفتاحه رقم الدفعة نفسه
      const audit168 = new Map();
      for (const a of db.prepare("SELECT details, user_id, created_at FROM audit_log WHERE action = 'REPAIR_PAYMENT_ADDED'").all()) {
        try {
          const d = JSON.parse(a.details || '{}');
          if (d.payment_id != null && isTs168(a.created_at)) audit168.set(String(d.payment_id), { at: a.created_at, by: users168.get(String(a.user_id)) || null });
        } catch (_) { /* تفاصيل مش JSON */ }
      }
      // (2) ملخص الدفعات المحفوظ مع الفاتورة
      const inv168 = new Map();
      for (const inv of db.prepare("SELECT ticket_id, payment_summary_json FROM repair_invoices WHERE payment_summary_json LIKE '%created_at%'").all()) {
        try {
          const arr = JSON.parse(inv.payment_summary_json);
          if (!Array.isArray(arr)) continue;
          const list = inv168.get(String(inv.ticket_id)) || [];
          for (const x of arr) if (x && isTs168(x.created_at)) list.push({ amount: Number(x.amount), kind: x.kind || null, at: x.created_at, used: false });
          inv168.set(String(inv.ticket_id), list);
        } catch (_) { /* ملخص مش JSON */ }
      }
      // (3) أحداث الدفع على التذكرة — المبلغ مكتوب في النص
      const ev168 = new Map();
      for (const ev of db.prepare("SELECT ticket_id, event_type, note, created_at, created_by FROM repair_events WHERE event_type IN ('payment', 'payment_refund') AND created_at LIKE '____-__-__%' ORDER BY id").all()) {
        const m = String(ev.note || '').match(/(\d+(?:\.\d+)?)/);
        if (!m) continue;
        const list = ev168.get(String(ev.ticket_id)) || [];
        list.push({ amount: Number(m[1]), refund: ev.event_type === 'payment_refund', at: ev.created_at, by: ev.created_by, used: false });
        ev168.set(String(ev.ticket_id), list);
      }
      // (4ب) وقت استلام التذكرة من أحداثها — للدفعات اللي تذكرتها مش موجودة محلياً
      const received168 = new Map();
      for (const ev of db.prepare("SELECT ticket_id, MIN(created_at) AS at FROM repair_events WHERE event_type = 'received' AND created_at LIKE '____-__-__%' GROUP BY ticket_id").all()) received168.set(String(ev.ticket_id), ev.at);
      for (const sh of db.prepare("SELECT ticket_id, MIN(created_at) AS at FROM repair_status_history WHERE to_status = 'received' AND created_at LIKE '____-__-__%' GROUP BY ticket_id").all()) if (!received168.has(String(sh.ticket_id))) received168.set(String(sh.ticket_id), sh.at);
      const wallets168 = db.prepare('SELECT id, type, is_default FROM payment_wallets WHERE is_active = 1').all();
      const walletIds168 = new Set(wallets168.map(w => Number(w.id)));
      const defaultWallet168 = t => {
        const w = wallets168.find(x => x.type === t && Number(x.is_default) === 1) || wallets168.find(x => x.type === t);
        return w ? w.id : null;
      };
      const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
      const upd168 = db.prepare('UPDATE repair_payments SET created_at = ?, created_by = ?, note = ?, wallet_id = ? WHERE id = ?');
      const tx168 = db.transaction(() => {
        for (const r of bad168) {
          let at = null, by = null, src = null;
          const a = audit168.get(String(r.id));
          if (a) { at = a.at; by = a.by; src = 'audit'; }
          if (!at) {
            const list = inv168.get(String(r.ticket_id)) || [];
            let i = list.findIndex(x => !x.used && same(x.amount, r.amount) && x.kind === r.kind);
            if (i < 0) i = list.findIndex(x => !x.used && same(x.amount, r.amount));
            if (i >= 0) { list[i].used = true; at = list[i].at; src = 'invoice'; }
          }
          if (!at) {
            const list = ev168.get(String(r.ticket_id)) || [];
            const i = list.findIndex(x => !x.used && same(x.amount, r.amount) && x.refund === (r.kind === 'refund'));
            if (i >= 0) { list[i].used = true; at = list[i].at; by = list[i].by; src = 'event'; }
          }
          if (!at) {
            const t = r.kind === 'deposit' ? r.t_created : (r.t_delivered || r.t_updated || r.t_created);
            if (isTs168(t)) { at = t; src = 'ticket'; }
          }
          if (!at) {
            // صف التذكرة نفسه مش موجود (اتمسح أو لسه ماوصلش بالمزامنة) لكن حدث
            // الاستلام بتاعها موجود — العربون بيتسجل في نفس اللحظة.
            const t = received168.get(String(r.ticket_id));
            if (isTs168(t)) { at = t; src = 'ticket'; }
          }
          if (!at) { stats168.orphan++; continue; }
          const createdBy = !junk168(r.created_by) ? r.created_by : (by || r.t_recv || r.t_by || null);
          const note = !junk168(r.note) ? r.note : (r.kind === 'deposit' ? 'عربون عند الاستلام' : null);
          const walletId = walletIds168.has(Number(r.wallet_id)) ? r.wallet_id : defaultWallet168(r.wallet_type || 'cash');
          upd168.run(at, createdBy, note, walletId, r.id);
          stats168[src]++;
        }
      });
      // 🔒 الدفعات اللي جاية من فروع تانية بالمزامنة مملوكة ليهم، وحارس الملكية
      //    (M141) بيرفض تعديلها. نافذة الترقيات (`applying = 1`) مفتوحة هنا
      //    أصلاً (M135 بطّلت تصفّرها)، بس بنرفعه حوالين الكتابة دي ونرجّعه
      //    زي ما كان احتياطاً — لو حد قفل النافذة مؤقتاً قبلها زي بلوك المخازن.
      let prevApplying168 = 0;
      try { prevApplying168 = Number((db.prepare('SELECT applying FROM sync_control WHERE id = 1').get() || {}).applying) || 0; } catch (_) {}
      try { db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run(); } catch (_) {}
      try { tx168(); }
      finally { try { db.prepare('UPDATE sync_control SET applying = ? WHERE id = 1').run(prevApplying168); } catch (_) {} }
      const restored = stats168.audit + stats168.invoice + stats168.event + stats168.ticket;
      if (restored > 0) {
        db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_168_repair_payment_dates_restored', ?)").run(String(restored));
      }
      console.log(`[DB] ✅ Migration 168: ${restored} دفعة صيانة اترجّع تاريخها (تدقيق ${stats168.audit} · فاتورة ${stats168.invoice} · حدث ${stats168.event} · تذكرة ${stats168.ticket}) — من غير مصدر: ${stats168.orphan}`);
    } else {
      console.log('[DB] ✅ Migration 168: تواريخ دفعات الصيانة سليمة');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 168 error (repair payment dates restore):', e);
  }

  // ═════════════════════════════════════════════
  // ↩️ Migration 169: توحيد إشارة قيود «مرتجع/سداد» في دفتر المورد وإعادة المطابقة
  // ═════════════════════════════════════════════
  // مسارات المرتجع الستة (أجهزة/إكسسوارات/قطع صيانة) كانت بتكتب قيد `return`
  // بـ`-amount`، وسداد التوريد السريع لقطع الصيانة كان بيكتب `payment` بـ`-paid`.
  // `stats.supplierBalanceSQL` بتخصم النوعين دول (`-amount`)، فالسالب بيتعكس:
  // المرتجع بيزوّد المستحق للمورد بدل ما يخصمه. عميل 2026-09-13: مورد مخزّنه
  // 5,025 وقائمة الموردين بتقول 10,925 (مرتجع 2,950 معكوس)، وتاني مخزّنه 0
  // والقائمة 800 (مرتجع 400 معكوس). كشف الحساب بيقرا المخزّن فكان صح.
  // الإصلاح: (١) الصيغة بقت `-ABS(amount)` والكتابات بقت موجبة، (٢) هنا بنطبّع
  // القيود القديمة، (٣) ونعيد المطابقة: ترقية 166 كانت كتبت تسوية بالفرق
  // **المحسوب بالصيغة الغلط** — فبنصحّح قيدها بدل ما نكتب قيد جديد جنبه
  // (لو صفّى صفر بيتشال)، ولو مورد ملوش قيد 166 بنكتب واحد جديد.
  // idempotent: علامة في settings + بعد التشغيل الفرق صفر فمفيش حاجة تتكرر.
  // ⚠️ لازم بعد M166 (بتشتغل بالصيغة الجديدة لو لسه ما اشتغلتش، فبتطلع مطابقة أصلاً).
  try {
    const stxCols169 = db.prepare(`PRAGMA table_info(supplier_transactions)`).all().map(c => c.name);
    if (stxCols169.includes('type') && !db.prepare("SELECT value FROM settings WHERE key = 'migration_169_supplier_ledger_signs'").get()) {
      const stats169 = require('./stats');
      const hasBranch169 = stxCols169.includes('branch_id');
      const driftSQL169 = `
        SELECT s.id, s.branch_id, ROUND(COALESCE(s.balance, 0), 2) AS stored, ROUND(${stats169.supplierBalanceSQL('s')}, 2) AS derived
        FROM suppliers s`;
      const findRecon = db.prepare(`SELECT id, amount FROM supplier_transactions
        WHERE supplier_id = ? AND type = 'adjustment' AND reference_type = 'reconcile' AND COALESCE(created_by, '') = 'migration'
        ORDER BY id DESC LIMIT 1`);
      const updRecon = db.prepare(`UPDATE supplier_transactions SET amount = ?, balance_before = ?, balance_after = ?, notes = ? WHERE id = ?`);
      const delRecon = db.prepare(`DELETE FROM supplier_transactions WHERE id = ?`);
      const insRecon = db.prepare(`INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, notes, created_by
        ${hasBranch169 ? ', branch_id' : ''})
        VALUES (?, 'adjustment', ?, ?, ?, 'reconcile', ?, 'migration'${hasBranch169 ? ', ?' : ''})`);
      const tx169 = db.transaction(() => {
        const flipped = db.prepare(`UPDATE supplier_transactions SET amount = ABS(amount) WHERE type IN ('return', 'payment') AND amount < 0`).run().changes;
        const drift = db.prepare(driftSQL169).all().filter(r => Math.abs((r.stored || 0) - (r.derived || 0)) > 0.01);
        let updated = 0, removed = 0, inserted = 0;
        for (const r of drift) {
          const delta = Math.round((r.stored - r.derived) * 100) / 100;
          const prev = findRecon.get(r.id);
          if (prev) {
            const amt = Math.round((Number(prev.amount || 0) + delta) * 100) / 100;
            if (Math.abs(amt) < 0.005) { delRecon.run(prev.id); removed++; }
            else {
              updRecon.run(amt, Math.round((r.stored - amt) * 100) / 100, r.stored,
                `تسوية تلقائية (ترقية 166، اتصحّحت في ترقية 169 بعد توحيد إشارة المرتجع/السداد): مطابقة دفتر المورد بالرصيد المخزّن — فرق ${amt}`, prev.id);
              updated++;
            }
          } else {
            const args = [r.id, delta, r.derived, r.stored, `تسوية تلقائية (ترقية 169): مطابقة دفتر المورد بالرصيد المخزّن بعد توحيد إشارة المرتجع/السداد — فرق ${delta}`];
            if (hasBranch169) args.push(r.branch_id || 1);
            insRecon.run(...args);
            inserted++;
          }
        }
        const left = db.prepare(driftSQL169).all().filter(r => Math.abs((r.stored || 0) - (r.derived || 0)) > 0.01).length;
        return { flipped, drift: drift.length, updated, removed, inserted, left };
      });
      const r169 = tx169();
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_169_supplier_ledger_signs', ?)").run(JSON.stringify(r169));
      console.log(`[DB] ✅ Migration 169: ${r169.flipped} قيد مرتجع/سداد اتطبّعت إشارته · ${r169.drift} مورد مختلف (تصحيح ${r169.updated} · حذف ${r169.removed} · جديد ${r169.inserted}) · متبقي ${r169.left}`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 169 error (supplier ledger signs):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 170: توكن عام لصفحة متابعة الصيانة (public_token)
  // ═══════════════════════════════════════════════════════════════════
  // العميل بيمسح QR على إيصال الاستلام ويفتح elos-system.com/track?t=TOKEN
  // ويشوف حالة جهازه. الرابط لازم يبقى **غير قابل للتخمين** — رقم التذكرة
  // وscan_code متسلسلين، فأي حد يقدر يجرّب تذاكر غيره. 12 حرف من أبجدية
  // 32 حرف (من غير 0/O/1/I) = 60 بت عشوائية. بيتولّد عند الإنشاء (db.js)
  // وهنا بنملّي التذاكر القديمة بتاعة الجهاز ده بس (نفس قاعدة M129 —
  // حارس الملكية بيرفض UPDATE على صفوف فرع تاني).
  // ═══════════════════════════════════════════════════════════════════
  try {
    const rtCols170 = db.prepare("PRAGMA table_info(repair_tickets)").all().map(c => c.name);
    if (!rtCols170.includes('public_token')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN public_token TEXT`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_public_token ON repair_tickets(public_token)`);

    const _curBranch170 = (() => {
      try { return Number(db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get().branch_id) || 1; }
      catch (_) { return 1; }
    })();
    const _hasBranch170 = rtCols170.includes('branch_id');
    const needTok = db.prepare(`
      SELECT id FROM repair_tickets
      WHERE (public_token IS NULL OR public_token = '')
        ${_hasBranch170 ? 'AND branch_id = ' + _curBranch170 : ''}
    `).all();
    if (needTok.length) {
      const _crypto170 = require('crypto');
      const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const gen = () => {
        const b = _crypto170.randomBytes(12);
        let out = '';
        for (let i = 0; i < 12; i++) out += ALPHA[b[i] % 32];
        return out;
      };
      const upd = db.prepare(`UPDATE repair_tickets SET public_token = ? WHERE id = ?`);
      const tx = db.transaction(() => { for (const r of needTok) upd.run(gen(), r.id); });
      tx();
      console.log(`[DB] ✅ Migration 170: public_token لـ${needTok.length} تذكرة صيانة`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 170 error (repair public_token):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 171: شواهد حذف سحابية للأجهزة اللي اتمسحت قبل الإصلاح
  // ═══════════════════════════════════════════════════════════════════
  // الرفع للموبايل upsert؛ الحذف المحلي مابيوصلش السحابة إلا بشاهد في
  // `pending_supabase_deletes` (M79). مسارات حذف الجهاز الأربعة كانت من غير
  // شاهد، فكل جهاز اتمسح من المخزون فضل على التليفون «في المخزون» —
  // J.Tech (سبتمبر 2026): 166 جهاز محلي و242 في السحابة، الموبايل بيقول
  // 165 في المخزون والسيستم 88. المسارات اتصلحت (queueCloudDelete)، ودي
  // بتعوّض التاريخ: كل حذف مسجّل في audit_log ومالوش جهاز دلوقتي ياخد شاهد.
  // idempotent (INSERT OR IGNORE + علامة في settings)، وبتتخطى القواعد
  // اللي عمرها ما اتزامنت (مافيش شواهد تتبعت لمحل مش مربوط).
  try {
    const done171 = db.prepare("SELECT value FROM settings WHERE key = 'migration_171_device_cloud_tombstones'").get();
    const hasAudit = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_log'").get();
    const hasPend = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_supabase_deletes'").get();
    if (!done171 && hasAudit && hasPend) {
      const gone = db.prepare(`
        SELECT DISTINCT CAST(json_extract(details, '$.device_id') AS INTEGER) AS id
        FROM audit_log
        WHERE action IN ('DEVICE_DELETED_FROM_INVENTORY', 'DEVICE_DELETED')
          AND json_valid(details)
          AND json_extract(details, '$.device_id') IS NOT NULL
          AND CAST(json_extract(details, '$.device_id') AS INTEGER) NOT IN (SELECT id FROM devices)
      `).all();
      const ins = db.prepare(`INSERT OR IGNORE INTO pending_supabase_deletes (table_name, local_id) VALUES ('sync_devices', ?)`);
      let queued = 0;
      db.transaction(() => { for (const g of gone) if (g.id > 0) queued += ins.run(g.id).changes; })();
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_171_device_cloud_tombstones', ?)").run(String(queued));
      if (queued) console.log(`[DB] ✅ Migration 171: ${queued} شاهد حذف سحابي لأجهزة اتمسحت قبل الإصلاح`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 171 error (device cloud tombstones):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 172: خانات ماكينات الخياطة (docs/industry-sewing-plan.md)
  // ═══════════════════════════════════════════════════════════════════
  // نشاط الخياطة بيستخدم نفس جدول devices (imei1 = رقم المسلسل عرضاً)، والخانات
  // اللي مالهاش مقابل في الموبايل بتتضاف هنا — nullable ومحدش بيكتبها غير
  // فورمز الخياطة، فمحل الموبايل مابيحسّش بيها. نفس الأعمدة في purchases عشان
  // إيصال/تقرير الشراء. المزامنة بين الفروع بتبعت SELECT * فبتاخدها لوحدها؛
  // السحابة (supabase-sync.js) قايمة صريحة ومش هتبعتها لحد مرحلة السحابة.
  try {
    const MACHINE_COLS = [
      ['machine_category', 'TEXT'],     // صناعي · أوفرلوك · منزلي · تطريز…
      ['thread_count', 'INTEGER'],      // عدد الخيوط
      ['power_type', 'TEXT'],           // سيرفو · كلتش · يدوي
      ['needle_type', 'TEXT'],          // نوع/مقاس الإبرة
      ['motor_condition', 'TEXT'],      // حالة الموتور
    ];
    let added = 0;
    for (const tbl of ['devices', 'purchases']) {
      const have = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
      if (!have.length) continue;
      for (const [col, type] of MACHINE_COLS) {
        if (!have.includes(col)) { db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col} ${type}`); added++; }
      }
    }
    if (added) console.log(`[DB] ✅ Migration 172: ${added} عمود لخانات الماكينات`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 172 error (machine columns):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 173: ضمان الصيانة — ربط تذكرة الضمان بالتذكرة الأصلية
  // ═══════════════════════════════════════════════════════════════════
  // warranty_days كان موجود من الأول بس محدش بيملاه؛ دلوقتي بيتحدد وقت التسليم.
  // warranty_parent_id: لما الجهاز يرجع في مدة الضمان، التذكرة الجديدة بتشاور
  // على التذكرة اللي اتسلّمت (NULL = تذكرة عادية). محلي بس — مش في السحابة.
  try {
    const have = db.prepare(`PRAGMA table_info(repair_tickets)`).all().map(c => c.name);
    if (have.length && !have.includes('warranty_parent_id')) {
      db.exec(`ALTER TABLE repair_tickets ADD COLUMN warranty_parent_id INTEGER`);
      console.log('[DB] ✅ Migration 173: warranty_parent_id على repair_tickets');
    }
    if (have.length) {
      db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_warranty_parent ON repair_tickets(warranty_parent_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_repair_tickets_imei ON repair_tickets(imei_or_serial)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 173 error (repair warranty parent):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 174: رسوم المرتجع (تعويض) على صفوف البيع
  // ═══════════════════════════════════════════════════════════════════
  // المحل ممكن يرجّع للعميل أقل من اللي دفعه (جهاز اتستخدم أسبوع…). الفرق
  // بيتسجّل هنا ويتحسب إيراد من غير تكلفة (db/stats.js) — refund_amount
  // بيفضل = اللي رجع للعميل فعلاً (الخزنة/الدرج مابيتغيروش). للإكسسوار
  // وقطع الغيار بيتراكم مع كل مرتجع جزئي زي refund_amount.
  try {
    let added = 0;
    for (const tbl of ['sales', 'accessory_movements', 'repair_parts_pos_sales']) {
      const have = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
      if (have.length && !have.includes('return_fee')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN return_fee REAL DEFAULT 0`);
        added++;
      }
    }
    if (added) console.log(`[DB] ✅ Migration 174: return_fee على ${added} جدول`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 174 error (return_fee):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 175: سجل «الصنف» المحلي (docs/device-qty-plan.md م1)
  // ═══════════════════════════════════════════════════════════════════
  // الصنف نفسه بيتحسب من خانات الجهاز (db/device-sku.js → elos_sku_key) —
  // الجدول ده بس بيحفظ كود ملصق الصنف والاسم المعروض. **مش متزامن**: الكود
  // مشتق من المفتاح فبيطلع هو هو في كل فرع، والجدول بيضمن التفرّد محلياً.
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS device_skus (
        sku_key    TEXT PRIMARY KEY,
        code       TEXT NOT NULL UNIQUE,
        type       TEXT,
        model      TEXT,
        storage    TEXT,
        ram        TEXT,
        condition  TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      )
    `);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 175 error (device_skus):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 176: إعادة رفع الأجهزة للسحابة مرة واحدة (docs/device-qty-plan.md م7)
  // ═══════════════════════════════════════════════════════════════════
  // syncDevices بقى بيبعت ram + sku_key + sku_model — الأجهزة القديمة مش
  // هتتبعت تاني غير لو اتعدّلت، فالموبايل مش هيلاقي صنفها. زي Migration 77.
  try {
    const f176 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_176_devices_resync'`).get();
    if (!f176) {
      try { db.prepare(`UPDATE sync_state SET last_sync_at = '1970-01-01T00:00:00.000Z' WHERE table_name = 'devices'`).run(); } catch (_) {}
      db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_176_devices_resync', '1')`).run();
      console.log('[DB] ✅ Migration 176: الأجهزة هتترفع تاني للسحابة بالصنف');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 176 error (devices resync for sku):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 177: إيقاف الإصلاح لموافقة العميل (مشكلة جديدة أثناء الشغل)
  // ═══════════════════════════════════════════════════════════════════
  // الفني بيوقف التذكرة ويكتب السبب + تكلفة إضافية مقترحة → الحالة
  // «انتظار الموافقة». لو العميل وافق الإضافة بتتجمع على total_cost.
  // الخانات بتتمسح أول ما التذكرة تخرج من انتظار الموافقة (السجل فيه القصة).
  try {
    const have = db.prepare(`PRAGMA table_info(repair_tickets)`).all().map(c => c.name);
    const cols = [['hold_reason', 'TEXT'], ['hold_extra', 'REAL'], ['hold_at', 'TEXT'], ['hold_by', 'TEXT']];
    let added = 0;
    for (const [c, t] of cols) {
      if (have.length && !have.includes(c)) { db.exec(`ALTER TABLE repair_tickets ADD COLUMN ${c} ${t}`); added++; }
    }
    if (added) console.log(`[DB] ✅ Migration 177: إيقاف الإصلاح (${added} عمود)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 177 error (repair hold):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 178: «البائع» اللي الكاشير بيختاره في نقطة البيع
  // ═══════════════════════════════════════════════════════════════════
  // محل فيه كاشير واحد وبياعين كتير: user_id يفضل = مين قبض (الدرج والشفت)،
  // وseller_employee_id = مين باع (التارجت والعمولة). NULL = زي الأول
  // (الموظف المربوط بالمستخدم). الاسم لقطة عشان الطباعة لو الموظف اتمسح.
  try {
    let added = 0;
    for (const tbl of ['sales', 'accessory_movements', 'repair_parts_pos_sales']) {
      const have = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
      if (!have.length) continue;
      if (!have.includes('seller_employee_id')) { db.exec(`ALTER TABLE ${tbl} ADD COLUMN seller_employee_id INTEGER`); added++; }
      if (!have.includes('seller_employee_name')) { db.exec(`ALTER TABLE ${tbl} ADD COLUMN seller_employee_name TEXT`); added++; }
    }
    if (added) console.log(`[DB] ✅ Migration 178: البائع على المبيعات (${added} عمود)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 178 error (pos seller):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 179: شواهد حذف سحابية — إعادة مسح الأجهزة + الإكسسوارات المحذوفة
  // ═══════════════════════════════════════════════════════════════════
  // J.Tech (2026-10-05): الموبايل 73 جهاز و183 إكسسوار، والجهاز 71 و181.
  //   • جهاز #281 اتمسح 09-23 والعميل لسه على 4.0.7 (من غير queueCloudDelete)،
  //     بعد ما M171 كانت اتعلّمت «خلصت» في الملف المصلّح اللي اتسلّم له — فمارجعتش
  //     تلقطه. نفس مسح M171 بعلامة جديدة بيلقط أي حذف حصل على نسخة قديمة.
  //   • حذف الإكسسوار soft (is_active = 0) والعمود مابيترفعش، فالصنف المحذوف
  //     فضل في sync_accessories. دلوقتي الراوت بيكتب شاهد، ودي بتعوّض القديم.
  // idempotent (INSERT OR IGNORE + علامة)، والشواهد مابتضرّش محل مش مربوط.
  try {
    const done179 = db.prepare("SELECT value FROM settings WHERE key = 'migration_179_cloud_tombstones_rescan'").get();
    const hasPend = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_supabase_deletes'").get();
    if (!done179 && hasPend) {
      const ins = db.prepare(`INSERT OR IGNORE INTO pending_supabase_deletes (table_name, local_id) VALUES (?, ?)`);
      let devices = 0, accessories = 0;
      db.transaction(() => {
        const hasAudit = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_log'").get();
        if (hasAudit) {
          for (const g of db.prepare(`
            SELECT DISTINCT CAST(json_extract(details, '$.device_id') AS INTEGER) AS id
            FROM audit_log
            WHERE action IN ('DEVICE_DELETED_FROM_INVENTORY', 'DEVICE_DELETED')
              AND json_valid(details)
              AND json_extract(details, '$.device_id') IS NOT NULL
              AND CAST(json_extract(details, '$.device_id') AS INTEGER) NOT IN (SELECT id FROM devices)
          `).all()) if (g.id > 0) devices += ins.run('sync_devices', g.id).changes;
        }
        for (const a of db.prepare(`SELECT id FROM accessories WHERE is_active = 0`).all()) {
          accessories += ins.run('sync_accessories', a.id).changes;
        }
      })();
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_179_cloud_tombstones_rescan', ?)")
        .run(JSON.stringify({ devices, accessories }));
      if (devices || accessories) console.log(`[DB] ✅ Migration 179: شواهد حذف سحابي — ${devices} جهاز، ${accessories} إكسسوار`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 179 error (cloud tombstones rescan):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 180: مسحوب الشريك الشهري الثابت (تحت حساب الأرباح)
  // ═══════════════════════════════════════════════════════════════════
  // طلب عميل (2026-10-16): الشريك بياخد مبلغ ثابت كل شهر في يوم معيّن، والسيستم
  // يفكّر، والمبلغ يتخصم من نصيبه في الأرباح؛ ولو المسحوبات أكبر من النصيب الفرق
  // يترحّل على الشهر اللي بعده (قرار أسامة).
  // - partners: إعداد المسحوب (مفعّل/المبلغ/اليوم).
  // - partner_transactions: المسحوب = صف withdrawal بـdraw_month (YYYY-MM)؛
  //   settled_distribution_id = التوزيع اللي خصمه. من غير جدول جديد: الجدول ده
  //   متزامن مع الفروع أصلاً (HQ_OWNED_TABLES) وجدول جديد محتاج تسجيل في المزامنة.
  // - partner_profit_distributions: الخصم والمرحّل والصافي والمدفوع فعلاً.
  //   paid_amount = الكاش اللي خرج (كشف الحساب بيقرا منه بدل total_share، وإلا
  //   المسحوبات بتتعدّ مرتين). NULL = توزيع قديم (المدفوع = total_share).
  try {
    const addCols = (table, cols) => {
      const have = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      let n = 0;
      for (const [name, def] of cols) {
        if (!have.includes(name)) { db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`); n++; }
      }
      return n;
    };
    const n = addCols('partners', [
      ['monthly_draw_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['monthly_draw_amount', 'REAL NOT NULL DEFAULT 0'],
      ['monthly_draw_day', 'INTEGER NOT NULL DEFAULT 1'],
    ]) + addCols('partner_transactions', [
      ['draw_month', 'TEXT'],
      ['settled_distribution_id', 'INTEGER'],
    ]) + addCols('partner_profit_distributions', [
      ['draws_deducted', 'REAL NOT NULL DEFAULT 0'],
      ['carry_in', 'REAL NOT NULL DEFAULT 0'],
      ['net_payable', 'REAL'],
      ['paid_amount', 'REAL'],
    ]);
    db.exec('CREATE INDEX IF NOT EXISTS idx_partner_tx_draw ON partner_transactions(partner_id, draw_month)');
    console.log(`[DB] ✅ Migration 180: مسحوب الشريك الشهري (${n} عمود)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 180 error (partner monthly draw):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 181: ماركة قطعة الغيار (repair_parts.brand)
  // ═══════════════════════════════════════════════════════════════════
  // طلب: تصنيف قطع الغيار بالماركة (سامسونج/آيفون/…) وفلتر في مخزن القطع.
  // عمود نصي حر (زي accessories.brand). مش بيتزامن للسحابة لحد ما ميجريشن
  // docs/cloud-migrations/2026-11-01-repair-parts-brand.sql تتنفذ.
  try {
    const rpCols181 = db.prepare("PRAGMA table_info(repair_parts)").all().map(c => c.name);
    if (!rpCols181.includes('brand')) {
      db.exec(`ALTER TABLE repair_parts ADD COLUMN brand TEXT`);
    }
    console.log('[DB] ✅ Migration 181: repair_parts.brand ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 181 error (repair_parts brand):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 182: اللوج المحلي لطلبات الموبايل (mobile_request_applied)
  // ═══════════════════════════════════════════════════════════════════
  // P0 — طابور الموبايل الآمن (docs/v5/P0-safe-queue-design.md 4.2): كل طلب
  // بيتسجّل هنا قبل التنفيذ وبعده، فلو إغلاقه على السيرفر وقع بيتعاد من اللوج
  // من غير ما الطلب يتنفّذ تاني. جدول محلي بس (مش بيتزامن ولا مملوك لفرع).
  try {
    require('./mobile-request-applied').ensureMobileRequestAppliedTable(db);
    console.log('[DB] ✅ Migration 182: mobile_request_applied ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 182 error (mobile_request_applied):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 183: الصفوف الملموسة للمزامنة (P1 — docs/v5/P1-sync-accuracy-design.md 3.3–3.6)
  // ═══════════════════════════════════════════════════════════════════
  // sync_touch / sync_touched_days / sync_skipped_rows / sync_kpis_local + triggers
  // AFTER على جداول الفلوس — التعديل والمرتجع على يوم قديم بيوصلوا الدورة الجاية.
  // جداول محلية بس (مش بتتزامن ولا مملوكة لفرع). التفاصيل في db/sync-touch.js.
  try {
    const made183 = require('./sync-touch').ensureSyncTouch(db);
    console.log(`[DB] ✅ Migration 183: sync_touch ready${made183 ? ` (${made183} trigger)` : ''}`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 183 error (sync touch):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 184: أعضاء المحل من السحابة (P3 D1 — docs/v5/P3-members-permissions-design.md 7.2)
  // ═══════════════════════════════════════════════════════════════════
  // cloud_members = نسخة محلية من shop_members (GET /api/members كل 10 دورات) — الانتحال
  // (D2) بيقرا منها؛ member_permissions_uploaded = hash آخر رفع لكل يوزر (الرفع على التغيير
  // بس). جداول محلية بس (مش بتتزامن ولا مملوكة لفرع). التفاصيل في main/members-sync.js.
  // ⚠️ المايسترو: لو T1 (P4) خد 184 وقت الدمج، رقّم ده بعده — الترتيب مش مهم (جداول جديدة).
  try {
    require('../main/members-sync').ensureCloudMembersTable(db);
    console.log('[DB] ✅ Migration 184: cloud_members ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 184 error (cloud_members):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 185: الفاتورة المعلّقة باسم البائع (P4 — docs/v5/P4-held-invoices-design.md §3)
  // ═══════════════════════════════════════════════════════════════════
  // held_invoices / held_invoice_items / held_invoice_events + devices.held_invoice_id
  // + عدّادات invoice_counters نوع held (H-) و held_purchase (HP-) لكل فرع موجود.
  // جداول محلية (مش في BRANCH_OWNED_TABLES ولا صندوق الصادر) — الرفع عبر main/held-sync.js.
  try {
    require('./held-invoices').ensureHeldSchema(db);
    // اليتامى عند كل بدء (§6.1): جهاز reserved لفاتورة نهائية/مش موجودة → in_stock
    require('./held-invoices').recoverHeldReservations(db);
    console.log('[DB] ✅ Migration 185: held invoices ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 185 error (held invoices):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 186: ملاحظة الفاتورة (invoice_notes)
  // ═══════════════════════════════════════════════════════════════════
  // الكاشير بيكتب ملاحظة حرة في «إتمام البيع» وبتتطبع على الفاتورة (وقت البيع
  // وفي أي إعادة طباعة). صف واحد لكل invoice_number — مفيش جدول فواتير،
  // والـ notes اللي على صفوف الأصناف معناها حاجة تانية. جدول محلي بس
  // (مش بيتزامن ولا مملوك لفرع) — الموبايل مابيعرضهاش.
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS invoice_notes (
        invoice_number TEXT PRIMARY KEY,
        note TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT DEFAULT (datetime('now', 'localtime'))
      )
    `);
    console.log('[DB] ✅ Migration 186: invoice_notes ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 186 error (invoice_notes):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 187: عدد دورات الشحن (battery_cycles) — أبل المستعمل بس
  // ═══════════════════════════════════════════════════════════════════
  // أخت battery_health: devices + purchases (السجل بيحتفظ بنسخته زي البطارية).
  // NULL = مش متسجّل. القاعدة (أبل + مش جديد) في db/battery-cycles.js.
  // ⚠️ عمود محلي بس — مش في جدول السحابة، وsupabase-sync بينقي أعمدة الأجهزة بالاسم.
  try {
    const devCols187 = db.prepare('PRAGMA table_info(devices)').all().map(c => c.name);
    if (!devCols187.includes('battery_cycles')) {
      db.prepare('ALTER TABLE devices ADD COLUMN battery_cycles INTEGER').run();
    }
    const purCols187 = db.prepare('PRAGMA table_info(purchases)').all().map(c => c.name);
    if (!purCols187.includes('battery_cycles')) {
      db.prepare('ALTER TABLE purchases ADD COLUMN battery_cycles INTEGER').run();
    }
    console.log('[DB] ✅ Migration 187: battery_cycles (devices + purchases) ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 187 error (battery_cycles):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 188: الراتب الأسبوعي — دورة راتب الموظف + فترة صف الراتب
  // ═══════════════════════════════════════════════════════════════════
  // employees.pay_cycle: 'monthly' (الافتراضي = السلوك القديم بالحرف) | 'weekly'
  //   salary و allowances معناهم «لكل دورة» — أسبوعي للموظف الأسبوعي.
  //   ⚠️ مش بنلمس CHECK بتاع salary_type ولا بنعيد بنا الجدول.
  // employee_salaries.period_type: NULL/'month' = راتب شهري (كل الصفوف القديمة)
  //   | 'week' + period_start/period_end (YYYY-MM-DD محلي). صف الأسبوع بيتملي
  //   month/year بشهر آخر يوم فيه، فكل التقارير والفلاتر الشهرية شغالة زي ما هي.
  // ⚠️ أعمدة محلية بس — مش في جداول السحابة (supabase-sync بينقي أعمدة
  //    الموظفين بالاسم، وemployee_salaries مش بتترفع أصلاً). مزامنة الفروع
  //    بتبعت الصف كله والمستقبل بياخد الأعمدة اللي يعرفها بس.
  try {
    const empCols188 = db.prepare('PRAGMA table_info(employees)').all().map(c => c.name);
    if (!empCols188.includes('pay_cycle')) {
      db.prepare("ALTER TABLE employees ADD COLUMN pay_cycle TEXT NOT NULL DEFAULT 'monthly'").run();
    }
    const salCols188 = db.prepare('PRAGMA table_info(employee_salaries)').all().map(c => c.name);
    if (!salCols188.includes('period_type')) {
      db.prepare('ALTER TABLE employee_salaries ADD COLUMN period_type TEXT').run();
    }
    if (!salCols188.includes('period_start')) {
      db.prepare('ALTER TABLE employee_salaries ADD COLUMN period_start TEXT').run();
    }
    if (!salCols188.includes('period_end')) {
      db.prepare('ALTER TABLE employee_salaries ADD COLUMN period_end TEXT').run();
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_employee_salaries_period ON employee_salaries(employee_id, period_start)');
    console.log('[DB] ✅ Migration 188: weekly pay cycle (employees.pay_cycle + employee_salaries.period_*) ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 188 error (weekly pay cycle):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 189: سبب نتيجة الصيانة (repair_tickets.repair_result_reason)
  // ═══════════════════════════════════════════════════════════════════
  // الفني لما يختار «لم يتم التصليح» أو «العميل رفض الإصلاح» بيكتب السبب،
  // والسبب بيتلزق على قيمة {repair_result} في رسالة الواتساب (من غير متغيّر
  // جديد — كل القوالب بتطلّعه من غير تعديل). NULL = مفيش سبب، ولأي نتيجة
  // تانية الراوت بيمسحه (ElosRepairWarranty.resultTakesReason).
  // ⚠️ عمود محلي بس — supabase-sync بيرفع أعمدة التذكرة بالاسم، و repair_result
  //    نفسه مش بيترفع.
  try {
    const rtCols189 = db.prepare('PRAGMA table_info(repair_tickets)').all().map(c => c.name);
    if (!rtCols189.includes('repair_result_reason')) {
      db.prepare('ALTER TABLE repair_tickets ADD COLUMN repair_result_reason TEXT').run();
    }
    console.log('[DB] ✅ Migration 189: repair_tickets.repair_result_reason ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 189 error (repair result reason):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 190: إعادة رفع الأجهزة والإكسسوار للسحابة مرة واحدة (أكواد الملصقات)
  // ═══════════════════════════════════════════════════════════════════
  // syncDevices بقى بيبعت short_code + sku_code، وsyncAccessories بيبعت short_code
  // (بحث المخزن الموحّد في الموبايل — SPEC-mobile-update-W-inventory-search.md).
  // القديم مش هيتبعت تاني غير لو اتعدّل، فبنصفّر cursor الجدولين — زي Migration 176.
  // 🔁 نفس إعادة الرفع بتشيل battery_cycles كمان (syncDevices — 2026-11-17-battery-cycles.sql، نفس الريليز).
  // ⚠️ ميجريشن السحابة docs/cloud-migrations/2026-11-17-inventory-codes.sql لازم
  //    تتنفذ **قبل** ما النسخة دي توصل العملاء: من غيرها حارس الـdrift في
  //    upsertBatch بيشيل الأعمدة الجديدة، فإعادة الرفع دي بتروح على الفاضي.
  try {
    const f190 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_190_inventory_codes_resync'`).get();
    if (!f190) {
      try { db.prepare(`UPDATE sync_state SET last_sync_at = '1970-01-01 00:00:00' WHERE table_name IN ('devices', 'accessories')`).run(); } catch (_) {}
      db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_190_inventory_codes_resync', '1')`).run();
      console.log('[DB] ✅ Migration 190: الأجهزة والإكسسوار هيترفعوا تاني للسحابة بأكواد الملصقات');
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 190 error (inventory codes resync):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 191: إعادة رفع التذاكر اللي ليها نتيجة صيانة صريحة مرة واحدة
  // ═══════════════════════════════════════════════════════════════════
  // syncRepairTickets بقى بيبعت repair_result + repair_result_reason (الموبايل —
  // SPEC-mobile-update-D-E-repair-result-and-tech.md §3.3). التذاكر اللي النتيجة
  // اتحددت عليها قبل الترقية مش هتطلع غير لو اتعدّلت. بدل تصفير cursor الجدول كله
  // (كل تذاكر المحل)، بنسجّل صف sync_touch للتذاكر اللي repair_result فيها مش NULL
  // بس — syncRepairTickets بيلقط `ticket_id` من sync_touch الدورة الجاية.
  //   • INSERT مباشر في sync_touch (مش UPDATE على التذكرة): updated_at مابيتغيّرش،
  //     ومفيش sync_touched_days (ملخصات الأيام مابتتحسبش تاني) ولا client_id
  //     (كشف العميل مابيترفعش تاني).
  //   • من غير sync_touch (Migration 183 وقعت) العلم مابيتكتبش، فبيتحاول الفتح الجاي.
  // ⚠️ ميجريشن السحابة docs/cloud-migrations/2026-11-17-repair-result.sql لازم
  //    تتنفذ **قبل** ما النسخة دي توصل العملاء: من غيرها حارس الـdrift بيشيل
  //    العمودين وإعادة الرفع دي بتروح على الفاضي. ولو المحل ماعملش مزامنة خلال
  //    14 يوم (pruneSyncTouch) صفوف اللمس بتتمسح والنتيجة بتطلع مع أول تعديل بس.
  try {
    const f191 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_191_repair_result_resync'`).get();
    const hasTouch191 = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_touch'`).get();
    if (!f191 && hasTouch191) {
      const n191 = db.transaction(() => {
        const r = db.prepare(`
          INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, ticket_id)
          SELECT 'repair_tickets', id, 'U', date(created_at), COALESCE(branch_id, 0), id
          FROM repair_tickets WHERE repair_result IS NOT NULL
        `).run();
        db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_191_repair_result_resync', '1')`).run();
        return r.changes;
      })();
      console.log(`[DB] ✅ Migration 191: ${n191} تذكرة بنتيجة صيانة هتترفع تاني للسحابة`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 191 error (repair result resync):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 192: دفعات العدّ من الموبايل (stocktake_mobile_batches)
  // ═══════════════════════════════════════════════════════════════════
  // الجرد بالباركود من الموبايل (SPEC-mobile-update-Z-stocktake.md §3.2): كل دفعة
  // ليها batch_id ثابت، وصفها بيتكتب مع العدّ في نفس الـtransaction، فالدفعة اللي
  // بتوصل تاني بترجع نتيجتها المتخزّنة من غير ما تتعدّ مرتين. جدول محلي بس (مش
  // بيتزامن ولا مملوك لفرع) — زي mobile_request_applied (Migration 182).
  try {
    require('./stocktake-mobile').ensureStocktakeMobileBatchesTable(db);
    console.log('[DB] ✅ Migration 192: stocktake_mobile_batches ready');
  } catch (e) {
    recordMigrationFailure('[DB] Migration 192 error (stocktake_mobile_batches):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 193: عمولات الفنيين اللي سقطت (تذكرة اتسلّمت قبل ما تتسعّر/يتعيّن فنيها)
  // ═══════════════════════════════════════════════════════════════════
  // العمولة كانت بتتسجل لحظة التسليم بس، ولو المبلغ وقتها صفر مابيتكتبش قيد —
  // والتكلفة/الفني اللي اتحددوا بعد التسليم ماكانوش بيرجّعوها (عميل «شارع
  // العطار»: 13 تذكرة مُسلّمة و6 عمولات). المصدر اتسد في
  // db/repair-commission-resync.js، ودي بتسجّل الناقص القديم مرة واحدة:
  //   • مُسلّمة، من فرع الجهاز، ومفيش ليها أي قيد عمولة (بأي حالة)
  //   • عليها دليل السبب: اتعدّلت بعد التسليم (تكلفة أو بيانات)
  //   • اتسلّمت آخر 60 يوم بس — مانفتحش عمولات قديمة على محل غيّر نسب فنييه
  //   • نظام النسبة بس (التارجت بالعدد قيده بيتكتب وقت التسليم)
  // القيد بيتسجل «معلّق» بتاريخ النهاردة فيدخل في المرتب الجاي.
  // 🌿 جوه نافذة الترقيات (`applying = 1`) ختم الفرع وصندوق الصادر مقفولين:
  //    الفرع بيتكتب صريح جوه resyncTicketCommission/syncRepairInvoice (فرع
  //    التذكرة/الفاتورة)، والصندوق بنقيّده هنا بإيدنا (نفس نمط Migration 146):
  //    العمولة الجديدة، الفاتورة اللي اتحدّثت، والبنود اللي اتشالت (D) واتضافت.
  const queueOutbox = (tbl, ids, op) => {
    if (!ids || !ids.length) return 0;
    const st = db.prepare(`
      INSERT INTO sync_outbox (tbl, row_id, op) VALUES (?, ?, ?)
      ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
      DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at, rev = sync_outbox.rev + 1
    `);
    let n = 0;
    for (const id of ids) n += st.run(tbl, id, op).changes;
    return n;
  };
  const outboxOn = () => {
    try {
      const r = db.prepare('SELECT sync_enabled FROM sync_control WHERE id = 1').get();
      return !!r && Number(r.sync_enabled) === 1
        && !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_outbox'`).get();
    } catch (_) { return false; }
  };
  try {
    const f193 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_193_missed_repair_commissions'`).get();
    if (!f193) {
      const { resyncTicketCommission } = require('./repair-commission-resync');
      const sync193 = outboxOn();
      const res193 = db.transaction(() => {
        const rows = db.prepare(`
          SELECT t.id FROM repair_tickets t
          WHERE t.status = 'delivered' AND t.delivered_at IS NOT NULL
            AND t.delivered_at >= datetime('now', 'localtime', '-60 days')
            AND (t.assigned_tech_id IS NOT NULL OR COALESCE(t.assigned_tech_name, '') != '')
            AND COALESCE(t.branch_id, 0) = COALESCE((SELECT branch_id FROM sync_control WHERE id = 1), 0)
            AND NOT EXISTS (SELECT 1 FROM technician_commissions c WHERE c.ticket_id = t.id)
            AND (t.updated_at > t.delivered_at
                 OR EXISTS (SELECT 1 FROM repair_events e WHERE e.ticket_id = t.id AND e.created_at > t.delivered_at))
        `).all();
        let inserted = 0;
        for (const r of rows) {
          const opts = { insertOnly: true, note: 'تسوية: عمولة ماتسجلتش وقت التسليم (التكلفة/الفني اتحددوا بعده)' };
          if (sync193) {
            opts.onInsert = (id) => queueOutbox('technician_commissions', [id], 'I');
            opts.onItems = ({ invoiceId, deleted, inserted: added }) => {
              queueOutbox('repair_invoices', [invoiceId], 'U');
              queueOutbox('repair_invoice_items', deleted, 'D');
              queueOutbox('repair_invoice_items', added, 'I');
            };
          }
          if (resyncTicketCommission(db, r.id, opts) === 'inserted') inserted++;
        }
        db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_193_missed_repair_commissions', ?)`)
          .run(JSON.stringify({ candidates: rows.length, inserted }));
        return { candidates: rows.length, inserted };
      })();
      console.log(`[DB] ✅ Migration 193: ${res193.inserted} عمولة فني ناقصة اتسجّلت (من ${res193.candidates} تذكرة مرشّحة)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 193 error (missed repair commissions):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 194: سعر بيع الإكسسوار — توحيد sale_price و sell_price
  // ═══════════════════════════════════════════════════════════════════
  // الإكسسوار ليه عمودين لسعر البيع. فاتورة المشتريات لما بتحدد «سعر بيع جديد»
  // كانت بتكتب sell_price بس، فـsale_price بيفضل صفر/قديم. نقطة البيع بتقرا
  // sell_price الأول (السعر الصح)، لكن ملصق الباركود بيقرا sale_price → ملصق
  // بسعر 0، وقائمة المخزن بتعرض القديم (عميل «APP STORE»: 142 صنف من 178 بسعر
  // ملصق صفر + صنفين الملصق عليهم 860/10 والبيع الفعلي 1200/90). المصدر اتسد في
  // db.js (توريد الإكسسوار)، ودي بتوحّد القديم على السعر اللي البيع ماشي بيه:
  //   • sell_price > 0 ومختلف  → sale_price = sell_price
  //   • sell_price فاضي/صفر    → sell_price = sale_price
  // صفوف فرع الجهاز بس (حارس الملكية) — idempotent، التشغيل التاني مابيلاقيش حاجة.
  try {
    const f194 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_194_accessory_price_columns'`).get();
    if (!f194) {
      const res194 = db.transaction(() => {
        const own = `COALESCE(branch_id, 0) = COALESCE((SELECT branch_id FROM sync_control WHERE id = 1), 0)`;
        const a = db.prepare(`
          UPDATE accessories SET sale_price = sell_price
          WHERE ${own} AND COALESCE(sell_price, 0) > 0 AND COALESCE(sale_price, 0) != sell_price
        `).run().changes;
        const b = db.prepare(`
          UPDATE accessories SET sell_price = sale_price
          WHERE ${own} AND COALESCE(sell_price, 0) = 0 AND COALESCE(sale_price, 0) > 0
        `).run().changes;
        db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_194_accessory_price_columns', ?)`)
          .run(JSON.stringify({ sale_from_sell: a, sell_from_sale: b }));
        return { a, b };
      })();
      console.log(`[DB] ✅ Migration 194: سعر بيع الإكسسوار اتوحّد (${res194.a} صنف sale←sell، ${res194.b} صنف sell←sale)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 194 error (accessory price columns):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 195: فرع العمولات/بنود الفواتير اللي Migration 193 كتبتها قبل إصلاحها
  // ═══════════════════════════════════════════════════════════════════
  // 193 بشكلها الأول كانت بتكتب جوه نافذة الترقيات (`applying = 1`) فختم الفرع
  // مابيشتغلش: قيد العمولة وبنود فاتورة الصيانة اللي اتعادت كتابتها أخدوا
  // الافتراضي 1. على جهاز فرعه ≠ 1 ده بيخلّي أي تعديل تكلفة بعدها يرجع
  // «هذا السجل يخص فرعاً آخر» (حارس الملكية على العمولة وعلى حذف البنود).
  // وكمان ماتقيّدتش في صندوق الصادر فمابتوصلش للإدارة. المصدر اتسد في
  // repair-commission-resync.js / repair-invoice-sync.js و193 نفسها.
  // هنا بنصلّح اللي اتكتب — بس على تذاكر فرع الجهاز اللي ليها قيد 193 (بالملاحظة):
  //   • العمولة → فرع التذكرة   • بنود الفاتورة → فرع الفاتورة
  //   • المزامنة مفتوحة → الفاتورة تتقيّد للرفع لو مالهاش قيد معلّق، والعمولة والبنود لو عمرهم ما اتقيّدوا
  // حد معروف: البنود اللي 193 القديمة مسحتها مفاتيحها ضاعت، فمابيتبعتلهاش حذف (D)
  // والإدارة ممكن تفضل شايفاها بند زيادة — ده على جهاز فرع شغّل e9ab897 قبل الإصلاح بس.
  // idempotent: التشغيل التاني مابيلاقيش فرع غلط ولا صف من غير قيد.
  try {
    const f195 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_195_m193_branch_fix'`).get();
    if (!f195) {
      const sync195 = outboxOn();
      const res195 = db.transaction(() => {
        const my = `COALESCE((SELECT branch_id FROM sync_control WHERE id = 1), 1)`;
        const tickets = db.prepare(`
          SELECT DISTINCT t.id, t.branch_id FROM technician_commissions c
          JOIN repair_tickets t ON t.id = c.ticket_id
          WHERE c.note LIKE 'تسوية: عمولة ماتسجلتش وقت التسليم%' AND t.branch_id = ${my}
        `).all();
        let comms = 0, items = 0, queued = 0;
        const fixComm = db.prepare(`
          UPDATE technician_commissions SET branch_id = ?
          WHERE ticket_id = ? AND note LIKE 'تسوية: عمولة ماتسجلتش وقت التسليم%' AND COALESCE(branch_id, -1) <> ?
        `);
        const fixItems = db.prepare(`
          UPDATE repair_invoice_items SET branch_id = (SELECT inv.branch_id FROM repair_invoices inv WHERE inv.id = repair_invoice_items.invoice_id)
          WHERE invoice_id IN (SELECT id FROM repair_invoices WHERE ticket_id = ? AND branch_id IS NOT NULL)
            AND COALESCE(branch_id, -1) <> (SELECT inv.branch_id FROM repair_invoices inv WHERE inv.id = repair_invoice_items.invoice_id)
        `);
        const neverQueued = (tbl, sql, id) => db.prepare(`
          SELECT x.id FROM (${sql}) x
          WHERE NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.tbl = '${tbl}' AND o.row_id = x.id)
        `).all(id).map(r => r.id);
        for (const t of tickets) {
          comms += fixComm.run(t.branch_id, t.id, t.branch_id).changes;
          items += fixItems.run(t.id).changes;
          if (sync195) {
            queued += queueOutbox('technician_commissions', neverQueued('technician_commissions',
              `SELECT id FROM technician_commissions WHERE ticket_id = ? AND note LIKE 'تسوية: عمولة ماتسجلتش وقت التسليم%'`, t.id), 'U');
            // الفاتورة شرطها «مفيش قيد معلّق» مش «عمرها ما اتقيّدت»: هي اترفعت وقت
            // التسليم فليها قيد مبعوت في الصندوق، و193 القديمة عدّلت إجمالياتها بعده
            // من غير قيد — لازم تترفع تاني وإلا الإدارة تفضل على الإجمالي القديم.
            queued += queueOutbox('repair_invoices', db.prepare(`
              SELECT inv.id FROM repair_invoices inv
              WHERE inv.ticket_id = ?
                AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.tbl = 'repair_invoices' AND o.row_id = inv.id AND o.sent_at IS NULL)
            `).all(t.id).map(r => r.id), 'U');
            queued += queueOutbox('repair_invoice_items', neverQueued('repair_invoice_items',
              `SELECT id FROM repair_invoice_items WHERE invoice_id IN (SELECT id FROM repair_invoices WHERE ticket_id = ?)`, t.id), 'U');
          }
        }
        db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_195_m193_branch_fix', ?)`)
          .run(JSON.stringify({ tickets: tickets.length, commissions: comms, items, queued }));
        return { tickets: tickets.length, comms, items, queued };
      })();
      console.log(`[DB] ✅ Migration 195: فرع قيود 193 اتصلّح (${res195.comms} عمولة، ${res195.items} بند فاتورة، ${res195.queued} قيد رفع — من ${res195.tickets} تذكرة)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 195 error (M193 branch fix):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 196: مكان الصنف في المحل (location) — «رف 3»، «الفاترينة اليمين»
  // ═══════════════════════════════════════════════════════════════════
  // نص حر اختياري على devices و repair_parts (accessories و warehouse_items عندهم
  // العمود من الـCREATE، بس بنتأكد برضه لقاعدة قديمة اتعملت قبله). ALTER ADD COLUMN
  // بس — مفيش صفوف بتتكتب، فمفيش ختم فرع ولا قيد صادر. التشغيل التاني مابيعملش حاجة.
  // ☁️ السحابة: supabase-sync بقى بيبعته (Migration 197 + 2026-11-29-item-location.sql).
  //    مزامنة الفروع بتنقله مع الصف.
  //    التنصيب الجديد بياخده من هنا برضه (الترقيات بتشتغل على كل فتح).
  try {
    const added196 = require('./item-location').ensureLocationColumns(db);
    console.log(`[DB] ✅ Migration 196: عمود مكان الصنف جاهز (اتضاف لـ ${added196.length} جدول${added196.length ? ': ' + added196.join(', ') : ''}، 0 صف اتغيّر)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 196 error (item location):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 197: إعادة رفع الأصناف اللي ليها مكان (location) للسحابة مرة واحدة
  // ═══════════════════════════════════════════════════════════════════
  // syncDevices / syncAccessories / syncRepairParts بقوا بيبعتوا location (الموبايل
  // بيعرضه — قرار أسامة 2026-11-29). الصفوف اللي مكانها اتكتب قبل الترقية مش هتطلع
  // غير لو اتعدّلت، فبنسجّل لها صف sync_touch (زي Migration 191) بدل تصفير cursor
  // الجداول كلها: اللي مالوش مكان مالوش لازمة يترفع تاني.
  //   • sync_touch جدول محلي (مش من جداول الفروع) — مفيش ختم فرع ولا صادر.
  //   • من غير sync_touch (Migration 183 وقعت) العلم مابيتكتبش، فبيتحاول الفتح الجاي.
  // ⚠️ ميجريشن السحابة docs/cloud-migrations/2026-11-29-item-location.sql لازم تتنفذ
  //    **قبل** ما النسخة دي توصل العملاء: من غيرها حارس الـdrift بيشيل العمود وإعادة
  //    الرفع دي بتروح على الفاضي (المكان بيطلع مع أول تعديل على الصنف بس).
  try {
    const f197 = db.prepare(`SELECT value FROM settings WHERE key = 'migration_197_item_location_resync'`).get();
    const hasTouch197 = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_touch'`).get();
    if (!f197 && hasTouch197) {
      const counts197 = db.transaction(() => {
        const out = {};
        for (const t of ['devices', 'accessories', 'repair_parts']) {
          const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
          if (!cols.includes('location')) { out[t] = 0; continue; }
          out[t] = db.prepare(`
            INSERT INTO sync_touch (table_name, local_id, op, day, branch_id)
            SELECT '${t}', id, 'U', date(created_at), COALESCE(branch_id, 0)
            FROM ${t} WHERE TRIM(COALESCE(location, '')) <> ''
          `).run().changes;
        }
        db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_197_item_location_resync', '1')`).run();
        return out;
      })();
      console.log(`[DB] ✅ Migration 197: أصناف ليها مكان هتترفع تاني للسحابة — أجهزة ${counts197.devices}، إكسسوار ${counts197.accessories}، قطع غيار ${counts197.repair_parts} (صفوف sync_touch اتضافت، 0 صف مخزون اتغيّر)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 197 error (item location resync):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 198: تذكير المديونية على واتساب (db/debt-reminder.js)
  // ═══════════════════════════════════════════════════════════════════
  // أعمدة على جداول الواتساب **المحلية** (مش من جداول الفروع، ومش بتطلع السحابة):
  //   whatsapp_campaigns.kind ('marketing' افتراضي — الحملات الموجودة زي ما هي)،
  //   whatsapp_campaigns.options_json، whatsapp_campaign_recipients.client_id،
  //   whatsapp_send_queue.client_id/render_json/amount_snapshot.
  // المبلغ والكشف بيتبنوا لحظة الإرسال من render_json — مش بيتخزنوا وقت الإضافة.
  // ALTER ADD COLUMN بس، 0 صف بيتغيّر، والتشغيل التاني مابيضيفش حاجة.
  try {
    const added198 = require('./debt-reminder').ensureDebtReminderColumns(db);
    console.log(`[DB] ✅ Migration 198: أعمدة تذكير المديونية جاهزة (اتضاف ${added198.length} عمود${added198.length ? ': ' + added198.join(', ') : ''}، 0 صف اتغيّر)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 198 error (debt reminder columns):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 199: طلبات التوريد (purchase_orders + purchase_order_items)
  // ═══════════════════════════════════════════════════════════════════
  // جداول **محلية** للفرع (db/purchase-orders.js) — مش في BRANCH_OWNED_TABLES، مالهاش
  // حارس ملكية ولا صندوق صادر، ومش بتطلع السحابة. branch_id بيتكتب صراحةً من الراوت.
  // CREATE IF NOT EXISTS بس — 0 صف بيتغيّر.
  try {
    const made199 = require('./purchase-orders').ensurePurchaseOrderTables(db);
    console.log(`[DB] ✅ Migration 199: جداول طلبات التوريد جاهزة (اتعمل ${made199.length} جدول${made199.length ? ': ' + made199.join(', ') : ''}، 0 صف اتغيّر)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 199 error (purchase orders):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 201: فهرس على transfer_wallet_movements(ref)
  // ═══════════════════════════════════════════════════════════════════
  // سداد التحويلات الآجلة (db/transfer-deferred-repay.js) بيربط القيد بحركته بـ
  // ref = 'deferred_repay_<id>'. من غير فهرس كل قيد سداد كان بيعمل مسح كامل للحركات:
  // مقيس على 150k حركة + 200 سداد → قايمة المدينين ~8 ثواني والعملية الرئيسية واقفة.
  // فهرس **محلي** بس (مش بيطلع السحابة) — CREATE INDEX IF NOT EXISTS، 0 صف بيتغيّر.
  try {
    const hasTWM = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='transfer_wallet_movements'").get();
    if (hasTWM) {
      const had201 = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_tw_movements_ref'").get();
      db.exec('CREATE INDEX IF NOT EXISTS idx_tw_movements_ref ON transfer_wallet_movements(ref)');
      console.log(`[DB] ✅ Migration 201: فهرس ref على حركات محافظ التحويلات ${had201 ? 'موجود' : 'اتعمل'} (0 صف اتغيّر)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 201 error (transfer movements ref index):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 202: خصم القطعة التالفة على الفني
  // ═══════════════════════════════════════════════════════════════════
  // قطعة على التذكرة الفني كسرها: بتفضل «هالك» في حسابات الصيانة زي ما هي،
  // ولو المستخدم اختار «خصم على الفني» بيتسجّل خصم معلّق عادي في
  // employee_deductions مربوط بصف القطعة (repair_ticket_part_id) — عشان التراجع
  // يلاقيه ويشيله، والتكرار مايعملش خصمين (الفهرس الفريد).
  // employee_deductions مابيترفعش للسحابة (tests/tombstone-coverage)، ومزامنة
  // الفروع بتبعت الصف JSON (الجهاز الأقدم بيتجاهل العمود) → مفيش عمود سحابي.
  // ADD COLUMN + فهرس بس — 0 صف بيتغيّر.
  try {
    const edCols202 = db.prepare('PRAGMA table_info(employee_deductions)').all().map(c => c.name);
    if (edCols202.length) {
      const had202 = edCols202.includes('repair_ticket_part_id');
      if (!had202) db.exec('ALTER TABLE employee_deductions ADD COLUMN repair_ticket_part_id INTEGER');
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_deductions_rtp
               ON employee_deductions(repair_ticket_part_id) WHERE repair_ticket_part_id IS NOT NULL`);
      console.log(`[DB] ✅ Migration 202: employee_deductions.repair_ticket_part_id ${had202 ? 'موجود' : 'اتضاف'} (0 صف اتغيّر)`);
    }
  } catch (e) {
    recordMigrationFailure('[DB] Migration 202 error (damaged part technician charge):', e);
  }

  // ═══════════════════════════════════════════════════════════════════
  // Migration 203: صور مرفقة بشراء الأجهزة (بطاقة البائع) — db/purchase-attachments.js
  // ═══════════════════════════════════════════════════════════════════
  // نفس تخزين صور التذاكر (M156: JSON data URLs) بس في جدولين **محليين**
  // (مش في BRANCH_OWNED_TABLES ولا supabase-sync — الصور مابتطلعش السحابة ولا
  // بتمشي مع مزامنة الفروع) + trigger على purchases يشيل الرابط مع حذف الشراء.
  // CREATE IF NOT EXISTS بس — 0 صف بيتغيّر.
  try {
    const r203 = require('./purchase-attachments').ensurePurchaseAttachmentTables(db);
    console.log(`[DB] ✅ Migration 203: صور شراء الأجهزة جاهزة (اتعمل ${r203.tables.length} جدول${r203.tables.length ? ': ' + r203.tables.join(', ') : ''}، trigger ${r203.trigger ? 'اتعمل' : 'موجود'}، 0 صف اتغيّر)`);
  } catch (e) {
    recordMigrationFailure('[DB] Migration 203 error (device purchase attachments):', e);
  }

  // 🛡️ حارس الرصيد السالب للخزنة والمحافظ — بعد كل الترقيات عشان يشوف
  //    الجداول بشكلها النهائي (settings/sync_control/payment_wallets)
  try {
    require('./safe-negative-guard').installSafeNegativeGuard(db);
  } catch (e) {
    recordMigrationFailure('[DB] safe-negative-guard install error:', e);
  }
  // 🔒 قفل الفترة — التقفيل الشهري للخزنة (db/safe-period-lock.js)
  try {
    require('./safe-period-lock').installSafePeriodLock(db);
  } catch (e) {
    recordMigrationFailure('[DB] safe-period-lock install error:', e);
  }

  // 🛡️ نهاية نافذة الترقيات — الحرّاس وصندوق الصادر يرجعوا يشتغلوا
  try { db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); } catch (_) {}

  console.log('[DB] Database initialization complete');

  console.timeEnd('[DB] Total database initialization');

  return db;
}

module.exports = {
  schema, initSchema, addBranchColumn, provisionBranchCounters, provisionBranchWarehouses,
  seedBranchIdRanges, BRANCH_ID_BLOCK, getMigrationFailures,
  claimIdBlocks, idBelongsToBranch, blockOwner, nextOwnedBlockStart, BRANCH_BLOCK_MOD,
  // مصدر واحد لحرّاس الملكية (M141) وفحص «الفرع فاضي؟» قبل الحذف
  BRANCH_OWNED_TABLES,
};

