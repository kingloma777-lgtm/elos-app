'use strict';

/**
 * فحص تحديثات الشبكة المحلية — `POST api/sync/check` (db.js:3579).
 *
 * هذا ليس مزامنة سحابية: عميل LAN يسأل السيرفر «إيه اتغيّر من آخر مرة؟»
 * فيردّ بطوابع آخر تعديل لكل جدول (ذاكرة العملية، `db/middleware.js:84-121`).
 * لا شبكة هنا ولا توكن ولا خدمة خارجية — حجبُه كـ«خدمة غائبة» كان خطأ:
 * الشاشة (`renderer/sync-client.js:81`) تنتظر الشكل ده بالحرف.
 *
 * الطوابع تُختم عند نجاح أي كتابة على مسار معروف (`autoMarkModified`،
 * db.js:43147) — أول نمط مطابق في ROUTE_TO_TABLE وحده، كما عندهم.
 */

const SYNC_TABLES = [
  'devices', 'clients', 'suppliers', 'sales', 'inventory_transactions',
  'repairs', 'accessories', 'accessory_movements', 'categories',
  'safe_transactions', 'cash_ledger', 'reminders', 'users',
  'repair_parts', 'repair_parts_movements', 'money_transfers',
];

const ROUTE_TO_TABLE = {
  devices: 'devices',
  'quick-add': 'devices',
  inventory: 'devices',
  clients: 'clients',
  suppliers: 'suppliers',
  sales: 'sales',
  pos: 'sales',
  'return-sale': 'sales',
  'cancel-sale': 'sales',
  'delete-sale': 'sales',
  repairs: 'repairs',
  accessories: 'accessories',
  'accessory-movements': 'accessory_movements',
  'accessory-sale': 'accessory_movements',
  categories: 'categories',
  'safe-transactions': 'safe_transactions',
  'cash-ledger': 'cash_ledger',
  reminders: 'reminders',
  users: 'users',
  'inventory-transactions': 'inventory_transactions',
  'repair-parts': 'repair_parts',
  'money-transfers': 'money_transfers',
  'repair-parts-sales': 'repair_parts_movements',
  'repair-parts-movements': 'repair_parts_movements',
};

function createSyncCheck() {
  const tableLastModified = new Map();

  function markTableModified(tableName) {
    tableLastModified.set(tableName, Date.now());
  }

  function getLastModifiedTimestamps() {
    const timestamps = {};
    for (const table of SYNC_TABLES) {
      timestamps[table] = tableLastModified.get(table) || 0;
    }
    return timestamps;
  }

  function hasUpdates(clientTimestamps) {
    const updates = [];
    for (const table of SYNC_TABLES) {
      const serverTime = tableLastModified.get(table) || 0;
      const clientTime = clientTimestamps[table] || 0;
      if (serverTime > clientTime) {
        updates.push({ table, serverTime, clientTime });
      }
    }
    return updates;
  }

  function autoMarkModified(route, method, responseStatus) {
    if (method === 'GET' || responseStatus >= 400) return;
    for (const [routePattern, tableName] of Object.entries(ROUTE_TO_TABLE)) {
      if (route.includes(routePattern)) {
        markTableModified(tableName);
        return;
      }
    }
  }

  /** جسم `api/sync/check` — يرمي كما يرمي الأصل على جسم null، والجسر يترجم. */
  function check(payload) {
    const clientTimestamps = payload.timestamps || {};
    const updates = hasUpdates(clientTimestamps);
    return {
      hasUpdates: updates.length > 0,
      updates,
      serverTimestamps: getLastModifiedTimestamps(),
    };
  }

  return { check, markTableModified, getLastModifiedTimestamps, hasUpdates, autoMarkModified };
}

module.exports = { createSyncCheck, SYNC_TABLES, ROUTE_TO_TABLE };
