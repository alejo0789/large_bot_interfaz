// node --test tests/contactNamePersistence.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadConversationService(queryHandler) {
    const servicePath = path.resolve(__dirname, '../src/services/conversationService.js');
    const realRequire = createRequire(servicePath);
    const mocks = {
        '../config/database': { pool: { query: queryHandler } },
        './settingsService': { get: async () => 'false' }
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

function loadConversationsRoute({ updateResult }) {
    const routePath = path.resolve(__dirname, '../src/routes/conversations.js');
    const realRequire = createRequire(routePath);
    const handlers = {};
    const emitted = [];
    const router = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method,
        (url, ...callbacks) => { handlers[`${method} ${url}`] = callbacks.at(-1); }
    ]));
    const mocks = {
        express: { Router: () => router },
        '../middleware/errorHandler': realRequire('../middleware/errorHandler'),
        '../utils/tenantContext': { tenantContext: { getStore: () => ({ tenant: { slug: 'test-tenant' } }) } },
        '../services/conversationService': {
            updateContactName: async () => updateResult
        },
        '../services/messageService': {},
        '../services/n8nService': {}
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(routePath, 'utf8'), {
        module,
        exports: module.exports,
        require: name => Object.hasOwn(mocks, name) ? mocks[name] : realRequire(name),
        console: { log() {}, warn() {}, error() {} },
        process
    }, { filename: routePath });

    const reqBase = {
        app: {
            get: key => key === 'io'
                ? { to: room => ({ emit: (event, data) => emitted.push({ room, event, data }) }) }
                : null
        }
    };
    return { handlers, emitted, reqBase };
}

test('updateContactName normalizes Colombian phone and trims name', async () => {
    const calls = [];
    const service = loadConversationService(async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [{ phone: '+573001234567', contact_name: 'María López' }] };
    });

    const updated = await service.updateContactName('3001234567', '  María López  ');
    assert.equal(updated.phone, '+573001234567');
    assert.equal(updated.contact_name, 'María López');
    assert.equal(calls[0].params[0], 'María López');
    assert.deepEqual([...calls[0].params[1]], ['+573001234567', '3001234567']);
});

test('mergeConversation preserves custom contact_name from @lid into real phone', async () => {
    const queries = [];
    const service = loadConversationService(async (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('SELECT * FROM conversations WHERE phone = $1')) {
            if (params[0] === '123456789012345@lid') {
                return { rows: [{ phone: '123456789012345@lid', contact_name: 'Carlos Ruiz', status: 'active' }] };
            }
            if (params[0] === '+573009876543') {
                // First lookup: target exists with placeholder name; final lookup: updated name
                const selectTargetCount = queries.filter(q => q.params?.[0] === '+573009876543' && q.sql.includes('SELECT * FROM conversations')).length;
                return {
                    rows: [{
                        phone: '+573009876543',
                        contact_name: selectTargetCount === 1 ? 'Usuario 6543' : 'Carlos Ruiz'
                    }]
                };
            }
        }
        return { rows: [] };
    });

    const merged = await service.mergeConversation('123456789012345@lid', '+573009876543');
    assert.equal(merged.contact_name, 'Carlos Ruiz');
    const nameUpdate = queries.find(q => q.sql.includes('UPDATE conversations SET contact_name = $1'));
    assert.ok(nameUpdate);
    assert.deepEqual([...nameUpdate.params], ['Carlos Ruiz', '+573009876543']);
    const movedMsgs = queries.find(q => q.sql.includes('UPDATE messages SET conversation_phone = $1'));
    assert.deepEqual([...movedMsgs.params], ['+573009876543', '123456789012345@lid']);
    const deletedSource = queries.find(q => q.sql.includes('DELETE FROM conversations WHERE phone = $1'));
    assert.deepEqual([...deletedSource.params], ['123456789012345@lid']);
});

test('PUT /update-contact-name returns 404 when conversation is not found', async () => {
    const { handlers, reqBase } = loadConversationsRoute({ updateResult: null });
    await assert.rejects(
        () => new Promise((resolve, reject) => {
            handlers['put /update-contact-name'](
                { ...reqBase, body: { phone: '+573001112233', name: 'Ana' } },
                { json: resolve },
                reject
            );
        }),
        { statusCode: 404 }
    );
});

test('PUT /update-contact-name emits contact-name-updated on success', async () => {
    const { handlers, emitted, reqBase } = loadConversationsRoute({
        updateResult: { phone: '+573001112233', contact_name: 'Ana Gómez' }
    });
    const res = await new Promise((resolve, reject) => {
        handlers['put /update-contact-name'](
            { ...reqBase, body: { phone: '3001112233', name: 'Ana Gómez' } },
            { json: resolve },
            reject
        );
    });
    assert.equal(res.success, true);
    assert.deepEqual(JSON.parse(JSON.stringify(emitted)), [{
        room: 'tenant:test-tenant:conversations:list',
        event: 'contact-name-updated',
        data: { phone: '+573001112233', contact_name: 'Ana Gómez' }
    }]);
});
