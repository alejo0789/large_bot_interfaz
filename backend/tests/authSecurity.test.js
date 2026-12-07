// node --test tests/authSecurity.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadAuthService(queryHandler, bcryptOverrides = {}) {
    const servicePath = path.resolve(__dirname, '../src/services/authService.js');
    const realRequire = createRequire(servicePath);
    const mocks = {
        '../config/database': { dbManager: { masterPool: { query: queryHandler } } },
        bcrypt: {
            compare: bcryptOverrides.compare || (async (a, b) => a === b),
            hash: bcryptOverrides.hash || (async (pw) => `hashed:${pw}`)
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(servicePath, 'utf8'), {
        module,
        exports: module.exports,
        require: name => Object.hasOwn(mocks, name) ? mocks[name] : realRequire(name),
        console: { log() {}, warn() {}, error() {} },
        process
    }, { filename: servicePath });
    return module.exports;
}

function loadJwtAuth(verifyTokenImpl) {
    const mwPath = path.resolve(__dirname, '../src/middleware/jwtAuth.js');
    const realRequire = createRequire(mwPath);
    const mocks = {
        '../services/authService': { verifyToken: verifyTokenImpl }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(mwPath, 'utf8'), {
        module,
        exports: module.exports,
        require: name => Object.hasOwn(mocks, name) ? mocks[name] : realRequire(name),
        console: { log() {}, warn() {}, error() {} },
        process
    }, { filename: mwPath });
    return module.exports;
}

function loadAuthRoutes() {
    const routePath = path.resolve(__dirname, '../src/routes/auth.js');
    const realRequire = createRequire(routePath);
    const handlers = {};
    const router = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method,
        (url, ...callbacks) => { handlers[`${method} ${url}`] = callbacks.at(-1); }
    ]));
    const mocks = {
        express: { Router: () => router },
        '../middleware/errorHandler': realRequire('../middleware/errorHandler'),
        '../services/authService': {
            verifyToken: () => null,
            login: async () => ({ success: false, error: 'Usuario o contraseña incorrectos' })
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(routePath, 'utf8'), {
        module,
        exports: module.exports,
        require: name => Object.hasOwn(mocks, name) ? mocks[name] : realRequire(name),
        console: { log() {}, warn() {}, error() {} },
        process
    }, { filename: routePath });
    return handlers;
}

test('resetUserPassword rejects weak passwords like admin1234', async () => {
    const service = loadAuthService(async () => ({
        rows: [{ id: 1, username: 'admin', role: 'SUPER_ADMIN' }]
    }));
    const res = await service.resetUserPassword(1, 'admin1234', 'SUPER_ADMIN', 1);
    assert.equal(res.success, false);
    assert.equal(res.code, 400);
});

test('resetUserPassword blocks SEDE_ADMIN from changing SUPER_ADMIN password', async () => {
    const service = loadAuthService(async () => ({
        rows: [{ id: 1, username: 'admin', role: 'SUPER_ADMIN' }]
    }));
    const res = await service.resetUserPassword(1, 'StrongPass99', 'SEDE_ADMIN', 5);
    assert.equal(res.success, false);
    assert.equal(res.code, 403);
});

test('resetUserPassword allows SUPER_ADMIN with strong password', async () => {
    const queries = [];
    const service = loadAuthService(async (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('SELECT id, username, role FROM users')) {
            return { rows: [{ id: 7, username: 'operador1', role: 'OPERATOR' }] };
        }
        return { rows: [] };
    });
    const res = await service.resetUserPassword(7, 'Operador2026!', 'SUPER_ADMIN', 1);
    assert.equal(res.success, true);
    const updateQ = queries.find(q => q.sql.includes('UPDATE users SET password_hash'));
    assert.ok(updateQ);
    assert.equal(updateQ.params[0], 'hashed:Operador2026!');
    assert.equal(updateQ.params[1], 7);
});

test('updateAgent requires valid currentPassword when changing password', async () => {
    const service = loadAuthService(async () => ({
        rows: [{ username: 'admin', password_hash: 'Actual123' }]
    }));

    const missingCurrent = await service.updateAgent(1, { password: 'NewStrong99' });
    assert.equal(missingCurrent.success, false);

    const wrongCurrent = await service.updateAgent(1, { currentPassword: 'Wrong', password: 'NewStrong99' });
    assert.equal(wrongCurrent.success, false);

    const ok = await service.updateAgent(1, { currentPassword: 'Actual123', password: 'NewStrong99' });
    assert.equal(ok.success, true);
});

test('jwtAuth blocks cross-tenant access for non-SUPER_ADMIN users', () => {
    const jwtAuth = loadJwtAuth(() => ({
        id: 2,
        username: 'op_cali',
        role: 'OPERATOR',
        tenants: ['cali']
    }));

    let statusCode = null;
    let payload = null;
    let nextCalled = false;
    const req = {
        headers: { authorization: 'Bearer valid' },
        tenant: { slug: 'bogota' }
    };
    const res = {
        status(code) { statusCode = code; return this; },
        json(body) { payload = body; }
    };

    jwtAuth(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(statusCode, 403);
    assert.match(payload.error, /acceso/i);
});

test('POST /register and GET /agents require authentication', async () => {
    const handlers = loadAuthRoutes();
    await assert.rejects(
        () => new Promise((resolve, reject) => {
            handlers['post /register']({ headers: {}, body: {} }, { json: resolve }, reject);
        }),
        { statusCode: 401 }
    );
    await assert.rejects(
        () => new Promise((resolve, reject) => {
            handlers['get /agents']({ headers: {} }, { json: resolve }, reject);
        }),
        { statusCode: 401 }
    );
});
