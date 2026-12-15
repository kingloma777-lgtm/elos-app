// db/locking.js
// ═══════════════════════════════════════════════════════════════════
// Record Locking System - نظام قفل السجلات (للاستخدام المتعدد عبر الشبكة)
// ═══════════════════════════════════════════════════════════════════

const activeLocks = new Map();
const LOCK_TIMEOUT = 5 * 60 * 1000;
const LOCK_CLEANUP_INTERVAL = 60 * 1000;

function acquireLock(resourceType, resourceId, session) {
  const lockKey = `${resourceType}:${resourceId}`;
  const existingLock = activeLocks.get(lockKey);

  if (existingLock) {
    if (existingLock.sessionId === session.sessionId) {
      existingLock.expiresAt = Date.now() + LOCK_TIMEOUT;
      return {
        acquired: true,
        message: 'تم تجديد القفل',
        lockId: lockKey
      };
    }

    if (Date.now() > existingLock.expiresAt) {
      activeLocks.delete(lockKey);
    } else {
      return {
        acquired: false,
        message: `هذا السجل مقفل حالياً بواسطة ${existingLock.username}`,
        lockedBy: existingLock.username,
        lockedAt: existingLock.acquiredAt
      };
    }
  }

  activeLocks.set(lockKey, {
    sessionId: session.sessionId || 'unknown',
    userId: session.userId,
    username: session.username,
    acquiredAt: Date.now(),
    expiresAt: Date.now() + LOCK_TIMEOUT
  });

  console.log(`[LOCK] Acquired: ${lockKey} by ${session.username}`);

  return {
    acquired: true,
    message: 'تم الحصول على القفل',
    lockId: lockKey
  };
}

function releaseLock(resourceType, resourceId, session) {
  const lockKey = `${resourceType}:${resourceId}`;
  const existingLock = activeLocks.get(lockKey);

  if (!existingLock) {
    return { released: true, message: 'لا يوجد قفل' };
  }

  if (existingLock.userId !== session.userId && session.role !== 'admin') {
    return {
      released: false,
      message: 'لا يمكنك تحرير قفل مستخدم آخر'
    };
  }

  activeLocks.delete(lockKey);
  console.log(`[LOCK] Released: ${lockKey} by ${session.username}`);

  return { released: true, message: 'تم تحرير القفل' };
}

function checkLock(resourceType, resourceId) {
  const lockKey = `${resourceType}:${resourceId}`;
  const existingLock = activeLocks.get(lockKey);

  if (!existingLock) {
    return { locked: false };
  }

  if (Date.now() > existingLock.expiresAt) {
    activeLocks.delete(lockKey);
    return { locked: false };
  }

  return {
    locked: true,
    lockedBy: existingLock.username,
    lockedAt: existingLock.acquiredAt,
    expiresAt: existingLock.expiresAt
  };
}

function releaseAllLocksForSession(sessionId) {
  let releasedCount = 0;

  for (const [lockKey, lock] of activeLocks.entries()) {
    if (lock.sessionId === sessionId) {
      activeLocks.delete(lockKey);
      releasedCount++;
    }
  }

  if (releasedCount > 0) {
    console.log(`[LOCK] Released ${releasedCount} locks for session ${sessionId.substring(0, 8)}...`);
  }

  return releasedCount;
}

function getActiveLocks() {
  const locks = [];

  for (const [lockKey, lock] of activeLocks.entries()) {
    if (Date.now() <= lock.expiresAt) {
      const [resourceType, resourceId] = lockKey.split(':');
      locks.push({
        resourceType,
        resourceId,
        username: lock.username,
        acquiredAt: lock.acquiredAt,
        expiresAt: lock.expiresAt,
        remainingTime: lock.expiresAt - Date.now()
      });
    }
  }

  return locks;
}

function cleanupExpiredLocks() {
  const now = Date.now();
  let cleanedCount = 0;

  for (const [lockKey, lock] of activeLocks.entries()) {
    if (now > lock.expiresAt) {
      activeLocks.delete(lockKey);
      cleanedCount++;
    }
  }

  if (cleanedCount > 0) {
    console.log(`[LOCK] Cleaned up ${cleanedCount} expired locks`);
  }
}

setInterval(cleanupExpiredLocks, LOCK_CLEANUP_INTERVAL);

module.exports = {
  acquireLock, releaseLock, checkLock,
  releaseAllLocksForSession, getActiveLocks, cleanupExpiredLocks,
  activeLocks, LOCK_TIMEOUT
};

