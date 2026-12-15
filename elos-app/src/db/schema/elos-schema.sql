-- ELOS database schema (from ELOS 4.2.0, SQLite)
-- dumped 2026-12-10T07:21Z

CREATE TABLE users(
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
, employee_id INTEGER, work_branch_id INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sqlite_sequence(name,seq);
CREATE TABLE user_permissions(
  user_id INTEGER PRIMARY KEY,
  permissions_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE devices(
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
, ntra_tax REAL NOT NULL DEFAULT 0, purchase_date TEXT DEFAULT (datetime('now', 'localtime')), quantity INTEGER DEFAULT 1, sale_price REAL DEFAULT 0, short_code TEXT, ram TEXT, wholesale_price REAL DEFAULT 0, source_name TEXT, supplier_id INTEGER REFERENCES suppliers(id), branch_id INTEGER NOT NULL DEFAULT 1, machine_category TEXT, thread_count INTEGER, power_type TEXT, needle_type TEXT, motor_condition TEXT, held_invoice_id INTEGER, battery_cycles INTEGER, location TEXT);
CREATE TABLE sales(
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
  returned_at TEXT, payment_method TEXT DEFAULT 'cash', payment_methods TEXT, invoice_number TEXT, user_id INTEGER, username TEXT, extra_fees REAL NOT NULL DEFAULT 0, cost_at_sale REAL, is_wholesale INTEGER NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1, return_invoice_number TEXT, buyer_supplier_id INTEGER, vat_amount REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL DEFAULT 0, return_fee REAL DEFAULT 0, seller_employee_id INTEGER, seller_employee_name TEXT,
  FOREIGN KEY(device_id) REFERENCES devices(id),
  FOREIGN KEY(client_id) REFERENCES clients(id)
);
CREATE TABLE purchases(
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
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), device_type TEXT, device_model TEXT, device_color TEXT, device_storage TEXT, device_condition TEXT, imei1 TEXT, imei2 TEXT, battery_health TEXT, has_box TEXT, ntra_tax REAL DEFAULT 0, expected_price REAL DEFAULT 0, purchase_type TEXT DEFAULT 'quick', client_id INTEGER REFERENCES clients(id), branch_id INTEGER NOT NULL DEFAULT 1, machine_category TEXT, thread_count INTEGER, power_type TEXT, needle_type TEXT, motor_condition TEXT, battery_cycles INTEGER,
  FOREIGN KEY(device_id) REFERENCES devices(id),
  FOREIGN KEY(supplier_id) REFERENCES suppliers(id)
);
CREATE TABLE cash_ledger(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT CHECK(kind IN ('in','out')) NOT NULL,
  amount REAL NOT NULL,
  ref TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
, wallet_type TEXT DEFAULT 'cash', wallet_id INTEGER, user_id INTEGER, username TEXT, shift_id INTEGER, category TEXT, branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE clients(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  balance REAL NOT NULL DEFAULT 0,  -- DEPRECATED: يُحسب ديناميكياً من sales
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
, credit_limit REAL DEFAULT 0, category TEXT DEFAULT 'regular', last_visit TEXT, visit_count INTEGER DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, deleted_at TEXT, opening_balance REAL NOT NULL DEFAULT 0, updated_at TEXT, client_type TEXT NOT NULL DEFAULT 'sales', loyalty_points INTEGER NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL DEFAULT 0);
CREATE TABLE suppliers(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  balance REAL NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
, opening_balance REAL NOT NULL DEFAULT 0, updated_at TEXT, is_active INTEGER NOT NULL DEFAULT 1, deleted_at TEXT, branch_id INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL DEFAULT 0);
CREATE TABLE app_settings(
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE partners(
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
, agreement_start_date TEXT, agreement_end_date TEXT, agreement_terms TEXT, profit_share_repair_parts REAL NOT NULL DEFAULT 0, profit_share_repairs REAL NOT NULL DEFAULT 0, profit_share_all REAL NOT NULL DEFAULT 0, profit_share_transfers REAL NOT NULL DEFAULT 0, profit_share_other REAL NOT NULL DEFAULT 0, monthly_draw_enabled INTEGER NOT NULL DEFAULT 0, monthly_draw_amount REAL NOT NULL DEFAULT 0, monthly_draw_day INTEGER NOT NULL DEFAULT 1);
CREATE TABLE partner_transactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL,
  type TEXT CHECK(type IN ('investment','withdrawal','profit_distribution')) NOT NULL,
  amount REAL NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), distribution_id INTEGER, draw_month TEXT, settled_distribution_id INTEGER,
  FOREIGN KEY(partner_id) REFERENCES partners(id)
);
CREATE TABLE audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  details TEXT,
  user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE return_request_keys(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  invoice_number TEXT NOT NULL,
  return_invoice_number TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE safe_transactions(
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
, sub_type TEXT, affects_capital INTEGER DEFAULT 0, affects_profit INTEGER DEFAULT 0, wallet_type TEXT DEFAULT 'cash', target_wallet TEXT, wallet_id INTEGER, target_wallet_id INTEGER REFERENCES payment_wallets(id), deleted_at TEXT, deleted_by TEXT, edited_at TEXT, edited_by TEXT, branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE safe_month_closings(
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
CREATE INDEX idx_safe_month_closings_branch_month ON safe_month_closings(branch_id, month);
CREATE TABLE shift_closings(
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
, user_id INTEGER, is_open INTEGER DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE employees(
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
, repair_commission_pct REAL DEFAULT 0, updated_at TEXT, sales_commission_pct REAL NOT NULL DEFAULT 0, monthly_target REAL NOT NULL DEFAULT 0, target_reward REAL NOT NULL DEFAULT 0, over_target_pct REAL NOT NULL DEFAULT 0, target_scope TEXT NOT NULL DEFAULT 'all', repair_incentive_mode TEXT NOT NULL DEFAULT 'commission', repair_target_count INTEGER NOT NULL DEFAULT 0, repair_target_reward REAL NOT NULL DEFAULT 0, repair_over_incentive_type TEXT NOT NULL DEFAULT 'amount', repair_over_incentive_value REAL NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1, shift_start TEXT, shift_end TEXT, late_grace_minutes INTEGER NOT NULL DEFAULT 0, late_deduct_mode TEXT NOT NULL DEFAULT 'none', late_deduct_value REAL NOT NULL DEFAULT 0, pay_cycle TEXT NOT NULL DEFAULT 'monthly');
CREATE TABLE employee_salaries(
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
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), allowances REAL DEFAULT 0, overtime REAL DEFAULT 0, absence_deduction REAL DEFAULT 0, advance_deduction REAL DEFAULT 0, insurance REAL DEFAULT 0, repair_commission REAL DEFAULT 0, sales_commission REAL DEFAULT 0, target_bonus REAL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1, period_type TEXT, period_start TEXT, period_end TEXT,
  FOREIGN KEY(employee_id) REFERENCES employees(id)
);
CREATE TABLE employee_attendance(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  check_in TEXT,
  check_out TEXT,
  status TEXT CHECK(status IN ('present','absent','late','half_day','sick','vacation')) DEFAULT 'present',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1, late_minutes INTEGER NOT NULL DEFAULT 0, late_deduction_id INTEGER,
  FOREIGN KEY(employee_id) REFERENCES employees(id)
);
CREATE TABLE attendance_sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attendance_id INTEGER NOT NULL,
  check_in TEXT NOT NULL,
  check_out TEXT,
  session_number INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY(attendance_id) REFERENCES employee_attendance(id) ON DELETE CASCADE
);
CREATE INDEX idx_clients_name   ON clients(name);
CREATE INDEX idx_suppliers_name ON suppliers(name);
CREATE INDEX idx_partners_name  ON partners(name);
CREATE INDEX idx_partner_transactions_partner ON partner_transactions(partner_id);
CREATE INDEX idx_safe_transactions_date ON safe_transactions(created_at);
CREATE INDEX idx_employees_name ON employees(name);
CREATE INDEX idx_employees_status ON employees(status);
CREATE INDEX idx_employee_salaries_employee ON employee_salaries(employee_id);
CREATE INDEX idx_employee_attendance_employee ON employee_attendance(employee_id);
CREATE INDEX idx_employee_attendance_date ON employee_attendance(date);
CREATE INDEX idx_attendance_sessions_attendance ON attendance_sessions(attendance_id);
CREATE INDEX idx_devices_status ON devices(status);
CREATE INDEX idx_devices_type ON devices(type);
CREATE INDEX idx_devices_imei1 ON devices(imei1);
CREATE INDEX idx_devices_imei2 ON devices(imei2);
CREATE INDEX idx_devices_created ON devices(created_at DESC);
CREATE INDEX idx_audit_log_user ON audit_log(user_id);
CREATE INDEX idx_sales_device ON sales(device_id);
CREATE INDEX idx_sales_client ON sales(client_id);
CREATE INDEX idx_sales_status ON sales(status);
CREATE INDEX idx_sales_created_at ON sales(created_at DESC);
CREATE INDEX idx_sales_customer_name ON sales(customer_name);
CREATE INDEX idx_sales_customer_phone ON sales(customer_phone);
CREATE INDEX idx_sales_status_created ON sales(status, created_at DESC);
CREATE INDEX idx_purchases_supplier ON purchases(supplier_id);
CREATE INDEX idx_cash_kind ON cash_ledger(kind);
CREATE INDEX idx_cash_ref ON cash_ledger(ref);
CREATE INDEX idx_clients_phone ON clients(phone);
CREATE INDEX idx_suppliers_phone ON suppliers(phone);
CREATE INDEX idx_partner_trans_partner ON partner_transactions(partner_id);
CREATE INDEX idx_audit_action ON audit_log(action);
CREATE INDEX idx_audit_created ON audit_log(created_at DESC);
CREATE TABLE accessories (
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
  updated_at TEXT DEFAULT (datetime('now', 'localtime')), short_code TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE SET NULL
);
CREATE TABLE accessory_movements (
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
  created_at TEXT DEFAULT (datetime('now', 'localtime')), payment_methods TEXT, status TEXT DEFAULT 'completed', return_reason TEXT, refund_amount REAL DEFAULT 0, returned_at TEXT, invoice_number TEXT, client_name TEXT, client_phone TEXT, returned_quantity INTEGER DEFAULT 0, discount REAL NOT NULL DEFAULT 0, username TEXT, extra_fees REAL NOT NULL DEFAULT 0, cost_at_sale REAL, is_wholesale INTEGER NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1, buyer_supplier_id INTEGER, vat_amount REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL DEFAULT 0, return_fee REAL DEFAULT 0, seller_employee_id INTEGER, seller_employee_name TEXT,
  FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE warehouse_items (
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
  updated_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  UNIQUE(warehouse_id, sku)
);
CREATE TABLE warehouse_movements (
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
  created_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE,
  FOREIGN KEY (item_id) REFERENCES warehouse_items(id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE warehouse_transfers (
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
  created_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1, to_branch_id INTEGER, request_id INTEGER,
  FOREIGN KEY (from_warehouse_id) REFERENCES warehouses(id) ON DELETE RESTRICT,
  FOREIGN KEY (to_warehouse_id) REFERENCES warehouses(id) ON DELETE RESTRICT
);
CREATE TABLE warehouse_transfer_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL,
  received_branch_id INTEGER NOT NULL,
  to_warehouse_id INTEGER,
  quantity INTEGER NOT NULL DEFAULT 1,
  received_by TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  UNIQUE(transfer_id)
);
CREATE INDEX idx_wtr_transfer ON warehouse_transfer_receipts(transfer_id);
CREATE TABLE branch_item_requests (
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
CREATE INDEX idx_bir_to ON branch_item_requests(to_branch_id, status);
CREATE INDEX idx_bir_from ON branch_item_requests(from_branch_id, status);
CREATE INDEX idx_bir_item ON branch_item_requests(item_type, item_id);
CREATE TABLE branch_item_request_replies (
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
CREATE INDEX idx_warehouse_transfers_from ON warehouse_transfers(from_warehouse_id);
CREATE INDEX idx_warehouse_transfers_to ON warehouse_transfers(to_warehouse_id);
CREATE INDEX idx_warehouse_transfers_date ON warehouse_transfers(created_at DESC);
CREATE INDEX idx_accessories_category ON accessories(category);
CREATE INDEX idx_accessories_status ON accessories(status);
CREATE INDEX idx_accessories_barcode ON accessories(barcode);
CREATE INDEX idx_accessories_sku ON accessories(sku);
CREATE INDEX idx_accessories_quantity ON accessories(quantity);
CREATE TABLE purchase_invoices (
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
  updated_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE TRIGGER update_accessories_timestamp 
AFTER UPDATE ON accessories
BEGIN
  UPDATE accessories SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;
CREATE TRIGGER update_warehouse_items_timestamp 
AFTER UPDATE ON warehouse_items
BEGIN
  UPDATE warehouse_items SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;
CREATE VIEW v_accessories_full AS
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
WHERE a.is_active = 1
/* v_accessories_full(id,warehouse_id,name,category,brand,model,compatible_models,barcode,sku,code,condition,purchase_price,sale_price,sell_price,wholesale_price,quantity,min_stock,max_stock,reorder_point,supplier_id,location,image_url,color,size,weight,notes,status,is_active,created_at,updated_at,short_code,branch_id,supplier_name,supplier_phone,stock_status,profit_per_unit,total_sell_value,total_purchase_value) */;
CREATE TABLE device_blacklist(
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
CREATE INDEX idx_blacklist_imei ON device_blacklist(imei);
CREATE INDEX idx_blacklist_status ON device_blacklist(status);
CREATE TABLE purchase_returns(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL,
  item_type TEXT CHECK(item_type IN ('device', 'accessory')) DEFAULT 'device',
  return_reason TEXT,
  refund_amount REAL DEFAULT 0,
  status TEXT CHECK(status IN ('pending', 'completed', 'cancelled')) DEFAULT 'completed',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY(purchase_id) REFERENCES purchases(id)
);
CREATE INDEX idx_purchase_returns_purchase ON purchase_returns(purchase_id);
CREATE TABLE repair_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  created_by TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
);
CREATE TABLE client_payment_allocations (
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
CREATE INDEX idx_cpa_ticket ON client_payment_allocations(ticket_id);
CREATE INDEX idx_cpa_source ON client_payment_allocations(source, source_id);
CREATE INDEX idx_client_payment_allocations_branch ON client_payment_allocations(branch_id);
CREATE TABLE inventory_cost_changes (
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
CREATE INDEX idx_inventory_cost_changes_branch ON inventory_cost_changes(branch_id);
CREATE INDEX idx_icc_created ON inventory_cost_changes(created_at);
CREATE TABLE repair_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
);
CREATE INDEX idx_repair_status_history_ticket_id ON repair_status_history(ticket_id);
CREATE INDEX idx_repair_status_history_created_at ON repair_status_history(created_at);
CREATE INDEX idx_repair_events_ticket_id ON repair_events(ticket_id);
CREATE INDEX idx_repair_events_created_at ON repair_events(created_at);
CREATE INDEX idx_repair_events_event_type ON repair_events(event_type);
CREATE INDEX idx_sales_invoice_number ON sales(invoice_number);
CREATE INDEX idx_accessory_movements_invoice_number ON accessory_movements(invoice_number);
CREATE INDEX idx_partners_status ON partners(status);
CREATE TABLE partner_profit_distributions(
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
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), repair_parts_sales_count INTEGER NOT NULL DEFAULT 0, repair_parts_profit REAL NOT NULL DEFAULT 0, repairs_count INTEGER NOT NULL DEFAULT 0, repairs_profit REAL NOT NULL DEFAULT 0, partner_repair_parts_share REAL NOT NULL DEFAULT 0, partner_repairs_share REAL NOT NULL DEFAULT 0, transfers_count INTEGER DEFAULT 0, transfers_profit REAL DEFAULT 0, partner_transfers_share REAL DEFAULT 0, draws_deducted REAL NOT NULL DEFAULT 0, carry_in REAL NOT NULL DEFAULT 0, net_payable REAL, paid_amount REAL,
        FOREIGN KEY(partner_id) REFERENCES partners(id),
        UNIQUE(partner_id, month)
      );
CREATE INDEX idx_partner_distributions_partner ON partner_profit_distributions(partner_id);
CREATE INDEX idx_partner_distributions_month ON partner_profit_distributions(month);
CREATE INDEX idx_partner_distributions_status ON partner_profit_distributions(status);
CREATE TABLE employee_advances(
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
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), payment_method TEXT DEFAULT 'cash', wallet_type TEXT DEFAULT 'cash', wallet_id INTEGER, disbursement_tx_id INTEGER, disbursed_at TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      );
CREATE INDEX idx_employee_advances_employee ON employee_advances(employee_id);
CREATE INDEX idx_employee_advances_status ON employee_advances(status);
CREATE TABLE employee_vacations(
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
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      );
CREATE INDEX idx_employee_vacations_employee ON employee_vacations(employee_id);
CREATE INDEX idx_employee_vacations_status ON employee_vacations(status);
CREATE TABLE repair_parts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT,
        sku TEXT,
        unit_cost REAL NOT NULL DEFAULT 0,
        qty REAL NOT NULL DEFAULT 0,
        min_qty REAL NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      , sell_price REAL NOT NULL DEFAULT 0, warehouse_id INTEGER NULL, barcode TEXT, updated_at TEXT, wholesale_price REAL DEFAULT 0, color TEXT, branch_id INTEGER NOT NULL DEFAULT 1, supplier_id INTEGER, brand TEXT, location TEXT, is_active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE repair_ticket_parts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        part_id INTEGER NOT NULL,
        qty REAL NOT NULL,
        unit_cost REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'reserved',
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), updated_at TEXT, unit_price REAL NOT NULL DEFAULT 0, source_movement_id INTEGER, branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE,
        FOREIGN KEY(part_id) REFERENCES repair_parts(id) ON DELETE CASCADE
      );
CREATE TABLE repair_parts_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        part_id INTEGER NOT NULL,
        ticket_id INTEGER,
        type TEXT NOT NULL,
        qty REAL NOT NULL,
        unit_cost REAL NOT NULL DEFAULT 0,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), reference_type TEXT, reference_id INTEGER, supplier_id INTEGER, status TEXT DEFAULT 'completed', branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(part_id) REFERENCES repair_parts(id) ON DELETE CASCADE,
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE SET NULL
      );
CREATE INDEX idx_repair_parts_category ON repair_parts(category);
CREATE INDEX idx_repair_parts_sku ON repair_parts(sku);
CREATE INDEX idx_repair_ticket_parts_ticket ON repair_ticket_parts(ticket_id);
CREATE INDEX idx_repair_ticket_parts_part ON repair_ticket_parts(part_id);
CREATE INDEX idx_repair_ticket_parts_status ON repair_ticket_parts(status);
CREATE INDEX idx_repair_parts_movements_part ON repair_parts_movements(part_id);
CREATE INDEX idx_repair_parts_movements_ticket ON repair_parts_movements(ticket_id);
CREATE INDEX idx_repair_parts_movements_type ON repair_parts_movements(type);
CREATE INDEX idx_repair_parts_movements_created ON repair_parts_movements(created_at);
CREATE TABLE repair_invoices (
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
        created_by TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
      );
CREATE INDEX idx_repair_invoices_ticket ON repair_invoices(ticket_id);
CREATE INDEX idx_repair_invoices_invoice_no ON repair_invoices(invoice_no);
CREATE INDEX idx_repair_invoices_created_at ON repair_invoices(created_at);
CREATE UNIQUE INDEX idx_repair_invoices_ticket_unique ON repair_invoices(ticket_id);
CREATE TABLE repair_invoice_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        type TEXT CHECK(type IN ('labor', 'part')) NOT NULL,
        ref_id INTEGER,
        name TEXT NOT NULL,
        qty REAL NOT NULL DEFAULT 1,
        unit_price REAL NOT NULL DEFAULT 0,
        line_total REAL NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(invoice_id) REFERENCES repair_invoices(id) ON DELETE CASCADE
      );
CREATE INDEX idx_repair_invoice_items_invoice ON repair_invoice_items(invoice_id);
CREATE INDEX idx_repair_invoice_items_type ON repair_invoice_items(type);
CREATE TABLE repair_shift_closings (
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
      , branch_id INTEGER NOT NULL DEFAULT 1);
CREATE INDEX idx_repair_shift_closings_closed_at ON repair_shift_closings(closed_at);
CREATE TABLE bank_accounts (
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
      );
CREATE INDEX idx_bank_accounts_active ON bank_accounts(is_active);
CREATE INDEX idx_bank_accounts_default ON bank_accounts(is_default);
CREATE TABLE payment_wallets (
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
        updated_at TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(bank_id) REFERENCES bank_accounts(id)
      );
CREATE INDEX idx_payment_wallets_type ON payment_wallets(type);
CREATE INDEX idx_payment_wallets_active ON payment_wallets(is_active);
CREATE INDEX idx_payment_wallets_default ON payment_wallets(is_default);
CREATE INDEX idx_payment_wallets_bank ON payment_wallets(bank_id);
CREATE INDEX idx_cash_ledger_wallet_id ON cash_ledger(wallet_id);
CREATE INDEX idx_safe_transactions_wallet_id ON safe_transactions(wallet_id);
CREATE TABLE IF NOT EXISTS "purchase_invoice_items" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        accessory_id INTEGER NULL,
        part_id INTEGER NULL,
        quantity INTEGER NOT NULL,
        unit_price REAL NOT NULL,
        total_price REAL NOT NULL,
        notes TEXT,
        created_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY (invoice_id) REFERENCES purchase_invoices(id) ON DELETE CASCADE,
        FOREIGN KEY (accessory_id) REFERENCES accessories(id) ON DELETE CASCADE,
        FOREIGN KEY (part_id) REFERENCES repair_parts(id) ON DELETE CASCADE
      );
CREATE TABLE repair_parts_pos_sales (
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
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), refund_amount REAL NOT NULL DEFAULT 0, return_reason TEXT, returned_at TEXT, returned_quantity INTEGER NOT NULL DEFAULT 0, is_wholesale INTEGER NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1, buyer_supplier_id INTEGER, vat_amount REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL DEFAULT 0, return_fee REAL DEFAULT 0, seller_employee_id INTEGER, seller_employee_name TEXT,
        FOREIGN KEY(part_id) REFERENCES repair_parts(id) ON DELETE CASCADE,
        FOREIGN KEY(movement_id) REFERENCES repair_parts_movements(id) ON DELETE SET NULL,
        FOREIGN KEY(client_id) REFERENCES clients(id) ON DELETE SET NULL
      );
