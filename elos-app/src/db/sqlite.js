'use strict';

const { DatabaseSync } = require('node:sqlite');

/**
 * محوّل رقيق فوق node:sqlite (المدمج في Node/Electron).
 *
 * لماذا لا better-sqlite3؟
 * وحدة أصلية (native) تُبنى لـ ABI واحد. Electron 45 يعمل بـ Node 24 / ABI 150،
 * ولا يوجد prebuilt له، وتجميعه من المصدر يحتاج سلسلة أدوات C++ كاملة.
 * node:sqlite مدمج في وقت التشغيل نفسه: لا تجميع، لا ABI، لا سلسلة أدوات،
 * ونفس المكتبة تعمل في الاختبارات وفي المنتج.
 *
 * الواجهة تُحاكي ما نستخدمه فقط: exec · prepare().get/all/run · pragma · close.
 */

class Statement {
  constructor(stmt) { this._s = stmt; }
  run(...params) { return this._s.run(...params); }
  get(...params) { return this._s.get(...params); }
  all(...params) { return this._s.all(...params); }
  /** صفًا صفًا بلا تحميل النتيجة كلها — لبصمات جداول النسخ الكبيرة. */
  iterate(...params) { return this._s.iterate(...params); }
}

class Db {
  constructor(file, opts = {}) {
    const { readonly = false } = opts;
    this.file = file;
    this.readonly = readonly;
    this._db = new DatabaseSync(file, { readOnly: readonly });
  }

  exec(sql) { this._db.exec(sql); }

  prepare(sql) { return new Statement(this._db.prepare(sql)); }

  /**
   * هل نحن داخل معاملة الآن؟ يقرأ الحالة من المحرّك نفسه لا من عدّاد عندنا،
   * فمن فتح `BEGIN` بيده (schema-build · lan-registry) يُرى أيضًا.
   *
   * لماذا يهم: `deleteWithTombstones` (المنقول حرفًا من الأصل) كان يسأل
   * `db.inTransaction` — خاصية better-sqlite3. غيابها هنا كان يجعل الشرط
   * كاذبًا دائمًا، فيُنادى `db.transaction` غير الموجود ⇒ 500 على أي حذف
   * حقيقي (t-RP-5). الخاصية موجودة في node:sqlite باسم `isTransaction`.
   */
  get inTransaction() { return this._db.isTransaction === true; }

  /**
   * pragma('user_version', {simple:true}) → قيمة واحدة
   * pragma('journal_mode = WAL')               → تنفيذ
   */
  pragma(expr, opts = {}) {
    if (opts.simple) {
      const row = this._db.prepare(`PRAGMA ${expr}`).get();
      if (!row) return undefined;
      return Object.values(row)[0];
    }
    this._db.exec(`PRAGMA ${expr}`);
    return undefined;
  }

  /**
   * db.function(name, opts, fn) — دوال SQL مخصّصة.
   *
   * `node:sqlite` يدعمها بنفس توقيع `better-sqlite3`، فالتسجيل في
   * `device-sku.js` (دالة `elos_sku_key`) يعمل بلا تعديل. غياب هذا الممر
   * كان يعني أن أي استعلام يستدعي الدالة يفشل بـ«no such function» — أي
   * أن أصناف الأجهزة لا تُجمَّع أصلًا.
   */
  function(name, opts, fn) { return this._db.function(name, opts, fn); }

  close() { this._db.close(); }
}

function open(file, opts) { return new Db(file, opts); }

module.exports = { Db, Statement, open, DatabaseSync };
