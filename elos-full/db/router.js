// db/router.js
// ═══════════════════════════════════════════════════════════════════
// Route Dispatcher - بديل الـ if/else العملاق في handleProtocolRequest
// ═══════════════════════════════════════════════════════════════════

class Router {
  constructor() {
    // exact routes: Map<"METHOD:route", handler>
    this._exact = new Map();
    // prefix routes: Array<{ method, prefix, handler }> (checked in order)
    this._prefix = [];
  }

  /**
   * Register an exact route match
   * @param {string} method - HTTP method (GET, POST, PUT, DELETE, or '*' for any)
   * @param {string} route - exact route string
   * @param {Function} handler - async (req, url, route) => Response
   */
  add(method, route, handler) {
    const key = `${method.toUpperCase()}:${route.toLowerCase()}`;
    this._exact.set(key, handler);
  }

  /**
   * Register a prefix-based route match
   * @param {string} method - HTTP method or '*'
   * @param {string} prefix - route prefix to match
   * @param {Function} handler - async (req, url, route) => Response
   */
  addPrefix(method, prefix, handler) {
    this._prefix.push({ method: method.toUpperCase(), prefix: prefix.toLowerCase(), handler });
  }

  /**
   * Register multiple routes at once (convenience)
   * @param {Array} routes - [{ method, route, handler, prefix? }]
   */
  addMany(routes) {
    for (const r of routes) {
      if (r.prefix) {
        this.addPrefix(r.method, r.prefix, r.handler);
      } else {
        this.add(r.method, r.route, r.handler);
      }
    }
  }

  /**
   * Find a handler for the given method and route
   * @param {string} method - HTTP method
   * @param {string} route - parsed route string
   * @returns {Function|null} handler or null
   */
  find(method, route) {
    // 1. Try exact match with specific method
    const exactKey = `${method}:${route}`;
    if (this._exact.has(exactKey)) return this._exact.get(exactKey);

    // 2. Try exact match with wildcard method
    const wildcardKey = `*:${route}`;
    if (this._exact.has(wildcardKey)) return this._exact.get(wildcardKey);

    // 3. Try prefix matches
    for (const p of this._prefix) {
      if ((p.method === method || p.method === '*') && route.startsWith(p.prefix)) {
        return p.handler;
      }
    }

    return null;
  }

  /**
   * Parse URL into route string (same logic as original handleProtocolRequest)
   */
  static parseRoute(url) {
    return (url.hostname + url.pathname).replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase();
  }
}

module.exports = Router;