CREATE INDEX idx_repair_parts_pos_sales_part ON repair_parts_pos_sales(part_id);
CREATE INDEX idx_repair_parts_pos_sales_client ON repair_parts_pos_sales(client_id);
CREATE INDEX idx_repair_parts_pos_sales_date ON repair_parts_pos_sales(created_at);
CREATE INDEX idx_repair_parts_pos_sales_invoice ON repair_parts_pos_sales(invoice_number);
CREATE INDEX idx_cash_ledger_user_id ON cash_ledger(user_id);
CREATE INDEX idx_shift_closings_user_id ON shift_closings(user_id);
CREATE INDEX idx_cash_ledger_shift_id ON cash_ledger(shift_id);
CREATE INDEX idx_sales_user_id ON sales(user_id);
CREATE TABLE money_transfers (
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
      , client_id INTEGER NULL REFERENCES clients(id), independent INTEGER NOT NULL DEFAULT 0, idempotency_key TEXT, voided_at TEXT, voided_by TEXT, void_reason TEXT, voided_client_id INTEGER, branch_id INTEGER NOT NULL DEFAULT 1, commission_included INTEGER NOT NULL DEFAULT 0);
CREATE INDEX idx_money_transfers_type ON money_transfers(transfer_type);
CREATE INDEX idx_money_transfers_date ON money_transfers(created_at);
CREATE INDEX idx_money_transfers_user ON money_transfers(user_id);
CREATE INDEX idx_money_transfers_client ON money_transfers(client_id);
CREATE TABLE repair_tickets (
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
  status TEXT CHECK(status IN ('received','diagnosing','waiting_approval','in_repair','ready','delivered','cancelled','refunded')) NOT NULL DEFAULT 'received',
  package_price REAL,
  warranty_days INTEGER,
  assigned_tech_name TEXT,
  tech_bonus_type TEXT,
  tech_bonus_value REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  created_by TEXT,
  updated_at TEXT,
  updated_by TEXT, total_cost REAL DEFAULT 0, delivered_at TEXT NULL, approved_amount REAL NULL, approved_at TEXT NULL, approved_by TEXT NULL, is_adjustment INTEGER NOT NULL DEFAULT 0, original_repair_id INTEGER NULL, adjustment_reason TEXT NULL, barcode TEXT, discount_type TEXT DEFAULT NULL, discount_value REAL DEFAULT 0, assigned_tech_id INTEGER, ledger_defer INTEGER NOT NULL DEFAULT 0, expected_cost REAL, ready_at TEXT, notes TEXT, cancel_pending INTEGER NOT NULL DEFAULT 0, group_no TEXT, scan_code TEXT, branch_id INTEGER NOT NULL DEFAULT 1, received_by TEXT, attachments TEXT, repair_result TEXT, public_token TEXT, warranty_parent_id INTEGER, hold_reason TEXT, hold_extra REAL, hold_at TEXT, hold_by TEXT, repair_result_reason TEXT,
  FOREIGN KEY(client_id) REFERENCES clients(id) ON DELETE SET NULL
);
CREATE INDEX idx_repair_tickets_status ON repair_tickets(status);
CREATE INDEX idx_repair_tickets_customer ON repair_tickets(customer_phone);
CREATE UNIQUE INDEX idx_repair_tickets_barcode ON repair_tickets(barcode) WHERE barcode IS NOT NULL;
CREATE INDEX idx_repair_tickets_client_id ON repair_tickets(client_id);
CREATE INDEX idx_repair_tickets_original_repair_id ON repair_tickets(original_repair_id);
CREATE INDEX idx_repair_parts_movements_status ON repair_parts_movements(status);
CREATE TABLE repair_day_closings (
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
    , branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE sync_state (
      table_name TEXT PRIMARY KEY,
      last_sync_at TEXT,
      last_success_at TEXT,
      last_error TEXT,
      synced_count INTEGER DEFAULT 0
    );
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
        updated_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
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
        notes TEXT, committed_at TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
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
        created_at TEXT DEFAULT (datetime('now', 'localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(stocktake_id) REFERENCES stocktakes(id) ON DELETE CASCADE,
        FOREIGN KEY(stocktake_item_id) REFERENCES stocktake_items(id) ON DELETE CASCADE
      );
CREATE INDEX idx_stocktake_items_stocktake ON stocktake_items(stocktake_id);
CREATE INDEX idx_stocktake_items_barcode ON stocktake_items(barcode);
CREATE INDEX idx_stocktake_adjustments_stocktake ON stocktake_adjustments(stocktake_id);
CREATE TABLE IF NOT EXISTS "reminders" (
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
      , branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE installment_plans (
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
      , interest_method TEXT DEFAULT 'flat', annual_rate REAL DEFAULT 0, interest_amount REAL DEFAULT 0, admin_fees REAL DEFAULT 0, principal_amount REAL DEFAULT 0, device_name TEXT, client_national_id TEXT, guarantor_name TEXT, guarantor_phone TEXT, guarantor_national_id TEXT, documents TEXT, late_fee_per_day REAL DEFAULT 0, settled_early INTEGER DEFAULT 0, settled_at TEXT, idempotency_key TEXT, branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE installment_payments (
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
        created_at TEXT DEFAULT (datetime('now','localtime')), late_fee REAL DEFAULT 0, days_late INTEGER DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(plan_id) REFERENCES installment_plans(id)
      );
CREATE INDEX idx_installment_plans_client ON installment_plans(client_id);
CREATE INDEX idx_installment_plans_sale ON installment_plans(sale_id);
CREATE INDEX idx_installment_payments_plan ON installment_payments(plan_id);
CREATE INDEX idx_installment_payments_due ON installment_payments(due_date);
CREATE TABLE IF NOT EXISTS "repair_payments" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        kind TEXT CHECK(kind IN ('deposit','partial','final','refund')) NOT NULL DEFAULT 'partial',
        amount REAL NOT NULL,
        method TEXT DEFAULT 'cash',
        wallet_type TEXT,
        wallet_id INTEGER,
        note TEXT,
        created_by TEXT,
        created_at TEXT DEFAULT (datetime('now','localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
      );
CREATE INDEX idx_repair_payments_ticket_id ON repair_payments(ticket_id);
CREATE INDEX idx_repair_payments_created_at ON repair_payments(created_at);
CREATE TABLE pending_supabase_deletes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      local_id INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_attempt_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      UNIQUE(table_name, local_id)
    );
CREATE INDEX idx_pending_supabase_deletes_table ON pending_supabase_deletes(table_name);
CREATE INDEX idx_stocktake_items_committed ON stocktake_items(stocktake_id, committed_at);
CREATE INDEX idx_cash_ledger_category ON cash_ledger(category);
CREATE INDEX idx_clients_updated_at ON clients(updated_at);
CREATE INDEX idx_suppliers_updated_at ON suppliers(updated_at);
CREATE INDEX idx_employees_updated_at ON employees(updated_at);
CREATE INDEX idx_repair_parts_updated_at ON repair_parts(updated_at);
CREATE INDEX idx_accessories_updated_at ON accessories(updated_at);
CREATE INDEX idx_payment_wallets_updated_at ON payment_wallets(updated_at);
CREATE TABLE transfer_wallets (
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
      , limit_monthly REAL NOT NULL DEFAULT 0, branch_id INTEGER NOT NULL DEFAULT 1);
CREATE INDEX idx_transfer_wallets_active ON transfer_wallets(is_active);
CREATE TABLE transfer_wallet_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wallet_id INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('in','out')),
        amount REAL NOT NULL,
        balance_after REAL,
        ref TEXT,
        note TEXT,
        user_id INTEGER,
        username TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(wallet_id) REFERENCES transfer_wallets(id)
      );
CREATE INDEX idx_tw_movements_wallet ON transfer_wallet_movements(wallet_id);
CREATE INDEX idx_tw_movements_date ON transfer_wallet_movements(created_at);
CREATE UNIQUE INDEX idx_money_transfers_idem ON money_transfers(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_money_transfers_indep_date ON money_transfers(independent, created_at);
CREATE TABLE safe_transaction_edits(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL,
      edited_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      edited_by TEXT,
      old_amount REAL, new_amount REAL,
      old_category TEXT, new_category TEXT,
      old_description TEXT, new_description TEXT
    , branch_id INTEGER NOT NULL DEFAULT 1);
CREATE INDEX idx_safe_txn_edits_txn ON safe_transaction_edits(transaction_id);
CREATE TABLE safe_transaction_templates(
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
    , is_recurring INTEGER NOT NULL DEFAULT 0, day_of_month INTEGER, last_generated_month TEXT);
CREATE TABLE client_adjustments(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL,
      amount REAL NOT NULL,            -- موجب = على العميل (دين)، سالب = للعميل (رصيد له)
      description TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      deleted_at TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
    );
CREATE INDEX idx_client_adjustments_client ON client_adjustments(client_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_safe_trans_reference ON safe_transactions(reference_type, reference_id);
CREATE INDEX idx_accessory_movements_client_type ON accessory_movements(client_id, type);
CREATE UNIQUE INDEX idx_installment_plans_idem ON installment_plans(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE employee_salary_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      salary_id INTEGER NOT NULL,
      employee_id INTEGER,
      name TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      created_by TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(salary_id) REFERENCES employee_salaries(id) ON DELETE CASCADE
    );
CREATE INDEX idx_salary_deductions_salary ON employee_salary_deductions(salary_id);
CREATE TABLE expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'operating',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
CREATE INDEX idx_money_transfers_voided ON money_transfers(voided_at);
CREATE TABLE wallet_transactions(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id INTEGER,
    type TEXT,
    amount REAL,
    balance_after REAL,
    note TEXT,
    reference_type TEXT,
    reference_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  , branch_id INTEGER NOT NULL DEFAULT 1);
CREATE TABLE employee_deductions(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    applied_salary_id INTEGER,
    applied_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    created_by TEXT, branch_id INTEGER NOT NULL DEFAULT 1, repair_ticket_part_id INTEGER,
    FOREIGN KEY(employee_id) REFERENCES employees(id)
  );
CREATE INDEX idx_employee_deductions_emp ON employee_deductions(employee_id, status);
CREATE TABLE IF NOT EXISTS "technician_commissions" (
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
          applied_salary_id INTEGER, branch_id INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY(employee_id) REFERENCES employees(id),
          FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE SET NULL
        );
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
      , branch_id INTEGER NOT NULL DEFAULT 1);
CREATE INDEX idx_damaged_items_created_at ON damaged_items(created_at);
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
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      );
CREATE INDEX idx_sales_comm_employee ON sales_commissions(employee_id, status);
CREATE INDEX idx_sales_comm_sale ON sales_commissions(sale_type, sale_id);
CREATE INDEX idx_sales_comm_salary ON sales_commissions(applied_salary_id);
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
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), scope TEXT NOT NULL DEFAULT 'all', branch_id INTEGER NOT NULL DEFAULT 1,
        UNIQUE(employee_id, year, month),
        FOREIGN KEY(employee_id) REFERENCES employees(id)
      );
