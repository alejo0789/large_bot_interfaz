const express = require('express');
const path = require('path');
const { tenantContext } = require('../utils/tenantContext');
const svc = require('../services/appointmentReminderService');
const { upload } = require('../middleware/upload');
const { config } = require('../config/app');

const router = express.Router();

function getTenantSlug(req) {
    return req.tenant?.slug || req.headers['x-sede-slug'] || 'cali';
}

function getUserId(req) {
    return req.user?.id !== undefined && req.user?.id !== null
        ? String(req.user.id)
        : (req.user?.username || null);
}

router.get('/config', async (req, res) => {
    try {
        const reminderType = svc.normalizeReminderType(req.query.type);
        const config = await svc.getConfig(getTenantSlug(req), reminderType);
        return res.json({
            config,
            target_date: svc.getTargetDateForType(reminderType),
            tomorrow_date: svc.getTomorrowColombiaDateStr()
        });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

router.put('/config', async (req, res) => {
    try {
        const reminderType = svc.normalizeReminderType(req.body?.reminder_type || req.query.type);
        const config = await svc.upsertConfig(getTenantSlug(req), req.body || {}, getUserId(req), reminderType);
        return res.json({ ok: true, config });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

router.get('/preview', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const reminderType = svc.normalizeReminderType(req.query.type);
        const saved = await svc.getConfig(tenantSlug, reminderType);
        const targetDate = req.query.date || svc.getTargetDateForType(reminderType);
        const cfg = {
            ...saved,
            lizto_location_id: req.query.location_id !== undefined ? String(req.query.location_id) : saved.lizto_location_id,
            lizto_user_id: getUserId(req) || saved.lizto_user_id
        };
        const data = await svc.fetchAppointmentsForTenant(tenantSlug, cfg, targetDate);
        return res.json({ ok: true, ...data });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

router.post('/send-now', async (req, res) => {
    try {
        const tenant = tenantContext.getStore()?.tenant || req.tenant;
        if (!tenant) {
            return res.status(400).json({ error: 'Sede no resuelta.' });
        }
        const reminderType = svc.normalizeReminderType(req.body?.reminder_type || req.query.type);
        const saved = await svc.getConfig(tenant.slug, reminderType);
        const cfg = {
            ...saved,
            ...(req.body || {}),
            reminder_type: reminderType,
            lizto_user_id: getUserId(req) || saved.lizto_user_id
        };
        const isTest = Boolean(req.body?.test_phone);
        const result = await svc.sendRemindersForTenant(tenant, cfg, {
            isTest,
            testPhone: req.body?.test_phone || null
        });
        return res.json({ ok: true, ...result });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

router.post('/upload-image', upload.single('image'), async (req, res) => {
    try {
        if (!req.file || !req.file.path) {
            return res.status(400).json({ error: 'No se recibió ninguna imagen.' });
        }
        const relativePath = path.relative(config.uploadDir, req.file.path).replace(/\\/g, '/');
        const envBase =
            process.env.PUBLIC_API_URL ||
            process.env.BACKEND_URL ||
            (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '') ||
            (process.env.WEBHOOK_URL ? process.env.WEBHOOK_URL.replace('/evolution', '') : '');
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
        const host = req.headers['x-forwarded-host'] || req.get('host');
        const baseUrl = String(envBase || (host ? `${proto}://${host}` : config.publicUrl)).replace(/\/+$/, '');
        const imageUrl = `${baseUrl}/uploads/${relativePath}`;

        const reminderType = svc.normalizeReminderType(req.query.type || req.body?.reminder_type);
        await svc.upsertConfig(getTenantSlug(req), { confirmation_image_url: imageUrl }, getUserId(req), reminderType);
        return res.json({ ok: true, image_url: imageUrl });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

module.exports = router;
