'use strict';
// Tiny HTTP session helper for the scripted sessions. It boots the real Express
// app on an ephemeral port, talks to it over loopback with a cookie jar, and
// prints what happened. Nothing is mocked except the clock, where stated.
const app = require('../../src/app');

async function startServer() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function newJar() {
  const jar = new Map();
  return {
    header() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    absorb(res) {
      const cookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : [res.headers.get('set-cookie')].filter(Boolean);
      for (const cookie of cookies) {
        const pair = cookie.split(';')[0];
        const eq = pair.indexOf('=');
        if (eq < 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (value === '' || /expires=Thu, 01 Jan 1970/i.test(cookie)) jar.delete(name);
        else jar.set(name, value);
      }
    },
    get(name) {
      return jar.get(name);
    },
  };
}

function createClient(baseUrl, jar = newJar()) {
  async function request(path, { method = 'GET', form, json, follow = true } = {}) {
    let body;
    if (form) body = new URLSearchParams(form).toString();
    else if (json) body = JSON.stringify(json);

    let url = path.startsWith('http') ? path : baseUrl + path;
    for (let hop = 0; hop < 6; hop += 1) {
      // Rebuilt every hop: a redirect after login must carry the cookie that
      // the login response just set.
      const headers = {};
      if (jar.header()) headers.cookie = jar.header();
      if (hop === 0 && form) headers['content-type'] = 'application/x-www-form-urlencoded';
      if (hop === 0 && json) headers['content-type'] = 'application/json';

      const res = await fetch(url, {
        method: hop === 0 ? method : 'GET',
        headers,
        body: hop === 0 ? body : undefined,
        redirect: 'manual',
      });
      jar.absorb(res);
      const location = res.headers.get('location');
      if (follow && location && res.status >= 300 && res.status < 400) {
        url = new URL(location, url).toString();
        continue;
      }
      const text = await res.text();
      let parsed = null;
      if ((res.headers.get('content-type') || '').includes('application/json')) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      return { status: res.status, headers: res.headers, text, json: parsed, url };
    }
    throw new Error('too many redirects');
  }
  return { request, jar };
}

// Extract a CSRF token from a rendered form.
function csrfFrom(html) {
  const match = /name="_csrf" value="([^"]+)"/.exec(html || '');
  return match ? match[1] : null;
}

const out = [];
function say(line = '') {
  out.push(line);
  console.log(line);
}
function step(n, title) {
  say('');
  say(`── ${n}. ${title} ${'─'.repeat(Math.max(0, 58 - title.length))}`);
}
function row(key, value) {
  say(`   ${String(key).padEnd(24)} ${value}`);
}
function collect() {
  return out.join('\n');
}

module.exports = { startServer, createClient, newJar, csrfFrom, say, step, row, collect };