CREATE TABLE employee_bonuses(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    applied_salary_id INTEGER,
    applied_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    created_by TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
    FOREIGN KEY(employee_id) REFERENCES employees(id)
  );
CREATE INDEX idx_employee_bonuses_emp ON employee_bonuses(employee_id, status);
CREATE TABLE whatsapp_send_queue(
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
  , campaign_id INTEGER, campaign_recipient_id INTEGER, client_id INTEGER, render_json TEXT, amount_snapshot REAL);
CREATE INDEX idx_wa_queue_status ON whatsapp_send_queue(status);
CREATE TABLE whatsapp_send_log(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id INTEGER,
    sale_id INTEGER,
    invoice_number TEXT,
    phone_e164 TEXT,
    status TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
CREATE INDEX idx_wa_log_date ON whatsapp_send_log(created_at);
CREATE TABLE whatsapp_inbound_pending(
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
  );
CREATE INDEX idx_wa_inbound_phone ON whatsapp_inbound_pending(phone_e164, status);
CREATE TABLE whatsapp_contact_stats(
    phone_e164 TEXT PRIMARY KEY,
    sends INTEGER NOT NULL DEFAULT 0,
    replies INTEGER NOT NULL DEFAULT 0,
    last_send_at TEXT,
    last_reply_at TEXT
  );
CREATE INDEX idx_purchase_invoices_supplier ON purchase_invoices(supplier_id);
CREATE INDEX idx_purchase_invoices_status ON purchase_invoices(status);
CREATE INDEX idx_purchase_invoices_date ON purchase_invoices(invoice_date);
CREATE INDEX idx_purchase_invoice_items_invoice ON purchase_invoice_items(invoice_id);
CREATE INDEX idx_purchase_invoice_items_accessory ON purchase_invoice_items(accessory_id);
CREATE INDEX idx_accessory_movements_accessory ON accessory_movements(accessory_id);
CREATE INDEX idx_accessory_movements_type ON accessory_movements(type);
CREATE INDEX idx_accessory_movements_date ON accessory_movements(created_at);
CREATE INDEX idx_warehouse_items_warehouse ON warehouse_items(warehouse_id);
CREATE INDEX idx_warehouse_items_category ON warehouse_items(category);
CREATE INDEX idx_warehouse_items_status ON warehouse_items(status);
CREATE INDEX idx_warehouse_movements_warehouse ON warehouse_movements(warehouse_id);
CREATE INDEX idx_warehouse_movements_item ON warehouse_movements(item_id);
CREATE INDEX idx_warehouse_movements_type ON warehouse_movements(type);
CREATE INDEX idx_sales_date_status ON sales(created_at, status);
CREATE INDEX idx_sales_user ON sales(user_id);
CREATE INDEX idx_purchases_created_at ON purchases(created_at);
CREATE INDEX idx_purchases_date_type ON purchases(created_at, purchase_type);
CREATE INDEX idx_purchases_device ON purchases(device_id);
CREATE INDEX idx_devices_model ON devices(model);
CREATE INDEX idx_devices_warehouse_status ON devices(warehouse_id, status);
CREATE INDEX idx_cash_ledger_created ON cash_ledger(created_at);
CREATE INDEX idx_cash_ledger_wallet ON cash_ledger(wallet_type);
CREATE INDEX idx_accessories_name ON accessories(name);
CREATE INDEX idx_accessories_supplier ON accessories(supplier_id);
CREATE INDEX idx_sales_client_status_date ON sales(client_id, status, created_at);
CREATE INDEX idx_acc_movements_type_date ON accessory_movements(type, created_at);
CREATE INDEX idx_acc_movements_accessory_type ON accessory_movements(accessory_id, type);
CREATE INDEX idx_repair_tickets_status_date ON repair_tickets(status, created_at);
CREATE INDEX idx_repair_tickets_assigned ON repair_tickets(assigned_tech_id, status);
CREATE INDEX idx_cash_ledger_kind_date ON cash_ledger(kind, created_at);
CREATE INDEX idx_cash_ledger_wallet_kind ON cash_ledger(wallet_type, kind);
CREATE INDEX idx_safe_trans_type_date ON safe_transactions(type, created_at);
CREATE INDEX idx_rp_pos_sales_date ON repair_parts_pos_sales(created_at);
CREATE INDEX idx_rp_pos_sales_status ON repair_parts_pos_sales(status);
CREATE TABLE whatsapp_campaigns(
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
    , kind TEXT NOT NULL DEFAULT 'marketing', options_json TEXT);
CREATE INDEX idx_wa_campaigns_status ON whatsapp_campaigns(status);
CREATE TABLE whatsapp_campaign_recipients(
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
      sent_at TEXT, client_id INTEGER,
      FOREIGN KEY(campaign_id) REFERENCES whatsapp_campaigns(id) ON DELETE CASCADE,
      UNIQUE(campaign_id, phone_e164)
    );
CREATE INDEX idx_wa_camp_recip_campaign ON whatsapp_campaign_recipients(campaign_id, status);
CREATE INDEX idx_wa_camp_recip_queue ON whatsapp_campaign_recipients(queue_id);
CREATE INDEX idx_wa_queue_campaign ON whatsapp_send_queue(campaign_id) WHERE campaign_id IS NOT NULL;
CREATE TABLE loyalty_transactions(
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
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), branch_id INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(client_id) REFERENCES clients(id)
      );
CREATE INDEX idx_loyalty_tx_client ON loyalty_transactions(client_id, created_at);
CREATE INDEX idx_loyalty_tx_ref ON loyalty_transactions(ref_type, ref_id);
CREATE UNIQUE INDEX ux_loyalty_redeem_once
      ON loyalty_transactions(ref_type, ref_id)
      WHERE kind = 'redeem' AND ref_id IS NOT NULL
    ;
CREATE INDEX idx_rtp_source_movement ON repair_ticket_parts(source_movement_id);
CREATE INDEX idx_repair_tickets_group_no ON repair_tickets(group_no) WHERE group_no IS NOT NULL;
CREATE INDEX idx_repair_tickets_scan_code ON repair_tickets(scan_code) WHERE scan_code IS NOT NULL;
CREATE INDEX idx_devices_supplier_id ON devices(supplier_id) WHERE supplier_id IS NOT NULL;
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
          notes TEXT, branch_id INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY(plan_id) REFERENCES installment_plans(id),
          FOREIGN KEY(payment_id) REFERENCES installment_payments(id)
        );
