'use strict';

/**
 * 🧵 خانات ماكينات الخياطة — `db/context.js:168` (Migration 172).
 *
 * كل الخانات nullable، فالعميل الذي لا يرسلها يكتب `NULL` كما خُلق العمود
 * أصلًا — لا صفرًا ولا نصًّا فارغًا. و`thread_count` رقم صحيح 1–20.
 *
 * وُضعت هنا لا في `context.js`: هذا المشروع لا يحمل `context`، والدوال هنا
 * **نقية بلا حالة** — تأخذ الجسم وتعيد الأعمدة، فلا تحتاج اتصالًا ولا إعدادًا.
 */

const MACHINE_FIELDS = ['machine_category', 'thread_count', 'power_type', 'needle_type', 'motor_condition'];

/**
 * أعمدة الماكينة من جسم الطلب.
 * @param {object|null} p
 * @returns {{machine_category: string|null, thread_count: number|null,
 *            power_type: string|null, needle_type: string|null, motor_condition: string|null}}
 */
function machineFields(p) {
  const src = p || {};
  const txt = (v) => (
    v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().slice(0, 60)
  );
  const n = parseInt(src.thread_count, 10);
  return {
    machine_category: txt(src.machine_category),
    // 0 أو سالب أو غير رقم ⇒ NULL لا 1: «لم يُحدَّد» ليست «خيط واحد».
    thread_count: Number.isFinite(n) && n > 0 ? Math.min(n, 20) : null,
    power_type: txt(src.power_type),
    needle_type: txt(src.needle_type),
    motor_condition: txt(src.motor_condition),
  };
}

module.exports = { MACHINE_FIELDS, machineFields };
