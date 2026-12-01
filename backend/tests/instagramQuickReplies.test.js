// node --test tests/instagramQuickReplies.test.js
// Exercise the actual routes without sending messages or connecting to a database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const routePath = path.resolve(__dirname, '../src/routes/messages.js');
const realRequire = createRequire(routePath);

function loadRoute({ failImage = false, failText = false } = {}) {
    const handlers = {}, calls = [], statuses = [], events = [];
    const router = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method,
        (url, ...callbacks) => { handlers[`${method} ${url}`] = callbacks.at(-1); }
    ]));
    const tenant = { id: 'test-id', slug: 'test', whatsapp_provider: 'official' };
    const db = { query: async () => ({ rows: [] }) };
    const mocks = {
        express: { Router: () => router },
        '../middleware/upload': {
            upload: { single: () => () => {} },
            getMediaType: mime => mime.startsWith('image/') ? 'image' : 'document',
            getUploadUrlFromFile: () => 'https://example.com/uploads/test/image.jpg'
        },
        '../middleware/optimizeMedia': () => {},
        '../middleware/apiKeyAuth': { requireApiKey: () => {} },
        '../utils/tenantContext': { tenantContext: { getStore: () => ({ tenant, db }) } },
        '../config/app': { config: { evolutionApiUrl: 'https://whatsapp.example.com' } },
        '../services/messageService': {
            create: async () => ({ id: 1 }),
            updateStatus: async (id, status) => { statuses.push(status); },
            updateWhatsappId: async (id, externalId, status) => { statuses.push(status); }
        },
        '../services/conversationService': {
            upsert: async () => {}, updateLastMessage: async () => {}, markAsRead: async () => {}
        },
        '../services/instagramService': {
            sendMessage: async (phone, text) => {
                calls.push({ platform: 'instagram', type: 'text', phone, text });
                if (failText) throw new Error('text rejected');
                return { success: true, messageId: 'ig-text' };
            },
            sendImage: async (phone, url) => {
                calls.push({ platform: 'instagram', type: 'image', phone, url });
                if (failImage) throw new Error('image rejected');
                return { success: true, messageId: 'ig-image' };
            }
        },
        '../services/whatsappFactory': {
            sendMedia: async () => {
                calls.push({ platform: 'whatsapp' });
                return { success: true, data: { messages: [{ id: 'wa-image' }] } };
            }
        },
        '../services/n8nService': {}, '../services/tiktokService': {},
        '../services/bulkMessageService': {}
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(routePath, 'utf8'), {
        module, exports: module.exports,
        require: name => Object.hasOwn(mocks, name) ? mocks[name] : realRequire(name),
        console: { log() {}, warn() {}, error() {} }, process, setTimeout
    }, { filename: routePath });
    module.exports.setSocketIO({ to: room => ({ emit: (event, data) => events.push({ room, event, data }) }) });
    return {
        calls, statuses, events,
        send: (overrides = {}, mimetype = 'image/jpeg') => new Promise((resolve, reject) => {
            handlers['post /send-file']({
                body: { phone: 'instagram_12345', caption: 'Respuesta rápida', ...overrides },
                file: { originalname: 'image.jpg', filename: 'image.jpg', mimetype, size: 123 }
            }, { json: resolve }, reject);
        }),
        sendText: () => new Promise((resolve, reject) => {
            handlers['post /send-message']({ body: { phone: 'instagram_12345', message: 'Respuesta rápida' } },
                { json: resolve }, reject);
        })
    };
}

test('Instagram quick reply sends text and image through Instagram, even for a WhatsApp official tenant', async () => {
    const route = loadRoute();
    const result = await route.send();
    assert.deepEqual(route.calls.map(c => c.platform), ['instagram', 'instagram']);
    assert.deepEqual(route.calls.map(c => c.type), ['text', 'image']);
    assert.equal(route.calls[0].phone, 'instagram_12345');
    assert.equal(result.newMessage.whatsapp_id, 'ig-image');
    assert.equal(result.result.imageSent, true);
    assert.equal(result.newMessage.status, 'sent');
});

test('image failure preserves delivered text and clears media in response and socket event', async () => {
    const route = loadRoute({ failImage: true });
    const result = await route.send();
    assert.equal(result.newMessage.status, 'sent');
    assert.equal(result.newMessage.media_url, null);
    assert.equal(result.newMessage.media_type, null);
    assert.equal(result.result.imageSent, false);
    assert.equal(result.result.imageError, 'image rejected');
    const emitted = route.events.find(e => e.event === 'agent-message').data;
    assert.equal(emitted.media_url, null);
    assert.equal(emitted.media_type, null);
});

test('failed image without caption returns an error and records failed status', async () => {
    const route = loadRoute({ failImage: true });
    await assert.rejects(route.send({ caption: '' }), { statusCode: 502 });
    assert.deepEqual(route.statuses, ['failed']);
});

test('text rejection records a failure instead of leaving the message sending', async () => {
    const route = loadRoute({ failText: true });
    await assert.rejects(route.send(), { statusCode: 502 });
    assert.deepEqual(route.statuses, ['failed']);
});

test('unsupported attachment without caption fails visibly', async () => {
    const route = loadRoute();
    await assert.rejects(route.send({ caption: ' ' }, 'application/pdf'), { statusCode: 502 });
    assert.equal(route.calls.length, 0);
});

test('WhatsApp media keeps using the configured WhatsApp provider', async () => {
    const route = loadRoute();
    const result = await route.send({ phone: '+573001234567' });
    assert.deepEqual(route.calls.map(c => c.platform), ['whatsapp']);
    assert.equal(result.newMessage.whatsapp_id, 'wa-image');
});

test('text-only quick reply uses the existing Instagram text route', async () => {
    const route = loadRoute();
    const result = await route.sendText();
    assert.equal(route.calls[0].type, 'text');
    assert.equal(result.newMessage.whatsapp_id, 'ig-text');
});