CREATE INDEX idx_inst_coll_payment ON installment_collections(payment_id);
CREATE INDEX idx_inst_coll_plan ON installment_collections(plan_id);
CREATE INDEX idx_inst_coll_date ON installment_collections(collected_at);
CREATE TABLE branches (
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
CREATE TABLE sync_control (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        branch_id INTEGER NOT NULL DEFAULT 1,
        applying INTEGER NOT NULL DEFAULT 0,
        last_pulled_seq INTEGER NOT NULL DEFAULT 0,
        sync_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
CREATE TABLE transfer_shift_closings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_at TEXT,
  closed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  from_movement_id INTEGER NOT NULL DEFAULT 0,
  to_movement_id INTEGER NOT NULL DEFAULT 0,
  from_transfer_id INTEGER NOT NULL DEFAULT 0,
  to_transfer_id INTEGER NOT NULL DEFAULT 0,
  transfers_count INTEGER NOT NULL DEFAULT 0,
  deposits_count INTEGER NOT NULL DEFAULT 0,
  deposits_total REAL NOT NULL DEFAULT 0,
  withdrawals_count INTEGER NOT NULL DEFAULT 0,
  withdrawals_total REAL NOT NULL DEFAULT 0,
  commission_total REAL NOT NULL DEFAULT 0,
  commission_collected REAL NOT NULL DEFAULT 0,
  commission_deferred REAL NOT NULL DEFAULT 0,
  deferred_count INTEGER NOT NULL DEFAULT 0,
  deferred_total REAL NOT NULL DEFAULT 0,
  voided_count INTEGER NOT NULL DEFAULT 0,
  opening_total REAL NOT NULL DEFAULT 0,
  in_total REAL NOT NULL DEFAULT 0,
  out_total REAL NOT NULL DEFAULT 0,
  closing_total REAL NOT NULL DEFAULT 0,
  sweep_amount REAL NOT NULL DEFAULT 0,
  remaining_total REAL NOT NULL DEFAULT 0,
  actual_total REAL,
  diff_total REAL,
  cash_wallet_id INTEGER,
  safe_wallet_id INTEGER,
  safe_transaction_id INTEGER,
  sweep_movement_id INTEGER,
  notes TEXT,
  closed_by TEXT,
  user_id INTEGER,
  idempotency_key TEXT,
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_transfer_shift_closings_branch ON transfer_shift_closings(branch_id, id);
CREATE UNIQUE INDEX idx_transfer_shift_closings_idem ON transfer_shift_closings(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE transfer_shift_closing_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  closing_id INTEGER NOT NULL,
  wallet_id INTEGER NOT NULL,
  wallet_name TEXT,
  wallet_type TEXT,
  opening_balance REAL NOT NULL DEFAULT 0,
  total_in REAL NOT NULL DEFAULT 0,
  total_out REAL NOT NULL DEFAULT 0,
  closing_balance REAL NOT NULL DEFAULT 0,
  swept_amount REAL NOT NULL DEFAULT 0,
  remaining_balance REAL NOT NULL DEFAULT 0,
  actual_balance REAL,
  diff REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_transfer_shift_closing_lines_closing ON transfer_shift_closing_lines(closing_id);
CREATE INDEX idx_transfer_shift_closing_lines_branch ON transfer_shift_closing_lines(branch_id);
CREATE INDEX idx_devices_branch ON devices(branch_id);
CREATE INDEX idx_accessories_branch ON accessories(branch_id);
CREATE INDEX idx_accessory_movements_branch ON accessory_movements(branch_id);
CREATE INDEX idx_repair_parts_branch ON repair_parts(branch_id);
CREATE INDEX idx_repair_parts_movements_branch ON repair_parts_movements(branch_id);
CREATE INDEX idx_warehouse_items_branch ON warehouse_items(branch_id);
CREATE INDEX idx_warehouse_movements_branch ON warehouse_movements(branch_id);
CREATE INDEX idx_damaged_items_branch ON damaged_items(branch_id);
CREATE INDEX idx_sales_branch ON sales(branch_id);
CREATE INDEX idx_sales_commissions_branch ON sales_commissions(branch_id);
CREATE INDEX idx_repair_parts_pos_sales_branch ON repair_parts_pos_sales(branch_id);
CREATE INDEX idx_purchase_returns_branch ON purchase_returns(branch_id);
CREATE INDEX idx_purchases_branch ON purchases(branch_id);
CREATE INDEX idx_purchase_invoices_branch ON purchase_invoices(branch_id);
CREATE INDEX idx_purchase_invoice_items_branch ON purchase_invoice_items(branch_id);
CREATE INDEX idx_payment_wallets_branch ON payment_wallets(branch_id);
CREATE INDEX idx_safe_transactions_branch ON safe_transactions(branch_id);
CREATE INDEX idx_safe_transaction_edits_branch ON safe_transaction_edits(branch_id);
CREATE INDEX idx_cash_ledger_branch ON cash_ledger(branch_id);
CREATE INDEX idx_wallet_transactions_branch ON wallet_transactions(branch_id);
CREATE INDEX idx_money_transfers_branch ON money_transfers(branch_id);
CREATE INDEX idx_transfer_wallets_branch ON transfer_wallets(branch_id);
CREATE INDEX idx_transfer_wallet_movements_branch ON transfer_wallet_movements(branch_id);
CREATE INDEX idx_repair_tickets_branch ON repair_tickets(branch_id);
CREATE INDEX idx_repair_events_branch ON repair_events(branch_id);
CREATE INDEX idx_repair_status_history_branch ON repair_status_history(branch_id);
CREATE INDEX idx_repair_ticket_parts_branch ON repair_ticket_parts(branch_id);
CREATE INDEX idx_repair_payments_branch ON repair_payments(branch_id);
CREATE INDEX idx_repair_invoices_branch ON repair_invoices(branch_id);
CREATE INDEX idx_repair_invoice_items_branch ON repair_invoice_items(branch_id);
CREATE INDEX idx_repair_day_closings_branch ON repair_day_closings(branch_id);
CREATE INDEX idx_repair_shift_closings_branch ON repair_shift_closings(branch_id);
CREATE INDEX idx_technician_commissions_branch ON technician_commissions(branch_id);
CREATE INDEX idx_employees_branch ON employees(branch_id);
CREATE INDEX idx_employee_advances_branch ON employee_advances(branch_id);
CREATE INDEX idx_employee_attendance_branch ON employee_attendance(branch_id);
CREATE INDEX idx_attendance_sessions_branch ON attendance_sessions(branch_id);
CREATE INDEX idx_employee_bonuses_branch ON employee_bonuses(branch_id);
CREATE INDEX idx_employee_deductions_branch ON employee_deductions(branch_id);
CREATE INDEX idx_employee_salaries_branch ON employee_salaries(branch_id);
CREATE INDEX idx_employee_salary_deductions_branch ON employee_salary_deductions(branch_id);
CREATE INDEX idx_employee_targets_branch ON employee_targets(branch_id);
CREATE INDEX idx_employee_vacations_branch ON employee_vacations(branch_id);
CREATE INDEX idx_shift_closings_branch ON shift_closings(branch_id);
CREATE INDEX idx_stocktakes_branch ON stocktakes(branch_id);
CREATE INDEX idx_stocktake_items_branch ON stocktake_items(branch_id);
CREATE INDEX idx_stocktake_adjustments_branch ON stocktake_adjustments(branch_id);
CREATE INDEX idx_installment_plans_branch ON installment_plans(branch_id);
CREATE INDEX idx_reminders_branch ON reminders(branch_id);
CREATE INDEX idx_warehouse_transfers_branch ON warehouse_transfers(branch_id);
CREATE INDEX idx_warehouse_transfer_receipts_branch ON warehouse_transfer_receipts(branch_id);
CREATE INDEX idx_clients_branch ON clients(branch_id);
CREATE INDEX idx_client_adjustments_branch ON client_adjustments(branch_id);
CREATE INDEX idx_loyalty_transactions_branch ON loyalty_transactions(branch_id);
CREATE INDEX idx_installment_payments_branch ON installment_payments(branch_id);
CREATE INDEX idx_installment_collections_branch ON installment_collections(branch_id);
CREATE INDEX idx_suppliers_branch ON suppliers(branch_id);
CREATE TABLE IF NOT EXISTS "invoice_counters" (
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
CREATE TABLE IF NOT EXISTS "barcode_config" (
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
CREATE TABLE IF NOT EXISTS "user_shifts" (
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
CREATE INDEX idx_user_shifts_user_id ON user_shifts(user_id);
CREATE INDEX idx_user_shifts_status ON user_shifts(status);
CREATE INDEX idx_user_shifts_branch ON user_shifts(branch_id);
CREATE UNIQUE INDEX idx_user_shifts_one_open
              ON user_shifts(branch_id, user_id) WHERE status = 'open'
          ;
CREATE TABLE IF NOT EXISTS "settings" (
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
CREATE INDEX idx_settings_key ON settings(key);
CREATE TRIGGER trg_branch_stamp_devices AFTER INSERT ON devices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE devices SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_devices BEFORE UPDATE ON devices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_devices BEFORE DELETE ON devices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_accessories AFTER INSERT ON accessories
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE accessories SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_accessories BEFORE UPDATE ON accessories
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_accessories BEFORE DELETE ON accessories
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_accessory_movements AFTER INSERT ON accessory_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE accessory_movements SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_accessory_movements BEFORE UPDATE ON accessory_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_accessory_movements BEFORE DELETE ON accessory_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_parts AFTER INSERT ON repair_parts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_parts SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_parts BEFORE UPDATE ON repair_parts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_parts BEFORE DELETE ON repair_parts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_parts_movements AFTER INSERT ON repair_parts_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_parts_movements SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_parts_movements BEFORE UPDATE ON repair_parts_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_parts_movements BEFORE DELETE ON repair_parts_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_warehouse_items AFTER INSERT ON warehouse_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE warehouse_items SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_warehouse_items BEFORE UPDATE ON warehouse_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_warehouse_items BEFORE DELETE ON warehouse_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_warehouse_movements AFTER INSERT ON warehouse_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE warehouse_movements SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_warehouse_movements BEFORE UPDATE ON warehouse_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_warehouse_movements BEFORE DELETE ON warehouse_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_damaged_items AFTER INSERT ON damaged_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE damaged_items SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_damaged_items BEFORE UPDATE ON damaged_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_damaged_items BEFORE DELETE ON damaged_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_sales AFTER INSERT ON sales
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE sales SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_sales BEFORE UPDATE ON sales
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_sales BEFORE DELETE ON sales
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_sales_commissions AFTER INSERT ON sales_commissions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE sales_commissions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_sales_commissions BEFORE UPDATE ON sales_commissions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_sales_commissions BEFORE DELETE ON sales_commissions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_parts_pos_sales AFTER INSERT ON repair_parts_pos_sales
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_parts_pos_sales SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_parts_pos_sales BEFORE UPDATE ON repair_parts_pos_sales
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_parts_pos_sales BEFORE DELETE ON repair_parts_pos_sales
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_purchase_returns AFTER INSERT ON purchase_returns
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE purchase_returns SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_purchase_returns BEFORE UPDATE ON purchase_returns
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_purchase_returns BEFORE DELETE ON purchase_returns
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_purchases AFTER INSERT ON purchases
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE purchases SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_purchases BEFORE UPDATE ON purchases
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_purchases BEFORE DELETE ON purchases
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_purchase_invoices AFTER INSERT ON purchase_invoices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE purchase_invoices SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_purchase_invoices BEFORE UPDATE ON purchase_invoices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_purchase_invoices BEFORE DELETE ON purchase_invoices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_purchase_invoice_items AFTER INSERT ON purchase_invoice_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE purchase_invoice_items SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_purchase_invoice_items BEFORE UPDATE ON purchase_invoice_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_purchase_invoice_items BEFORE DELETE ON purchase_invoice_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_payment_wallets AFTER INSERT ON payment_wallets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE payment_wallets SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_payment_wallets BEFORE UPDATE ON payment_wallets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_payment_wallets BEFORE DELETE ON payment_wallets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_safe_transactions AFTER INSERT ON safe_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE safe_transactions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_safe_transactions BEFORE UPDATE ON safe_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_safe_transactions BEFORE DELETE ON safe_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_safe_transaction_edits AFTER INSERT ON safe_transaction_edits
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE safe_transaction_edits SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_safe_transaction_edits BEFORE UPDATE ON safe_transaction_edits
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_safe_transaction_edits BEFORE DELETE ON safe_transaction_edits
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_cash_ledger AFTER INSERT ON cash_ledger
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE cash_ledger SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_cash_ledger BEFORE UPDATE ON cash_ledger
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_cash_ledger BEFORE DELETE ON cash_ledger
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_wallet_transactions AFTER INSERT ON wallet_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE wallet_transactions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_wallet_transactions BEFORE UPDATE ON wallet_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_wallet_transactions BEFORE DELETE ON wallet_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_money_transfers AFTER INSERT ON money_transfers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE money_transfers SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_money_transfers BEFORE UPDATE ON money_transfers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_money_transfers BEFORE DELETE ON money_transfers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_transfer_wallets AFTER INSERT ON transfer_wallets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE transfer_wallets SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_transfer_wallets BEFORE UPDATE ON transfer_wallets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_transfer_wallets BEFORE DELETE ON transfer_wallets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_transfer_wallet_movements AFTER INSERT ON transfer_wallet_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE transfer_wallet_movements SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_transfer_wallet_movements BEFORE UPDATE ON transfer_wallet_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_transfer_wallet_movements BEFORE DELETE ON transfer_wallet_movements
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_tickets AFTER INSERT ON repair_tickets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_tickets SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_tickets BEFORE UPDATE ON repair_tickets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_tickets BEFORE DELETE ON repair_tickets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_events AFTER INSERT ON repair_events
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_events SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_events BEFORE UPDATE ON repair_events
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_events BEFORE DELETE ON repair_events
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_status_history AFTER INSERT ON repair_status_history
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_status_history SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_status_history BEFORE UPDATE ON repair_status_history
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_status_history BEFORE DELETE ON repair_status_history
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_ticket_parts AFTER INSERT ON repair_ticket_parts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_ticket_parts SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_ticket_parts BEFORE UPDATE ON repair_ticket_parts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_ticket_parts BEFORE DELETE ON repair_ticket_parts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_payments AFTER INSERT ON repair_payments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_payments SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_payments BEFORE UPDATE ON repair_payments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_payments BEFORE DELETE ON repair_payments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_invoices AFTER INSERT ON repair_invoices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_invoices SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_invoices BEFORE UPDATE ON repair_invoices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_invoices BEFORE DELETE ON repair_invoices
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_invoice_items AFTER INSERT ON repair_invoice_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_invoice_items SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_invoice_items BEFORE UPDATE ON repair_invoice_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_invoice_items BEFORE DELETE ON repair_invoice_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_day_closings AFTER INSERT ON repair_day_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_day_closings SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_day_closings BEFORE UPDATE ON repair_day_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_day_closings BEFORE DELETE ON repair_day_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_repair_shift_closings AFTER INSERT ON repair_shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE repair_shift_closings SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_repair_shift_closings BEFORE UPDATE ON repair_shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_repair_shift_closings BEFORE DELETE ON repair_shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_technician_commissions AFTER INSERT ON technician_commissions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE technician_commissions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_technician_commissions BEFORE UPDATE ON technician_commissions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_technician_commissions BEFORE DELETE ON technician_commissions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employees AFTER INSERT ON employees
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employees SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employees BEFORE UPDATE ON employees
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employees BEFORE DELETE ON employees
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_advances AFTER INSERT ON employee_advances
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_advances SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_advances BEFORE UPDATE ON employee_advances
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_advances BEFORE DELETE ON employee_advances
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_attendance AFTER INSERT ON employee_attendance
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_attendance SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_attendance BEFORE UPDATE ON employee_attendance
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_attendance BEFORE DELETE ON employee_attendance
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_attendance_sessions AFTER INSERT ON attendance_sessions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE attendance_sessions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_attendance_sessions BEFORE UPDATE ON attendance_sessions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_attendance_sessions BEFORE DELETE ON attendance_sessions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_bonuses AFTER INSERT ON employee_bonuses
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_bonuses SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_bonuses BEFORE UPDATE ON employee_bonuses
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_bonuses BEFORE DELETE ON employee_bonuses
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_deductions AFTER INSERT ON employee_deductions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_deductions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_deductions BEFORE UPDATE ON employee_deductions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_deductions BEFORE DELETE ON employee_deductions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_salaries AFTER INSERT ON employee_salaries
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_salaries SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_salaries BEFORE UPDATE ON employee_salaries
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_salaries BEFORE DELETE ON employee_salaries
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_salary_deductions AFTER INSERT ON employee_salary_deductions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_salary_deductions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_salary_deductions BEFORE UPDATE ON employee_salary_deductions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_salary_deductions BEFORE DELETE ON employee_salary_deductions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_targets AFTER INSERT ON employee_targets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_targets SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_targets BEFORE UPDATE ON employee_targets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_targets BEFORE DELETE ON employee_targets
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_employee_vacations AFTER INSERT ON employee_vacations
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE employee_vacations SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_employee_vacations BEFORE UPDATE ON employee_vacations
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_employee_vacations BEFORE DELETE ON employee_vacations
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_user_shifts AFTER INSERT ON user_shifts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE user_shifts SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_user_shifts BEFORE UPDATE ON user_shifts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_user_shifts BEFORE DELETE ON user_shifts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_shift_closings AFTER INSERT ON shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE shift_closings SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_shift_closings BEFORE UPDATE ON shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_shift_closings BEFORE DELETE ON shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_safe_month_closings AFTER INSERT ON safe_month_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE safe_month_closings SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_safe_month_closings BEFORE UPDATE ON safe_month_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_safe_month_closings BEFORE DELETE ON safe_month_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_stocktakes AFTER INSERT ON stocktakes
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE stocktakes SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_stocktakes BEFORE UPDATE ON stocktakes
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_stocktakes BEFORE DELETE ON stocktakes
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_stocktake_items AFTER INSERT ON stocktake_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE stocktake_items SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_stocktake_items BEFORE UPDATE ON stocktake_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_stocktake_items BEFORE DELETE ON stocktake_items
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_stocktake_adjustments AFTER INSERT ON stocktake_adjustments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE stocktake_adjustments SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_stocktake_adjustments BEFORE UPDATE ON stocktake_adjustments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_stocktake_adjustments BEFORE DELETE ON stocktake_adjustments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_installment_plans AFTER INSERT ON installment_plans
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE installment_plans SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_installment_plans BEFORE UPDATE ON installment_plans
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_installment_plans BEFORE DELETE ON installment_plans
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_reminders AFTER INSERT ON reminders
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE reminders SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_reminders BEFORE UPDATE ON reminders
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_reminders BEFORE DELETE ON reminders
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_warehouse_transfers AFTER INSERT ON warehouse_transfers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE warehouse_transfers SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_warehouse_transfers BEFORE UPDATE ON warehouse_transfers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_warehouse_transfers BEFORE DELETE ON warehouse_transfers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_warehouse_transfer_receipts AFTER INSERT ON warehouse_transfer_receipts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE warehouse_transfer_receipts SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_warehouse_transfer_receipts BEFORE UPDATE ON warehouse_transfer_receipts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_warehouse_transfer_receipts BEFORE DELETE ON warehouse_transfer_receipts
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_branch_item_requests AFTER INSERT ON branch_item_requests
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE branch_item_requests SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_branch_item_requests BEFORE UPDATE ON branch_item_requests
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_branch_item_requests BEFORE DELETE ON branch_item_requests
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_branch_item_request_replies AFTER INSERT ON branch_item_request_replies
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE branch_item_request_replies SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_branch_item_request_replies BEFORE UPDATE ON branch_item_request_replies
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_branch_item_request_replies BEFORE DELETE ON branch_item_request_replies
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_clients AFTER INSERT ON clients
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE clients SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_clients BEFORE UPDATE ON clients
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_clients BEFORE DELETE ON clients
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_client_adjustments AFTER INSERT ON client_adjustments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE client_adjustments SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_client_adjustments BEFORE UPDATE ON client_adjustments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_client_adjustments BEFORE DELETE ON client_adjustments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_loyalty_transactions AFTER INSERT ON loyalty_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE loyalty_transactions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_loyalty_transactions BEFORE UPDATE ON loyalty_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_loyalty_transactions BEFORE DELETE ON loyalty_transactions
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_installment_payments AFTER INSERT ON installment_payments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE installment_payments SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_installment_payments BEFORE UPDATE ON installment_payments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_installment_payments BEFORE DELETE ON installment_payments
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_installment_collections AFTER INSERT ON installment_collections
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE installment_collections SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_installment_collections BEFORE UPDATE ON installment_collections
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_installment_collections BEFORE DELETE ON installment_collections
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_suppliers AFTER INSERT ON suppliers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE suppliers SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_suppliers BEFORE UPDATE ON suppliers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_suppliers BEFORE DELETE ON suppliers
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_client_payment_allocations AFTER INSERT ON client_payment_allocations
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE client_payment_allocations SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_client_payment_allocations BEFORE UPDATE ON client_payment_allocations
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_client_payment_allocations BEFORE DELETE ON client_payment_allocations
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_inventory_cost_changes AFTER INSERT ON inventory_cost_changes
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE inventory_cost_changes SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_inventory_cost_changes BEFORE UPDATE ON inventory_cost_changes
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_inventory_cost_changes BEFORE DELETE ON inventory_cost_changes
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_transfer_shift_closings AFTER INSERT ON transfer_shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE transfer_shift_closings SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_transfer_shift_closings BEFORE UPDATE ON transfer_shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_transfer_shift_closings BEFORE DELETE ON transfer_shift_closings
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TRIGGER trg_branch_stamp_transfer_shift_closing_lines AFTER INSERT ON transfer_shift_closing_lines
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN
              UPDATE transfer_shift_closing_lines SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
            END;
CREATE TRIGGER trg_branch_guard_upd_transfer_shift_closing_lines BEFORE UPDATE ON transfer_shift_closing_lines
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
            END;
CREATE TRIGGER trg_branch_guard_del_transfer_shift_closing_lines BEFORE DELETE ON transfer_shift_closing_lines
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN
              SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
            END;
CREATE TABLE sync_outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        tbl TEXT NOT NULL,
        row_id INTEGER NOT NULL,
        op TEXT NOT NULL CHECK(op IN ('I','U','D')),
        changed_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        sent_at TEXT,
        rev INTEGER NOT NULL DEFAULT 0
      );
CREATE INDEX idx_sync_outbox_row ON sync_outbox(tbl, row_id);
CREATE UNIQUE INDEX idx_sync_outbox_pending
        ON sync_outbox(tbl, row_id) WHERE sent_at IS NULL;
CREATE TRIGGER trg_outbox_i_devices AFTER INSERT ON devices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('devices', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_devices AFTER UPDATE ON devices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('devices', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_devices AFTER DELETE ON devices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('devices', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_accessories AFTER INSERT ON accessories
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('accessories', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_accessories AFTER UPDATE ON accessories
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('accessories', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_accessories AFTER DELETE ON accessories
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('accessories', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_accessory_movements AFTER INSERT ON accessory_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('accessory_movements', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_accessory_movements AFTER UPDATE ON accessory_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('accessory_movements', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_accessory_movements AFTER DELETE ON accessory_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('accessory_movements', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_parts AFTER INSERT ON repair_parts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_parts AFTER UPDATE ON repair_parts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_parts AFTER DELETE ON repair_parts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_parts_movements AFTER INSERT ON repair_parts_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts_movements', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_parts_movements AFTER UPDATE ON repair_parts_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts_movements', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_parts_movements AFTER DELETE ON repair_parts_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts_movements', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_warehouse_items AFTER INSERT ON warehouse_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_items', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_warehouse_items AFTER UPDATE ON warehouse_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_items', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_warehouse_items AFTER DELETE ON warehouse_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_items', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_warehouse_movements AFTER INSERT ON warehouse_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_movements', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_warehouse_movements AFTER UPDATE ON warehouse_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_movements', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_warehouse_movements AFTER DELETE ON warehouse_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_movements', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_damaged_items AFTER INSERT ON damaged_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('damaged_items', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_damaged_items AFTER UPDATE ON damaged_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('damaged_items', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_damaged_items AFTER DELETE ON damaged_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('damaged_items', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_sales AFTER INSERT ON sales
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('sales', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_sales AFTER UPDATE ON sales
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('sales', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_sales AFTER DELETE ON sales
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('sales', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_sales_commissions AFTER INSERT ON sales_commissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('sales_commissions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_sales_commissions AFTER UPDATE ON sales_commissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('sales_commissions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_sales_commissions AFTER DELETE ON sales_commissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('sales_commissions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_parts_pos_sales AFTER INSERT ON repair_parts_pos_sales
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts_pos_sales', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_parts_pos_sales AFTER UPDATE ON repair_parts_pos_sales
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts_pos_sales', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_parts_pos_sales AFTER DELETE ON repair_parts_pos_sales
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_parts_pos_sales', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_purchase_returns AFTER INSERT ON purchase_returns
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_returns', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_purchase_returns AFTER UPDATE ON purchase_returns
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_returns', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_purchase_returns AFTER DELETE ON purchase_returns
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_returns', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_purchases AFTER INSERT ON purchases
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchases', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_purchases AFTER UPDATE ON purchases
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchases', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_purchases AFTER DELETE ON purchases
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchases', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_purchase_invoices AFTER INSERT ON purchase_invoices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_invoices', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_purchase_invoices AFTER UPDATE ON purchase_invoices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_invoices', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_purchase_invoices AFTER DELETE ON purchase_invoices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_invoices', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_purchase_invoice_items AFTER INSERT ON purchase_invoice_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_invoice_items', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_purchase_invoice_items AFTER UPDATE ON purchase_invoice_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_invoice_items', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_purchase_invoice_items AFTER DELETE ON purchase_invoice_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('purchase_invoice_items', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_payment_wallets AFTER INSERT ON payment_wallets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('payment_wallets', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_payment_wallets AFTER UPDATE ON payment_wallets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('payment_wallets', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_payment_wallets AFTER DELETE ON payment_wallets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('payment_wallets', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_safe_transactions AFTER INSERT ON safe_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transactions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_safe_transactions AFTER UPDATE ON safe_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transactions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_safe_transactions AFTER DELETE ON safe_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transactions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_safe_transaction_edits AFTER INSERT ON safe_transaction_edits
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transaction_edits', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_safe_transaction_edits AFTER UPDATE ON safe_transaction_edits
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transaction_edits', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_safe_transaction_edits AFTER DELETE ON safe_transaction_edits
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transaction_edits', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_cash_ledger AFTER INSERT ON cash_ledger
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('cash_ledger', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_cash_ledger AFTER UPDATE ON cash_ledger
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('cash_ledger', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_cash_ledger AFTER DELETE ON cash_ledger
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('cash_ledger', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_wallet_transactions AFTER INSERT ON wallet_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('wallet_transactions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_wallet_transactions AFTER UPDATE ON wallet_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('wallet_transactions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_wallet_transactions AFTER DELETE ON wallet_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('wallet_transactions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_money_transfers AFTER INSERT ON money_transfers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('money_transfers', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_money_transfers AFTER UPDATE ON money_transfers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('money_transfers', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_money_transfers AFTER DELETE ON money_transfers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('money_transfers', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_transfer_wallets AFTER INSERT ON transfer_wallets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_wallets', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_transfer_wallets AFTER UPDATE ON transfer_wallets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_wallets', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_transfer_wallets AFTER DELETE ON transfer_wallets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_wallets', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_transfer_wallet_movements AFTER INSERT ON transfer_wallet_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_wallet_movements', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_transfer_wallet_movements AFTER UPDATE ON transfer_wallet_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_wallet_movements', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_transfer_wallet_movements AFTER DELETE ON transfer_wallet_movements
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_wallet_movements', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_tickets AFTER INSERT ON repair_tickets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_tickets', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_tickets AFTER UPDATE ON repair_tickets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_tickets', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_tickets AFTER DELETE ON repair_tickets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_tickets', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_events AFTER INSERT ON repair_events
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_events', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_events AFTER UPDATE ON repair_events
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_events', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_events AFTER DELETE ON repair_events
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_events', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_status_history AFTER INSERT ON repair_status_history
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_status_history', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_status_history AFTER UPDATE ON repair_status_history
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_status_history', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_status_history AFTER DELETE ON repair_status_history
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_status_history', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_ticket_parts AFTER INSERT ON repair_ticket_parts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_ticket_parts', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_ticket_parts AFTER UPDATE ON repair_ticket_parts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_ticket_parts', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_ticket_parts AFTER DELETE ON repair_ticket_parts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_ticket_parts', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_payments AFTER INSERT ON repair_payments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_payments', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_payments AFTER UPDATE ON repair_payments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_payments', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_payments AFTER DELETE ON repair_payments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_payments', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_invoices AFTER INSERT ON repair_invoices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_invoices', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_invoices AFTER UPDATE ON repair_invoices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_invoices', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_invoices AFTER DELETE ON repair_invoices
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_invoices', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_invoice_items AFTER INSERT ON repair_invoice_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_invoice_items', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_invoice_items AFTER UPDATE ON repair_invoice_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_invoice_items', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_invoice_items AFTER DELETE ON repair_invoice_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_invoice_items', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_day_closings AFTER INSERT ON repair_day_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_day_closings', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_day_closings AFTER UPDATE ON repair_day_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_day_closings', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_day_closings AFTER DELETE ON repair_day_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_day_closings', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_repair_shift_closings AFTER INSERT ON repair_shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_shift_closings', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_repair_shift_closings AFTER UPDATE ON repair_shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_shift_closings', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_repair_shift_closings AFTER DELETE ON repair_shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('repair_shift_closings', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_technician_commissions AFTER INSERT ON technician_commissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('technician_commissions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_technician_commissions AFTER UPDATE ON technician_commissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('technician_commissions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_technician_commissions AFTER DELETE ON technician_commissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('technician_commissions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employees AFTER INSERT ON employees
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employees', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employees AFTER UPDATE ON employees
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employees', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employees AFTER DELETE ON employees
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employees', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_advances AFTER INSERT ON employee_advances
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_advances', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_advances AFTER UPDATE ON employee_advances
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_advances', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_advances AFTER DELETE ON employee_advances
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_advances', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_attendance AFTER INSERT ON employee_attendance
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_attendance', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_attendance AFTER UPDATE ON employee_attendance
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_attendance', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_attendance AFTER DELETE ON employee_attendance
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_attendance', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_attendance_sessions AFTER INSERT ON attendance_sessions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('attendance_sessions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_attendance_sessions AFTER UPDATE ON attendance_sessions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('attendance_sessions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_attendance_sessions AFTER DELETE ON attendance_sessions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('attendance_sessions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_bonuses AFTER INSERT ON employee_bonuses
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_bonuses', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_bonuses AFTER UPDATE ON employee_bonuses
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_bonuses', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_bonuses AFTER DELETE ON employee_bonuses
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_bonuses', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_deductions AFTER INSERT ON employee_deductions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_deductions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_deductions AFTER UPDATE ON employee_deductions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_deductions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_deductions AFTER DELETE ON employee_deductions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_deductions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_salaries AFTER INSERT ON employee_salaries
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_salaries', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_salaries AFTER UPDATE ON employee_salaries
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_salaries', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_salaries AFTER DELETE ON employee_salaries
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_salaries', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_salary_deductions AFTER INSERT ON employee_salary_deductions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_salary_deductions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_salary_deductions AFTER UPDATE ON employee_salary_deductions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_salary_deductions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_salary_deductions AFTER DELETE ON employee_salary_deductions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_salary_deductions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_targets AFTER INSERT ON employee_targets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_targets', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_targets AFTER UPDATE ON employee_targets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_targets', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_targets AFTER DELETE ON employee_targets
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_targets', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_employee_vacations AFTER INSERT ON employee_vacations
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_vacations', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_employee_vacations AFTER UPDATE ON employee_vacations
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_vacations', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_employee_vacations AFTER DELETE ON employee_vacations
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('employee_vacations', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_user_shifts AFTER INSERT ON user_shifts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('user_shifts', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_user_shifts AFTER UPDATE ON user_shifts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('user_shifts', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_user_shifts AFTER DELETE ON user_shifts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('user_shifts', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_shift_closings AFTER INSERT ON shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('shift_closings', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_shift_closings AFTER UPDATE ON shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('shift_closings', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_shift_closings AFTER DELETE ON shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('shift_closings', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_safe_month_closings AFTER INSERT ON safe_month_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_month_closings', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_safe_month_closings AFTER UPDATE ON safe_month_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_month_closings', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_safe_month_closings AFTER DELETE ON safe_month_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_month_closings', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_stocktakes AFTER INSERT ON stocktakes
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktakes', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_stocktakes AFTER UPDATE ON stocktakes
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktakes', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_stocktakes AFTER DELETE ON stocktakes
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktakes', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_stocktake_items AFTER INSERT ON stocktake_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktake_items', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_stocktake_items AFTER UPDATE ON stocktake_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktake_items', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_stocktake_items AFTER DELETE ON stocktake_items
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktake_items', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_stocktake_adjustments AFTER INSERT ON stocktake_adjustments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktake_adjustments', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_stocktake_adjustments AFTER UPDATE ON stocktake_adjustments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktake_adjustments', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_stocktake_adjustments AFTER DELETE ON stocktake_adjustments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('stocktake_adjustments', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_installment_plans AFTER INSERT ON installment_plans
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_plans', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_installment_plans AFTER UPDATE ON installment_plans
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_plans', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_installment_plans AFTER DELETE ON installment_plans
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_plans', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_reminders AFTER INSERT ON reminders
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('reminders', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_reminders AFTER UPDATE ON reminders
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('reminders', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_reminders AFTER DELETE ON reminders
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('reminders', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_warehouse_transfers AFTER INSERT ON warehouse_transfers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_transfers', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_warehouse_transfers AFTER UPDATE ON warehouse_transfers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_transfers', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_warehouse_transfers AFTER DELETE ON warehouse_transfers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_transfers', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_warehouse_transfer_receipts AFTER INSERT ON warehouse_transfer_receipts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_transfer_receipts', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_warehouse_transfer_receipts AFTER UPDATE ON warehouse_transfer_receipts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_transfer_receipts', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_warehouse_transfer_receipts AFTER DELETE ON warehouse_transfer_receipts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('warehouse_transfer_receipts', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_branch_item_requests AFTER INSERT ON branch_item_requests
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branch_item_requests', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_branch_item_requests AFTER UPDATE ON branch_item_requests
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branch_item_requests', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_branch_item_requests AFTER DELETE ON branch_item_requests
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branch_item_requests', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_branch_item_request_replies AFTER INSERT ON branch_item_request_replies
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branch_item_request_replies', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_branch_item_request_replies AFTER UPDATE ON branch_item_request_replies
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branch_item_request_replies', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_branch_item_request_replies AFTER DELETE ON branch_item_request_replies
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branch_item_request_replies', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_clients AFTER INSERT ON clients
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('clients', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_clients AFTER UPDATE ON clients
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('clients', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_clients AFTER DELETE ON clients
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('clients', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_client_adjustments AFTER INSERT ON client_adjustments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('client_adjustments', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_client_adjustments AFTER UPDATE ON client_adjustments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('client_adjustments', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_client_adjustments AFTER DELETE ON client_adjustments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('client_adjustments', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_loyalty_transactions AFTER INSERT ON loyalty_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('loyalty_transactions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_loyalty_transactions AFTER UPDATE ON loyalty_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('loyalty_transactions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_loyalty_transactions AFTER DELETE ON loyalty_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('loyalty_transactions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_installment_payments AFTER INSERT ON installment_payments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_payments', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_installment_payments AFTER UPDATE ON installment_payments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_payments', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_installment_payments AFTER DELETE ON installment_payments
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_payments', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_installment_collections AFTER INSERT ON installment_collections
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_collections', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_installment_collections AFTER UPDATE ON installment_collections
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_collections', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_installment_collections AFTER DELETE ON installment_collections
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('installment_collections', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_suppliers AFTER INSERT ON suppliers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('suppliers', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_suppliers AFTER UPDATE ON suppliers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('suppliers', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_suppliers AFTER DELETE ON suppliers
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('suppliers', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_client_payment_allocations AFTER INSERT ON client_payment_allocations
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('client_payment_allocations', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_client_payment_allocations AFTER UPDATE ON client_payment_allocations
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('client_payment_allocations', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_client_payment_allocations AFTER DELETE ON client_payment_allocations
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('client_payment_allocations', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_inventory_cost_changes AFTER INSERT ON inventory_cost_changes
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('inventory_cost_changes', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_inventory_cost_changes AFTER UPDATE ON inventory_cost_changes
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('inventory_cost_changes', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_inventory_cost_changes AFTER DELETE ON inventory_cost_changes
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('inventory_cost_changes', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_transfer_shift_closings AFTER INSERT ON transfer_shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_shift_closings', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_transfer_shift_closings AFTER UPDATE ON transfer_shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_shift_closings', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_transfer_shift_closings AFTER DELETE ON transfer_shift_closings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_shift_closings', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_transfer_shift_closing_lines AFTER INSERT ON transfer_shift_closing_lines
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_shift_closing_lines', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_transfer_shift_closing_lines AFTER UPDATE ON transfer_shift_closing_lines
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_shift_closing_lines', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_transfer_shift_closing_lines AFTER DELETE ON transfer_shift_closing_lines
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('transfer_shift_closing_lines', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_device_blacklist AFTER INSERT ON device_blacklist
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('device_blacklist', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_device_blacklist AFTER UPDATE ON device_blacklist
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('device_blacklist', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_device_blacklist AFTER DELETE ON device_blacklist
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('device_blacklist', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_users AFTER INSERT ON users
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('users', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_users AFTER UPDATE ON users
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('users', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_users AFTER DELETE ON users
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('users', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_user_permissions AFTER INSERT ON user_permissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('user_permissions', NEW.user_id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_user_permissions AFTER UPDATE ON user_permissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('user_permissions', NEW.user_id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_user_permissions AFTER DELETE ON user_permissions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('user_permissions', OLD.user_id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_partners AFTER INSERT ON partners
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partners', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_partners AFTER UPDATE ON partners
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partners', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_partners AFTER DELETE ON partners
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partners', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_partner_transactions AFTER INSERT ON partner_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partner_transactions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_partner_transactions AFTER UPDATE ON partner_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partner_transactions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_partner_transactions AFTER DELETE ON partner_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partner_transactions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_partner_profit_distributions AFTER INSERT ON partner_profit_distributions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partner_profit_distributions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_partner_profit_distributions AFTER UPDATE ON partner_profit_distributions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partner_profit_distributions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_partner_profit_distributions AFTER DELETE ON partner_profit_distributions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('partner_profit_distributions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_expense_categories AFTER INSERT ON expense_categories
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('expense_categories', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_expense_categories AFTER UPDATE ON expense_categories
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('expense_categories', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_expense_categories AFTER DELETE ON expense_categories
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('expense_categories', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_safe_transaction_templates AFTER INSERT ON safe_transaction_templates
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transaction_templates', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_safe_transaction_templates AFTER UPDATE ON safe_transaction_templates
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transaction_templates', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_safe_transaction_templates AFTER DELETE ON safe_transaction_templates
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('safe_transaction_templates', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_bank_accounts AFTER INSERT ON bank_accounts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('bank_accounts', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_bank_accounts AFTER UPDATE ON bank_accounts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('bank_accounts', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_bank_accounts AFTER DELETE ON bank_accounts
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('bank_accounts', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_branches AFTER INSERT ON branches
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branches', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_branches AFTER UPDATE ON branches
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branches', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_branches AFTER DELETE ON branches
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('branches', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_i_settings AFTER INSERT ON settings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1) AND NEW.branch_id = 0
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('settings', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_settings AFTER UPDATE ON settings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1) AND NEW.branch_id = 0
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('settings', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_settings AFTER DELETE ON settings
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1) AND OLD.branch_id = 0
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('settings', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE INDEX idx_wt_to_branch ON warehouse_transfers(to_branch_id) WHERE to_branch_id IS NOT NULL;
CREATE INDEX idx_wt_request ON warehouse_transfers(request_id) WHERE request_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS "wallet_sms_transfers"(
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
CREATE INDEX idx_wallet_sms_status ON wallet_sms_transfers(status);
CREATE INDEX idx_wallet_sms_received ON wallet_sms_transfers(received_at);
CREATE INDEX idx_wallet_sms_transfers_branch ON wallet_sms_transfers(branch_id);
CREATE TRIGGER trg_branch_stamp_wallet_sms_transfers AFTER INSERT ON wallet_sms_transfers
              WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
              BEGIN UPDATE wallet_sms_transfers SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid; END;
CREATE TRIGGER trg_branch_guard_upd_wallet_sms_transfers BEFORE UPDATE ON wallet_sms_transfers
              WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
              BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح'); END;
CREATE TRIGGER trg_branch_guard_del_wallet_sms_transfers BEFORE DELETE ON wallet_sms_transfers
              WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
              BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح'); END;
CREATE TRIGGER trg_outbox_i_wallet_sms_transfers AFTER INSERT ON wallet_sms_transfers
                WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
                BEGIN
                  INSERT INTO sync_outbox (tbl, row_id, op, rev)
                  VALUES ('wallet_sms_transfers', NEW.id, 'I', 1)
                  ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                    op = excluded.op,
                    rev = sync_outbox.rev + 1;
                END;
CREATE TRIGGER trg_outbox_u_wallet_sms_transfers AFTER UPDATE ON wallet_sms_transfers
                WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
                BEGIN
                  INSERT INTO sync_outbox (tbl, row_id, op, rev)
                  VALUES ('wallet_sms_transfers', NEW.id, 'U', 1)
                  ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                    op = excluded.op,
                    rev = sync_outbox.rev + 1;
                END;
CREATE TRIGGER trg_outbox_d_wallet_sms_transfers AFTER DELETE ON wallet_sms_transfers
                WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
                BEGIN
                  INSERT INTO sync_outbox (tbl, row_id, op, rev)
                  VALUES ('wallet_sms_transfers', OLD.id, 'D', 1)
                  ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                    op = excluded.op,
                    rev = sync_outbox.rev + 1;
                END;
CREATE TABLE IF NOT EXISTS "warehouses" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  icon TEXT DEFAULT '📦',
  description TEXT,
  color TEXT DEFAULT '#3b82f6',
  target_page TEXT,
  is_active INTEGER DEFAULT 1,
  allow_negative INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
, is_storage_only INTEGER DEFAULT 0, storage_type TEXT NULL, branch_id INTEGER NOT NULL DEFAULT 1, UNIQUE(branch_id, name));
CREATE INDEX idx_warehouses_branch ON warehouses(branch_id);
CREATE TRIGGER trg_branch_stamp_warehouses AFTER INSERT ON warehouses
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
            BEGIN UPDATE warehouses SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid; END;
CREATE TRIGGER trg_branch_guard_upd_warehouses BEFORE UPDATE ON warehouses
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
            BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح'); END;
CREATE TRIGGER trg_branch_guard_del_warehouses BEFORE DELETE ON warehouses
            WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
            BEGIN SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح'); END;
CREATE TRIGGER trg_outbox_i_warehouses AFTER INSERT ON warehouses
              WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
              BEGIN
                INSERT INTO sync_outbox (tbl, row_id, op, rev)
                VALUES ('warehouses', NEW.id, 'I', 1)
                ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                  op = excluded.op, rev = sync_outbox.rev + 1;
              END;
CREATE TRIGGER trg_outbox_u_warehouses AFTER UPDATE ON warehouses
              WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
              BEGIN
                INSERT INTO sync_outbox (tbl, row_id, op, rev)
                VALUES ('warehouses', NEW.id, 'U', 1)
                ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                  op = excluded.op, rev = sync_outbox.rev + 1;
              END;
CREATE TRIGGER trg_outbox_d_warehouses AFTER DELETE ON warehouses
              WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
              BEGIN
                INSERT INTO sync_outbox (tbl, row_id, op, rev)
                VALUES ('warehouses', OLD.id, 'D', 1)
                ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL DO UPDATE SET
                  op = excluded.op, rev = sync_outbox.rev + 1;
              END;
CREATE VIEW v_warehouse_stats AS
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
WHERE w.is_active = 1
/* v_warehouse_stats(id,name,type,icon,color,total_items,total_value,low_stock_items) */;
CREATE UNIQUE INDEX idx_accessories_short_code
        ON accessories(branch_id, short_code)
        WHERE short_code IS NOT NULL AND is_active = 1
      ;
CREATE UNIQUE INDEX idx_devices_short_code
        ON devices(branch_id, short_code)
        WHERE short_code IS NOT NULL
      ;
CREATE UNIQUE INDEX idx_repair_parts_barcode ON repair_parts(branch_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX idx_sales_return_invoice
             ON sales(return_invoice_number) WHERE return_invoice_number IS NOT NULL;
CREATE INDEX idx_sales_buyer_supplier ON sales(buyer_supplier_id) WHERE buyer_supplier_id IS NOT NULL;
CREATE INDEX idx_accessory_movements_buyer_supplier ON accessory_movements(buyer_supplier_id) WHERE buyer_supplier_id IS NOT NULL;
CREATE INDEX idx_repair_parts_pos_sales_buyer_supplier ON repair_parts_pos_sales(buyer_supplier_id) WHERE buyer_supplier_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS "supplier_transactions"(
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
        );
CREATE INDEX idx_supplier_transactions_supplier ON supplier_transactions(supplier_id);
CREATE INDEX idx_supplier_transactions_branch ON supplier_transactions(branch_id);
CREATE TRIGGER trg_branch_stamp_supplier_transactions AFTER INSERT ON supplier_transactions
        WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND NEW.branch_id = 1 AND (SELECT branch_id FROM sync_control WHERE id = 1) <> 1
        BEGIN
          UPDATE supplier_transactions SET branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) WHERE rowid = NEW.rowid;
        END;
CREATE TRIGGER trg_branch_guard_upd_supplier_transactions BEFORE UPDATE ON supplier_transactions
        WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1) AND NOT (OLD.branch_id = 1 AND NEW.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))
        BEGIN
          SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — التعديل غير مسموح');
        END;
CREATE TRIGGER trg_branch_guard_del_supplier_transactions BEFORE DELETE ON supplier_transactions
        WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND OLD.branch_id <> (SELECT branch_id FROM sync_control WHERE id = 1)
        BEGIN
          SELECT RAISE(ABORT, 'هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
        END;
CREATE INDEX idx_repair_tickets_public_token ON repair_tickets(public_token);
CREATE INDEX idx_repair_tickets_warranty_parent ON repair_tickets(warranty_parent_id);
CREATE INDEX idx_repair_tickets_imei ON repair_tickets(imei_or_serial);
CREATE TABLE device_skus (
        sku_key    TEXT PRIMARY KEY,
        code       TEXT NOT NULL UNIQUE,
        type       TEXT,
        model      TEXT,
        storage    TEXT,
        ram        TEXT,
        condition  TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
CREATE INDEX idx_partner_tx_draw ON partner_transactions(partner_id, draw_month);
CREATE TABLE mobile_request_applied (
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
CREATE INDEX idx_mra_unacked ON mobile_request_applied(finished_at) WHERE ack_at IS NULL;
CREATE INDEX idx_mra_client  ON mobile_request_applied(client_request_id);
CREATE INDEX idx_mra_state   ON mobile_request_applied(state);
CREATE TABLE sync_touch (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      local_id INTEGER NOT NULL,
      op TEXT NOT NULL,
      day TEXT,
      branch_id INTEGER,
      client_id INTEGER,
      supplier_id INTEGER,
      ticket_id INTEGER,
      touched_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
CREATE INDEX idx_sync_touch_tbl ON sync_touch(table_name, touched_at);
CREATE INDEX idx_sync_touch_at ON sync_touch(touched_at);
CREATE TABLE sync_touched_days (
      branch_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      touched_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY (branch_id, day)
    );
CREATE TABLE sync_skipped_rows (
      table_name TEXT NOT NULL,
      local_id INTEGER NOT NULL,
      error TEXT,
      first_seen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      last_attempt_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 1,
      resolved_at TEXT,
      PRIMARY KEY (table_name, local_id)
    );
CREATE TABLE sync_kpis_local (
      branch_id INTEGER PRIMARY KEY,
      row_json TEXT NOT NULL,
      row_hash TEXT,
      computed_at TEXT NOT NULL,
      uploaded_at TEXT
    );
CREATE TRIGGER trg_sync_touch_v2_i_sales AFTER INSERT ON sales WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('sales', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.returned_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_sales AFTER UPDATE ON sales 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('sales', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.returned_at) AS d UNION SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.returned_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_sales AFTER DELETE ON sales 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('sales', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.returned_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_accessory_movements AFTER INSERT ON accessory_movements WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('accessory_movements', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.returned_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_accessory_movements AFTER UPDATE ON accessory_movements 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('accessory_movements', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.returned_at) AS d UNION SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.returned_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_accessory_movements AFTER DELETE ON accessory_movements 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('accessory_movements', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, OLD.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.returned_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_repair_parts_pos_sales AFTER INSERT ON repair_parts_pos_sales WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_parts_pos_sales', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.returned_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_repair_parts_pos_sales AFTER UPDATE ON repair_parts_pos_sales 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_parts_pos_sales', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.returned_at) AS d UNION SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.returned_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_repair_parts_pos_sales AFTER DELETE ON repair_parts_pos_sales 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_parts_pos_sales', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.returned_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_repair_payments AFTER INSERT ON repair_payments WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_payments', NEW.id, 'I', date(NEW.created_at), COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0),
              (SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = NEW.ticket_id), NULL, NEW.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0) AS b UNION SELECT COALESCE(NEW.branch_id, 0) WHERE COALESCE(NEW.branch_id, 0) <> 0) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_repair_payments AFTER UPDATE ON repair_payments 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_payments', NEW.id, 'U', date(NEW.created_at), COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0),
              (SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = NEW.ticket_id), NULL, NEW.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0) AS b UNION SELECT COALESCE(NEW.branch_id, 0) WHERE COALESCE(NEW.branch_id, 0) <> 0) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_repair_payments AFTER DELETE ON repair_payments 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_payments', OLD.id, 'D', date(OLD.created_at), COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = OLD.ticket_id), NULLIF(OLD.branch_id, 0), 0),
              (SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = OLD.ticket_id), NULL, OLD.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = OLD.ticket_id), NULLIF(OLD.branch_id, 0), 0) AS b UNION SELECT COALESCE(OLD.branch_id, 0) WHERE COALESCE(OLD.branch_id, 0) <> 0) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_repair_tickets AFTER INSERT ON repair_tickets WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_tickets', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NEW.id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.delivered_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = NEW.id) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_repair_tickets AFTER UPDATE ON repair_tickets 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_tickets', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NEW.id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.delivered_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = NEW.id UNION SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.delivered_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = OLD.id) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_repair_tickets AFTER DELETE ON repair_tickets 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_tickets', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, NULL, OLD.id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.delivered_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = OLD.id) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_repair_ticket_parts AFTER INSERT ON repair_ticket_parts WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_ticket_parts', NEW.id, 'I', date(NEW.created_at), COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0),
              (SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = NEW.ticket_id), NULL, NEW.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = NEW.ticket_id) dd, (SELECT COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0) AS b UNION SELECT COALESCE(NEW.branch_id, 0) WHERE COALESCE(NEW.branch_id, 0) <> 0) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_repair_ticket_parts AFTER UPDATE ON repair_ticket_parts 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_ticket_parts', NEW.id, 'U', date(NEW.created_at), COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0),
              (SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = NEW.ticket_id), NULL, NEW.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = NEW.ticket_id UNION SELECT date(OLD.created_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = OLD.ticket_id) dd, (SELECT COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = NEW.ticket_id), NULLIF(NEW.branch_id, 0), 0) AS b UNION SELECT COALESCE(NEW.branch_id, 0) WHERE COALESCE(NEW.branch_id, 0) <> 0) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_repair_ticket_parts AFTER DELETE ON repair_ticket_parts 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('repair_ticket_parts', OLD.id, 'D', date(OLD.created_at), COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = OLD.ticket_id), NULLIF(OLD.branch_id, 0), 0),
              (SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = OLD.ticket_id), NULL, OLD.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = OLD.ticket_id) dd, (SELECT COALESCE((SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = OLD.ticket_id), NULLIF(OLD.branch_id, 0), 0) AS b UNION SELECT COALESCE(OLD.branch_id, 0) WHERE COALESCE(OLD.branch_id, 0) <> 0) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_safe_transactions AFTER INSERT ON safe_transactions WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('safe_transactions', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              CASE WHEN NEW.reference_type IN ('client_payment','client_payout') THEN NEW.reference_id END, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_safe_transactions AFTER UPDATE ON safe_transactions 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('safe_transactions', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              CASE WHEN NEW.reference_type IN ('client_payment','client_payout') THEN NEW.reference_id END, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_safe_transactions AFTER DELETE ON safe_transactions 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('safe_transactions', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              CASE WHEN OLD.reference_type IN ('client_payment','client_payout') THEN OLD.reference_id END, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_cash_ledger AFTER INSERT ON cash_ledger WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('cash_ledger', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              CASE WHEN NEW.ref LIKE 'client_payment_%' THEN CAST(substr(NEW.ref, 16) AS INTEGER) END, CASE WHEN NEW.ref LIKE 'supplier_payment_%' THEN CAST(substr(NEW.ref, 18) AS INTEGER) END, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_cash_ledger AFTER UPDATE ON cash_ledger 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('cash_ledger', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              CASE WHEN NEW.ref LIKE 'client_payment_%' THEN CAST(substr(NEW.ref, 16) AS INTEGER) END, CASE WHEN NEW.ref LIKE 'supplier_payment_%' THEN CAST(substr(NEW.ref, 18) AS INTEGER) END, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_cash_ledger AFTER DELETE ON cash_ledger 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('cash_ledger', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              CASE WHEN OLD.ref LIKE 'client_payment_%' THEN CAST(substr(OLD.ref, 16) AS INTEGER) END, CASE WHEN OLD.ref LIKE 'supplier_payment_%' THEN CAST(substr(OLD.ref, 18) AS INTEGER) END, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_purchases AFTER INSERT ON purchases WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('purchases', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_purchases AFTER UPDATE ON purchases 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('purchases', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_purchases AFTER DELETE ON purchases 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('purchases', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, OLD.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_purchase_invoices AFTER INSERT ON purchase_invoices WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('purchase_invoices', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_purchase_invoices AFTER UPDATE ON purchase_invoices 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('purchase_invoices', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_purchase_invoices AFTER DELETE ON purchase_invoices 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('purchase_invoices', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              NULL, OLD.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_supplier_transactions AFTER INSERT ON supplier_transactions WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('supplier_transactions', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_supplier_transactions AFTER UPDATE ON supplier_transactions 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('supplier_transactions', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_supplier_transactions AFTER DELETE ON supplier_transactions 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('supplier_transactions', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              NULL, OLD.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_shift_closings AFTER UPDATE ON shift_closings 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('shift_closings', NEW.id, 'U', date(NEW.closed_at), COALESCE(NEW.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.closed_at) AS d UNION SELECT date(OLD.closed_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_shift_closings AFTER DELETE ON shift_closings 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('shift_closings', OLD.id, 'D', date(OLD.closed_at), COALESCE(OLD.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.closed_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_money_transfers AFTER INSERT ON money_transfers WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('money_transfers', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_money_transfers AFTER UPDATE ON money_transfers 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('money_transfers', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_money_transfers AFTER DELETE ON money_transfers 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('money_transfers', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_devices AFTER INSERT ON devices WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('devices', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.updated_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_devices AFTER UPDATE ON devices 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('devices', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.updated_at) AS d UNION SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.updated_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_devices AFTER DELETE ON devices 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('devices', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              NULL, OLD.supplier_id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.updated_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_client_payment_allocations AFTER INSERT ON client_payment_allocations WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('client_payment_allocations', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NEW.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_client_payment_allocations AFTER UPDATE ON client_payment_allocations 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('client_payment_allocations', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NEW.client_id, NULL, NEW.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_client_payment_allocations AFTER DELETE ON client_payment_allocations 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('client_payment_allocations', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              OLD.client_id, NULL, OLD.ticket_id);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_inventory_cost_changes AFTER INSERT ON inventory_cost_changes WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('inventory_cost_changes', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_inventory_cost_changes AFTER UPDATE ON inventory_cost_changes 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('inventory_cost_changes', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_inventory_cost_changes AFTER DELETE ON inventory_cost_changes 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('inventory_cost_changes', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_employee_attendance AFTER INSERT ON employee_attendance WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('employee_attendance', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.date) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_employee_attendance AFTER UPDATE ON employee_attendance 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('employee_attendance', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(NEW.date) AS d UNION SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.date) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_employee_attendance AFTER DELETE ON employee_attendance 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('employee_attendance', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              NULL, NULL, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d UNION SELECT date(OLD.date) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_i_suppliers AFTER INSERT ON suppliers WHEN NEW.created_at < datetime('now','localtime','-10 minutes')
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('suppliers', NEW.id, 'I', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_u_suppliers AFTER UPDATE ON suppliers 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('suppliers', NEW.id, 'U', date(NEW.created_at), COALESCE(NEW.branch_id, 0),
              NULL, NEW.id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(NEW.created_at) AS d UNION SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(NEW.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TRIGGER trg_sync_touch_v2_d_suppliers AFTER DELETE ON suppliers 
    BEGIN
      INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES ('suppliers', OLD.id, 'D', date(OLD.created_at), COALESCE(OLD.branch_id, 0),
              NULL, OLD.id, NULL);
      
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (SELECT date(OLD.created_at) AS d) dd, (SELECT COALESCE(OLD.branch_id, 0) AS b) bb
      WHERE dd.d IS NOT NULL AND dd.d < date('now','localtime','-2 days')
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;
    END;
CREATE TABLE cloud_members (
      user_id             TEXT PRIMARY KEY,
      role                TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'active',
      employee_id         INTEGER,
      desktop_user_id     INTEGER,
      display_name        TEXT,
      branch_id           INTEGER,
      permissions_json    TEXT NOT NULL DEFAULT '{}',
      permissions_version INTEGER NOT NULL DEFAULT 0,
      synced_at           TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
CREATE INDEX idx_cloud_members_employee ON cloud_members(employee_id);
CREATE INDEX idx_cloud_members_desktop_user ON cloud_members(desktop_user_id);
CREATE TABLE member_permissions_uploaded (
      local_id    INTEGER PRIMARY KEY,
      row_hash    TEXT NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
CREATE TABLE held_invoices (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id             INTEGER NOT NULL DEFAULT 1,
      kind                  TEXT NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale','purchase')),
      number                TEXT NOT NULL,
      status                TEXT NOT NULL DEFAULT 'open'
                            CHECK (status IN ('open','claimed','completed','cancelled','expired')),
      source                TEXT NOT NULL DEFAULT 'desktop' CHECK (source IN ('desktop','mobile','desktop_legacy')),
      seller_employee_id    INTEGER,
      seller_employee_name  TEXT,
      seller_user_id        TEXT,
      seller_role           TEXT,
      created_by_user_id    INTEGER,
      client_request_id     TEXT,
      mobile_request_id     TEXT,
      client_id             INTEGER,
      customer_name         TEXT,
      customer_phone        TEXT,
      subtotal              REAL NOT NULL DEFAULT 0,
      discount_total        REAL NOT NULL DEFAULT 0,
      global_discount       REAL NOT NULL DEFAULT 0,
      total                 REAL NOT NULL DEFAULT 0,
      suggested_payment     TEXT,
      notes                 TEXT,
      expires_at            TEXT,
      extend_count          INTEGER NOT NULL DEFAULT 0,
      expiry_warned_at      TEXT,
      claimed_by_user_id    INTEGER, claimed_by_name TEXT, claimed_at TEXT, claim_expires_at TEXT,
      completed_at          TEXT, invoice_number TEXT,
      result_ref            TEXT,
      cancelled_at          TEXT, cancelled_by_user_id INTEGER, cancelled_by_name TEXT, cancel_reason TEXT, cancel_source TEXT,
      expired_at            TEXT,
      qr_token              TEXT NOT NULL,
      purchase_meta         TEXT,
      created_at            TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at            TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      sync_dirty            INTEGER NOT NULL DEFAULT 1
    );
CREATE UNIQUE INDEX ux_held_branch_number ON held_invoices(branch_id, number);
CREATE UNIQUE INDEX ux_held_client_req   ON held_invoices(client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX idx_held_open    ON held_invoices(branch_id, status, expires_at) WHERE status IN ('open','claimed');
CREATE INDEX idx_held_dirty   ON held_invoices(sync_dirty) WHERE sync_dirty = 1;
CREATE INDEX idx_held_qr      ON held_invoices(qr_token);
CREATE INDEX idx_held_seller  ON held_invoices(seller_employee_id, created_at DESC);
CREATE TABLE held_invoice_items (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      held_invoice_id       INTEGER NOT NULL REFERENCES held_invoices(id) ON DELETE CASCADE,
      line_no               INTEGER NOT NULL,
      kind                  TEXT NOT NULL CHECK (kind IN ('device','accessory','repair_part')),
      item_id               INTEGER NOT NULL,
      label                 TEXT NOT NULL,
      imei1                 TEXT,
      qty                   REAL NOT NULL DEFAULT 1,
      price_mode            TEXT NOT NULL DEFAULT 'retail' CHECK (price_mode IN ('retail','wholesale')),
      base_price            REAL NOT NULL,
      unit_price            REAL NOT NULL,
      discount              REAL NOT NULL DEFAULT 0,
      discount_pct          REAL NOT NULL DEFAULT 0,
      extra_fees            REAL NOT NULL DEFAULT 0,
      notes                 TEXT,
      cart_extra            TEXT,
      reserved              INTEGER NOT NULL DEFAULT 1,
      dropped_at            TEXT, dropped_reason TEXT
    );
CREATE INDEX idx_hii_held ON held_invoice_items(held_invoice_id);
CREATE INDEX idx_hii_item ON held_invoice_items(kind, item_id) WHERE reserved = 1;
CREATE TABLE held_invoice_events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      held_invoice_id INTEGER NOT NULL REFERENCES held_invoices(id) ON DELETE CASCADE,
      event           TEXT NOT NULL,
      actor_user_id   INTEGER, actor_name TEXT, actor_source TEXT,
      details         TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
CREATE INDEX idx_hie_held ON held_invoice_events(held_invoice_id, id);
CREATE INDEX idx_devices_held ON devices(held_invoice_id) WHERE held_invoice_id IS NOT NULL;
CREATE TABLE invoice_notes (
        invoice_number TEXT PRIMARY KEY,
        note TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT DEFAULT (datetime('now', 'localtime'))
      );
CREATE INDEX idx_employee_salaries_period ON employee_salaries(employee_id, period_start);
CREATE TABLE stocktake_mobile_batches (
  batch_id      TEXT PRIMARY KEY,
  stocktake_id  INTEGER NOT NULL,
  request_id    TEXT,
  counted_by    TEXT,
  applied_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  result_json   TEXT NOT NULL
);
CREATE INDEX idx_stocktake_mobile_batches_stocktake ON stocktake_mobile_batches(stocktake_id);
CREATE INDEX idx_wa_queue_client ON whatsapp_send_queue(client_id, origin) WHERE client_id IS NOT NULL;
CREATE INDEX idx_wa_camp_recip_client ON whatsapp_campaign_recipients(client_id) WHERE client_id IS NOT NULL;
CREATE TABLE purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT UNIQUE NOT NULL,
    branch_id INTEGER NOT NULL,
    supplier_id INTEGER,
    supplier_name TEXT,
    supplier_phone TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sent','cancelled')),
    notes TEXT,
    show_prices INTEGER NOT NULL DEFAULT 1,
    est_total REAL,
    created_by TEXT,
    user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    sent_at TEXT,
    sent_count INTEGER NOT NULL DEFAULT 0,
    last_send_channel TEXT
  );
CREATE TABLE purchase_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL DEFAULT 0,
    item_kind TEXT NOT NULL CHECK(item_kind IN ('accessory','repair_part','device','free')),
    item_ref TEXT,
    name TEXT NOT NULL,
    details TEXT,
    qty REAL NOT NULL CHECK(qty > 0),
    last_cost REAL,
    source TEXT,
    notes TEXT
  );
CREATE INDEX idx_purchase_orders_branch_status ON purchase_orders(branch_id, status, created_at);
CREATE INDEX idx_purchase_order_items_order ON purchase_order_items(order_id);
CREATE INDEX idx_tw_movements_ref ON transfer_wallet_movements(ref);
CREATE UNIQUE INDEX idx_employee_deductions_rtp
               ON employee_deductions(repair_ticket_part_id) WHERE repair_ticket_part_id IS NOT NULL;
CREATE TABLE device_purchase_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    photo_count INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    attachments TEXT NOT NULL
  );
CREATE TABLE device_purchase_attachment_links (
    purchase_id INTEGER PRIMARY KEY,
    attachment_id INTEGER NOT NULL REFERENCES device_purchase_attachments(id) ON DELETE CASCADE
  );
CREATE INDEX idx_dpa_links_attachment ON device_purchase_attachment_links(attachment_id);
CREATE TRIGGER trg_dpa_purchase_deleted
      AFTER DELETE ON purchases
      WHEN EXISTS (SELECT 1 FROM device_purchase_attachment_links WHERE purchase_id = OLD.id)
      BEGIN
        DELETE FROM device_purchase_attachments
         WHERE id = (SELECT attachment_id FROM device_purchase_attachment_links WHERE purchase_id = OLD.id)
           AND NOT EXISTS (SELECT 1 FROM device_purchase_attachment_links l2
                            WHERE l2.attachment_id = device_purchase_attachments.id AND l2.purchase_id <> OLD.id);
        DELETE FROM device_purchase_attachment_links WHERE purchase_id = OLD.id;
      END;
CREATE TABLE safe_negative_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      safe_tx_id INTEGER,
      wallet_type TEXT,
      wallet_id INTEGER,
      balance_after REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
CREATE TRIGGER trg_safe_negative_block_ins_v3 AFTER INSERT ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND NEW.deleted_at IS NULL
    AND NEW.type IN ('withdrawal','purchase','expense','transfer')
    AND NEW.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') = 'block'
    AND ((CASE WHEN NEW.wallet_id IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = NEW.wallet_id
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash') AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_id = NEW.wallet_id
             OR (st.wallet_id IS NULL AND st.wallet_type = COALESCE(NEW.wallet_type, 'cash')
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id
                            AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer' AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash')), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_type = COALESCE(NEW.wallet_type, 'cash') OR (st.wallet_type IS NULL AND COALESCE(NEW.wallet_type, 'cash') = 'cash'))
    ) END) - NEW.amount) < -0.005
  BEGIN
    SELECT RAISE(ABORT, 'رصيد الخزنة غير كافٍ — الرصيد السالب ممنوع في الإعدادات (المحافظ ← الرصيد السالب في الخزنة والمحافظ)');
  END;
CREATE TRIGGER trg_safe_negative_block_upd_v3 AFTER UPDATE OF amount, type, wallet_type, wallet_id ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND NEW.deleted_at IS NULL
    AND NEW.type IN ('withdrawal','purchase','expense','transfer')
    AND NEW.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') = 'block'
    AND ((CASE WHEN NEW.wallet_id IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = NEW.wallet_id
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash') AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_id = NEW.wallet_id
             OR (st.wallet_id IS NULL AND st.wallet_type = COALESCE(NEW.wallet_type, 'cash')
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id
                            AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer' AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash')), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_type = COALESCE(NEW.wallet_type, 'cash') OR (st.wallet_type IS NULL AND COALESCE(NEW.wallet_type, 'cash') = 'cash'))
    ) END) - NEW.amount) < -0.005
  BEGIN
    SELECT RAISE(ABORT, 'رصيد الخزنة غير كافٍ — الرصيد السالب ممنوع في الإعدادات (المحافظ ← الرصيد السالب في الخزنة والمحافظ)');
  END;
CREATE TRIGGER trg_safe_negative_warn_ins_v3 AFTER INSERT ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND NEW.deleted_at IS NULL
    AND NEW.type IN ('withdrawal','purchase','expense','transfer')
    AND NEW.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') <> 'block'
    AND ((CASE WHEN NEW.wallet_id IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = NEW.wallet_id
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash') AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_id = NEW.wallet_id
             OR (st.wallet_id IS NULL AND st.wallet_type = COALESCE(NEW.wallet_type, 'cash')
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id
                            AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer' AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash')), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_type = COALESCE(NEW.wallet_type, 'cash') OR (st.wallet_type IS NULL AND COALESCE(NEW.wallet_type, 'cash') = 'cash'))
    ) END) - NEW.amount) < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (NEW.id, COALESCE(NEW.wallet_type, 'cash'), NEW.wallet_id, ROUND(((CASE WHEN NEW.wallet_id IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = NEW.wallet_id
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash') AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_id = NEW.wallet_id
             OR (st.wallet_id IS NULL AND st.wallet_type = COALESCE(NEW.wallet_type, 'cash')
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id
                            AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer' AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash')), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_type = COALESCE(NEW.wallet_type, 'cash') OR (st.wallet_type IS NULL AND COALESCE(NEW.wallet_type, 'cash') = 'cash'))
    ) END) - NEW.amount), 2));
  END;
CREATE TRIGGER trg_safe_negative_block_credit_upd_v3 AFTER UPDATE OF amount, type, wallet_type, wallet_id, target_wallet, target_wallet_id, deleted_at ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND OLD.deleted_at IS NULL
    AND OLD.type IN ('deposit','sale','transfer')
    AND OLD.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') = 'block'
    AND ((CASE WHEN (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
             OR (st.wallet_id IS NULL AND st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                            AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer' AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) OR (st.wallet_type IS NULL AND (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) = 'cash'))
    ) END) + (CASE WHEN NEW.deleted_at IS NOT NULL THEN 0
    WHEN NEW.type IN ('deposit','sale') AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.wallet_type, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN NEW.amount
    WHEN NEW.type = 'transfer' AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.target_wallet, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN NEW.amount
    WHEN NEW.type IN ('withdrawal','purchase','expense','transfer') AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.wallet_type, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN -NEW.amount
    ELSE 0 END)) < -0.005
  BEGIN
    SELECT RAISE(ABORT, 'رصيد الخزنة غير كافٍ — الرصيد السالب ممنوع في الإعدادات (المحافظ ← الرصيد السالب في الخزنة والمحافظ)');
  END;
CREATE TRIGGER trg_safe_negative_block_credit_del_v3 BEFORE DELETE ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND OLD.deleted_at IS NULL
    AND OLD.type IN ('deposit','sale','transfer')
    AND OLD.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') = 'block'
    AND (CASE WHEN (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
             OR (st.wallet_id IS NULL AND st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                            AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer' AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) OR (st.wallet_type IS NULL AND (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) = 'cash'))
    ) END) < -0.005
  BEGIN
    SELECT RAISE(ABORT, 'رصيد الخزنة غير كافٍ — الرصيد السالب ممنوع في الإعدادات (المحافظ ← الرصيد السالب في الخزنة والمحافظ)');
  END;
CREATE TRIGGER trg_safe_negative_warn_credit_upd_v3 AFTER UPDATE OF amount, type, wallet_type, wallet_id, target_wallet, target_wallet_id, deleted_at ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND OLD.deleted_at IS NULL
    AND OLD.type IN ('deposit','sale','transfer')
    AND OLD.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') <> 'block'
    AND ((CASE WHEN (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
             OR (st.wallet_id IS NULL AND st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                            AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer' AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) OR (st.wallet_type IS NULL AND (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) = 'cash'))
    ) END) + (CASE WHEN NEW.deleted_at IS NOT NULL THEN 0
    WHEN NEW.type IN ('deposit','sale') AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.wallet_type, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN NEW.amount
    WHEN NEW.type = 'transfer' AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.target_wallet, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN NEW.amount
    WHEN NEW.type IN ('withdrawal','purchase','expense','transfer') AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.wallet_type, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN -NEW.amount
    ELSE 0 END)) < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (OLD.id, (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END), (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END), ROUND(((CASE WHEN (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
             OR (st.wallet_id IS NULL AND st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                            AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer' AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) OR (st.wallet_type IS NULL AND (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) = 'cash'))
    ) END) + (CASE WHEN NEW.deleted_at IS NOT NULL THEN 0
    WHEN NEW.type IN ('deposit','sale') AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.wallet_type, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN NEW.amount
    WHEN NEW.type = 'transfer' AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.target_wallet, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN NEW.amount
    WHEN NEW.type IN ('withdrawal','purchase','expense','transfer') AND (((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)) OR ((CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NULL AND COALESCE(NEW.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) IS NULL AND COALESCE(NEW.wallet_type, 'cash') = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END))) THEN -NEW.amount
    ELSE 0 END)), 2));
  END;
CREATE TRIGGER trg_safe_negative_warn_credit_del_v3 BEFORE DELETE ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND OLD.deleted_at IS NULL
    AND OLD.type IN ('deposit','sale','transfer')
    AND OLD.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') <> 'block'
    AND (CASE WHEN (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
             OR (st.wallet_id IS NULL AND st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                            AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer' AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) OR (st.wallet_type IS NULL AND (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) = 'cash'))
    ) END) < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (OLD.id, (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END), (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END), ROUND((CASE WHEN (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END) AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
             OR (st.wallet_id IS NULL AND st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.target_wallet, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) ELSE COALESCE(OLD.wallet_id, (SELECT w.id FROM payment_wallets w WHERE w.type = COALESCE(OLD.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) LIMIT 1)) END)
                            AND w.type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> OLD.id
                         AND t.type = 'transfer' AND t.target_wallet = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> OLD.id
        AND (st.wallet_type = (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) OR (st.wallet_type IS NULL AND (CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END) = 'cash'))
    ) END), 2));
  END;
CREATE TRIGGER trg_safe_negative_warn_upd_v3 AFTER UPDATE OF amount, type, wallet_type, wallet_id ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = '__safe_guard_batch')
    AND NEW.deleted_at IS NULL
    AND NEW.type IN ('withdrawal','purchase','expense','transfer')
    AND NEW.amount > 0
    AND COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = 'safeNegativePolicy'), 'block') <> 'block'
    AND ((CASE WHEN NEW.wallet_id IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = NEW.wallet_id
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash') AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_id = NEW.wallet_id
             OR (st.wallet_id IS NULL AND st.wallet_type = COALESCE(NEW.wallet_type, 'cash')
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id
                            AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer' AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash')), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_type = COALESCE(NEW.wallet_type, 'cash') OR (st.wallet_type IS NULL AND COALESCE(NEW.wallet_type, 'cash') = 'cash'))
    ) END) - NEW.amount) < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (NEW.id, COALESCE(NEW.wallet_type, 'cash'), NEW.wallet_id, ROUND(((CASE WHEN NEW.wallet_id IS NOT NULL THEN (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = NEW.wallet_id
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash') AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_id = NEW.wallet_id
             OR (st.wallet_id IS NULL AND st.wallet_type = COALESCE(NEW.wallet_type, 'cash')
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = NEW.wallet_id
                            AND w.type = COALESCE(NEW.wallet_type, 'cash') AND w.is_default = 1 AND w.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1))))
    ) ELSE (
      SELECT COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN -st.amount
        ELSE 0 END), 0)
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND t.id <> NEW.id
                         AND t.type = 'transfer' AND t.target_wallet = COALESCE(NEW.wallet_type, 'cash')), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = (SELECT branch_id FROM sync_control WHERE id = 1) AND st.id <> NEW.id
        AND (st.wallet_type = COALESCE(NEW.wallet_type, 'cash') OR (st.wallet_type IS NULL AND COALESCE(NEW.wallet_type, 'cash') = 'cash'))
    ) END) - NEW.amount), 2));
  END;
CREATE TRIGGER trg_safe_period_lock_upd_v1 BEFORE UPDATE ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND EXISTS(
      SELECT 1 FROM safe_month_closings c
      WHERE c.branch_id = OLD.branch_id
        AND (c.reopened_at IS NULL OR c.reopened_at = '')
        AND date(OLD.created_at) <= date(c.period_to)
    )
  BEGIN
    SELECT RAISE(ABORT, 'الفترة مقفولة — الحركة دي في شهر متقفّل في الخزنة الرئيسية. افتح الشهر من صفحة الخزنة ← التقفيلات الأول');
  END;
CREATE TRIGGER trg_safe_period_lock_del_v1 BEFORE DELETE ON safe_transactions
  WHEN (SELECT applying FROM sync_control WHERE id = 1) = 0 AND EXISTS(
      SELECT 1 FROM safe_month_closings c
      WHERE c.branch_id = OLD.branch_id
        AND (c.reopened_at IS NULL OR c.reopened_at = '')
        AND date(OLD.created_at) <= date(c.period_to)
    )
  BEGIN
    SELECT RAISE(ABORT, 'الفترة مقفولة — الحركة دي في شهر متقفّل في الخزنة الرئيسية. افتح الشهر من صفحة الخزنة ← التقفيلات الأول');
  END;
CREATE INDEX idx_reminders_date ON reminders(reminder_date);
CREATE INDEX idx_reminders_status ON reminders(status);
CREATE TRIGGER update_warehouses_timestamp 
AFTER UPDATE ON warehouses
BEGIN
  UPDATE warehouses SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;
CREATE INDEX idx_settings_category ON settings(category);
CREATE INDEX idx_repair_tickets_created_at ON repair_tickets(created_at);
CREATE INDEX idx_repair_tickets_ticket_no ON repair_tickets(ticket_no);
CREATE INDEX idx_supplier_trans_created ON supplier_transactions(created_at);
CREATE INDEX idx_supplier_trans_type ON supplier_transactions(type);
CREATE TRIGGER trg_outbox_i_supplier_transactions AFTER INSERT ON supplier_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('supplier_transactions', NEW.id, 'I')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_u_supplier_transactions AFTER UPDATE ON supplier_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('supplier_transactions', NEW.id, 'U')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_outbox_d_supplier_transactions AFTER DELETE ON supplier_transactions
            WHEN (SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)
            BEGIN
              INSERT INTO sync_outbox (tbl, row_id, op)
              VALUES ('supplier_transactions', OLD.id, 'D')
              ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
              DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                            rev = sync_outbox.rev + 1;
            END;
CREATE TRIGGER trg_clients_updated_at
        AFTER UPDATE ON clients
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE clients
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;
CREATE TRIGGER trg_suppliers_updated_at
        AFTER UPDATE ON suppliers
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE suppliers
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;
CREATE TRIGGER trg_employees_updated_at
        AFTER UPDATE ON employees
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE employees
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;
CREATE TRIGGER trg_repair_parts_updated_at
        AFTER UPDATE ON repair_parts
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE repair_parts
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;
CREATE TRIGGER trg_accessories_updated_at
        AFTER UPDATE ON accessories
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE accessories
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;
CREATE TRIGGER trg_payment_wallets_updated_at
        AFTER UPDATE ON payment_wallets
        FOR EACH ROW
        WHEN NEW.updated_at IS OLD.updated_at OR NEW.updated_at IS NULL
        BEGIN
          UPDATE payment_wallets
          SET updated_at = datetime('now', 'localtime')
          WHERE id = NEW.id;
        END;


-- Migration 205 (4.3.1): repair-part archiving — stock arriving on an archived
-- part un-archives it (and cancels its pending cloud-delete tombstone), so
-- valuable stock is never hidden. Existing DBs get the same via
-- ensureRepairPartsArchive() in src/db/index.js.
CREATE TRIGGER trg_repair_parts_unarchive_on_stock AFTER UPDATE OF qty ON repair_parts
        WHEN NEW.qty > 0 AND NEW.is_active = 0 AND COALESCE((SELECT applying FROM sync_control WHERE id = 1), 0) = 0
        BEGIN
          UPDATE repair_parts SET is_active = 1 WHERE id = NEW.id;
          DELETE FROM pending_supabase_deletes WHERE table_name = 'sync_repair_parts' AND local_id = NEW.id;
        END;

-- Migration 206 (4.3.1): store listing tables — local only (not branch-owned,
-- not synced). photo_names is deliberately not in the CREATE: added by the
-- guard ALTER in ensureStoreSchema() on first open, like the reference.
-- Existing DBs get all of this via ensureStoreSchema() in src/db/migrations-431.js.
CREATE TABLE store_listings (
    kind TEXT NOT NULL CHECK(kind IN ('sku','device','accessory','part')),
    item_key TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0,
    store_price REAL,
    description TEXT,
    photo_count INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (kind, item_key)
  );
CREATE TABLE store_listing_photos (
    kind TEXT NOT NULL,
    item_key TEXT NOT NULL,
    attachments TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (kind, item_key)
  );
CREATE TABLE store_branch_info (
    branch_id INTEGER PRIMARY KEY,
    visible INTEGER NOT NULL DEFAULT 1,
    address TEXT,
    hours TEXT,
    whatsapp TEXT,
    map_url TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
CREATE INDEX idx_store_listings_published ON store_listings(kind, published);
CREATE TRIGGER trg_store_device_deleted
      AFTER DELETE ON devices
      BEGIN
        DELETE FROM store_listing_photos WHERE kind = 'device' AND item_key = CAST(OLD.id AS TEXT);
        DELETE FROM store_listings WHERE kind = 'device' AND item_key = CAST(OLD.id AS TEXT);
      END;
CREATE TRIGGER trg_store_accessory_deleted
      AFTER DELETE ON accessories
      BEGIN
        DELETE FROM store_listing_photos WHERE kind = 'accessory' AND item_key = CAST(OLD.id AS TEXT);
        DELETE FROM store_listings WHERE kind = 'accessory' AND item_key = CAST(OLD.id AS TEXT);
      END;
CREATE TRIGGER trg_store_part_deleted
      AFTER DELETE ON repair_parts
      BEGIN
        DELETE FROM store_listing_photos WHERE kind = 'part' AND item_key = CAST(OLD.id AS TEXT);
        DELETE FROM store_listings WHERE kind = 'part' AND item_key = CAST(OLD.id AS TEXT);
      END;
CREATE TRIGGER trg_store_device_left_stock
      AFTER UPDATE OF status ON devices
      WHEN NEW.status NOT IN ('in_stock', 'reserved') AND OLD.status IN ('in_stock', 'reserved')
      BEGIN
        DELETE FROM store_listing_photos WHERE kind = 'device' AND item_key = CAST(NEW.id AS TEXT);
        DELETE FROM store_listings WHERE kind = 'device' AND item_key = CAST(NEW.id AS TEXT);
      END;

-- Migration 207 (4.3.1): store reservation requests — local only.
-- Existing DBs get this via ensureStoreRequestsSchema() in src/db/migrations-431.js.
-- NOTE: tech_notify_outbox is intentionally absent from this dump and from
-- DB init; it is created lazily on first enqueue (src/main/tech-notify-outbox.js).
CREATE TABLE store_requests (
    id              TEXT PRIMARY KEY,
    code            TEXT NOT NULL,
    branch_id       INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK(kind IN ('sku','device','accessory')),
    item_key        TEXT NOT NULL,
    item_title      TEXT,
    item_price      REAL,
    customer_name   TEXT NOT NULL,
    customer_phone  TEXT NOT NULL,
    note            TEXT,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','expired')),
    status_reason   TEXT,
    created_at      TEXT,
    expires_at      TEXT,
    received_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    decided_at      TEXT,
    decided_by      INTEGER,
    decided_by_name TEXT,
    decision_note   TEXT,
    held_invoice_id INTEGER,
    hold_number     TEXT,
    hold_ref        TEXT,
    hold_expires_at TEXT,
    push_pending    INTEGER NOT NULL DEFAULT 0,
    push_error      TEXT,
    pushed_at       TEXT,
    updated_at      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
CREATE INDEX idx_store_requests_status ON store_requests(branch_id, status, created_at);
CREATE INDEX idx_store_requests_push ON store_requests(push_pending) WHERE push_pending = 1;
CREATE INDEX idx_store_requests_held ON store_requests(held_invoice_id) WHERE held_invoice_id IS NOT NULL;
