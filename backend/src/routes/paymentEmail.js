const express = require('express');
const crypto = require('crypto');
const { dbManager } = require('../config/database');
const { tenantContext } = require('../utils/tenantContext');
const svc = require('../services/paymentEmailService');
const dailyReportSvc = require('../services/paymentDailyReportService');

const publicRouter = express.Router();
const protectedRouter = express.Router();

// One-shot OAuth state cache: state -> { tenantSlug, userId, expiresAt }
const stateCache = new Map();
const STATE_TTL_MS = 10 * 60 * 1000;

function rememberState(state, tenantSlug, userId) {
    const now = Date.now();
    for (const [k, v] of stateCache) {
        if (now > v.expiresAt) stateCache.delete(k);
    }
    stateCache.set(state, { tenantSlug, userId, expiresAt: now + STATE_TTL_MS });
}

function consumeState(state) {
    const entry = stateCache.get(state);
    if (!entry) return null;
    stateCache.delete(state);
    if (Date.now() > entry.expiresAt) return null;
    return entry;
}

function closePopupHtml(res, { success, message, provider }) {
    const color = success ? '#0f766e' : '#b91c1c';
    const icon = success ? '✓' : '✗';
    const label = provider === 'outlook' ? 'Outlook' : 'Gmail';
    const payload = JSON.stringify({
        type: `${provider}_oauth_complete`,
        success,
        message
    });
    const safeMsg = String(message || '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

    res.set('Content-Type', 'text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><title>${label} OAuth</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#111827">
  <div style="text-align:center;padding:32px;background:#fff;border-radius:14px;box-shadow:0 4px 24px rgba(0,0,0,.08);max-width:420px">
    <div style="font-size:44px;color:${color};margin-bottom:12px">${icon}</div>
    <p style="font-size:15px;line-height:1.5;margin:0 0 16px">${safeMsg}</p>
    <p style="font-size:12px;color:#64748b;margin:0">Esta ventana se cerrará automáticamente.</p>
  </div>
  <script>
    try { if (window.opener) window.opener.postMessage(${payload}, '*'); } catch (_) {}
    setTimeout(function() { window.close(); }, 1500);
  </script>
</body></html>`);
}

function getTenantSlug(req) {
    return req.tenant?.slug || req.headers['x-sede-slug'] || 'cali';
}

async function ensureTemplateForSlug(tenantSlug) {
    try {
        const { rows } = await dbManager.masterPool.query(
            `SELECT id, slug, name, whatsapp_provider, wa_phone_number_id, wa_access_token, wa_business_account_id
             FROM tenants WHERE slug = $1 LIMIT 1`,
            [tenantSlug]
        );
        const tenant = rows[0];
        if (tenant && tenant.whatsapp_provider === 'official' && tenant.wa_business_account_id && tenant.wa_access_token) {
            await dailyReportSvc.ensureDailyReportMetaTemplate(tenant);
        }
    } catch (err) {
        console.warn(`⚠️ [DailyReport] No se pudo auto-crear plantilla Meta al vincular correo (${tenantSlug}):`, err.message);
    }
}

// ─── Public OAuth Callbacks (no JWT) ──────────────────────────────────────────

publicRouter.get('/gmail/callback', async (req, res) => {
    const { code, state, error, error_description } = req.query;
    if (error) {
        return closePopupHtml(res, {
            success: false,
            provider: 'gmail',
            message: `Google canceló la autorización: ${error_description || error}`
        });
    }
    const entry = consumeState(state);
    if (!entry) {
        return closePopupHtml(res, {
            success: false,
            provider: 'gmail',
            message: 'La sesión de autorización expiró o ya fue usada. Intenta de nuevo.'
        });
    }
    try {
        await svc.ensureEmailAccountsTable();
        const tokens = await svc.exchangeGmailCode(code, req);
        if (!tokens.refresh_token) {
            return closePopupHtml(res, {
                success: false,
                provider: 'gmail',
                message: 'Google no devolvió refresh_token. Revoca el acceso en myaccount.google.com/permissions y vuelve a conectar.'
            });
        }
        const info = await svc.fetchGmailUserInfo(tokens.access_token);
        const email = info.email || 'Cuenta Gmail';
        await dbManager.masterPool.query(
            `INSERT INTO payment_email_accounts (tenant_slug, gmail_email, gmail_refresh_token_enc, gmail_connected_at, updated_at)
             VALUES ($1, $2, $3, NOW(), NOW())
             ON CONFLICT (tenant_slug) DO UPDATE SET
               gmail_email = EXCLUDED.gmail_email,
               gmail_refresh_token_enc = EXCLUDED.gmail_refresh_token_enc,
               gmail_connected_at = NOW(),
               updated_at = NOW()`,
            [entry.tenantSlug, email, svc.encrypt(tokens.refresh_token)]
        );
        await ensureTemplateForSlug(entry.tenantSlug);
        return closePopupHtml(res, {
            success: true,
            provider: 'gmail',
            message: `Gmail conectado (${email}) para la sede ${entry.tenantSlug}.`
        });
    } catch (err) {
        return closePopupHtml(res, {
            success: false,
            provider: 'gmail',
            message: err.message
        });
    }
});

publicRouter.get('/outlook/callback', async (req, res) => {
    const { code, state, error, error_description } = req.query;
    if (error) {
        return closePopupHtml(res, {
            success: false,
            provider: 'outlook',
            message: `Microsoft canceló la autorización: ${error_description || error}`
        });
    }
    const entry = consumeState(state);
    if (!entry) {
        return closePopupHtml(res, {
            success: false,
            provider: 'outlook',
            message: 'La sesión de autorización expiró o ya fue usada. Intenta de nuevo.'
        });
    }
    try {
        await svc.ensureEmailAccountsTable();
        const tokens = await svc.exchangeOutlookCode(code, req);
        if (!tokens.refresh_token) {
            return closePopupHtml(res, {
                success: false,
                provider: 'outlook',
                message: 'Microsoft no devolvió refresh_token. Intenta desconectar y volver a autorizar.'
            });
        }
        const info = await svc.fetchOutlookUserInfo(tokens.access_token);
        const email = info.mail || info.userPrincipalName || 'Cuenta Outlook';
        await dbManager.masterPool.query(
            `INSERT INTO payment_email_accounts (tenant_slug, outlook_email, outlook_refresh_token_enc, outlook_connected_at, updated_at)
             VALUES ($1, $2, $3, NOW(), NOW())
             ON CONFLICT (tenant_slug) DO UPDATE SET
               outlook_email = EXCLUDED.outlook_email,
               outlook_refresh_token_enc = EXCLUDED.outlook_refresh_token_enc,
               outlook_connected_at = NOW(),
               updated_at = NOW()`,
            [entry.tenantSlug, email, svc.encrypt(tokens.refresh_token)]
        );
        await ensureTemplateForSlug(entry.tenantSlug);
        return closePopupHtml(res, {
            success: true,
            provider: 'outlook',
            message: `Outlook conectado (${email}) para la sede ${entry.tenantSlug}.`
        });
    } catch (err) {
        return closePopupHtml(res, {
            success: false,
            provider: 'outlook',
            message: err.message
        });
    }
});

// ─── Protected Sede Routes (require tenantMiddleware + jwtAuth) ────────────────

protectedRouter.get('/status', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const row = await svc.getAccountRow(tenantSlug);
        const gCreds = svc.getGoogleCreds();
        const mCreds = svc.getMicrosoftCreds();

        return res.json({
            tenant_slug: tenantSlug,
            google_configured: Boolean(gCreds.clientId && gCreds.clientSecret),
            microsoft_configured: Boolean(mCreds.clientId && mCreds.clientSecret),
            senders: row?.email_senders || svc.DEFAULT_EMAIL_SENDERS,
            gmail: {
                connected: Boolean(row?.gmail_refresh_token_enc),
                email: row?.gmail_email || null,
                connected_at: row?.gmail_connected_at || null,
                last_checked_at: row?.gmail_last_checked_at || null
            },
            outlook: {
                connected: Boolean(row?.outlook_refresh_token_enc),
                email: row?.outlook_email || null,
                connected_at: row?.outlook_connected_at || null,
                last_checked_at: row?.outlook_last_checked_at || null
            }
        });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.get('/gmail/authorize', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const state = crypto.randomBytes(32).toString('base64url');
        rememberState(state, tenantSlug, req.user?.id || null);
        const url = svc.buildGmailAuthorizeUrl(state, req);
        return res.json({ url });
    } catch (err) {
        return res.status(400).json({ error: err.message });
    }
});

protectedRouter.get('/outlook/authorize', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const state = crypto.randomBytes(32).toString('base64url');
        rememberState(state, tenantSlug, req.user?.id || null);
        const url = svc.buildOutlookAuthorizeUrl(state, req);
        return res.json({ url });
    } catch (err) {
        return res.status(400).json({ error: err.message });
    }
});

protectedRouter.post('/gmail/disconnect', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        await svc.ensureEmailAccountsTable();
        await dbManager.masterPool.query(
            `UPDATE payment_email_accounts
             SET gmail_email = NULL, gmail_refresh_token_enc = NULL, gmail_connected_at = NULL, updated_at = NOW()
             WHERE tenant_slug = $1`,
            [tenantSlug]
        );
        return res.json({ ok: true });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.post('/outlook/disconnect', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        await svc.ensureEmailAccountsTable();
        await dbManager.masterPool.query(
            `UPDATE payment_email_accounts
             SET outlook_email = NULL, outlook_refresh_token_enc = NULL, outlook_connected_at = NULL, updated_at = NOW()
             WHERE tenant_slug = $1`,
            [tenantSlug]
        );
        return res.json({ ok: true });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.put('/senders', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const senders = String(req.body?.senders || '').trim();
        await svc.ensureEmailAccountsTable();
        await dbManager.masterPool.query(
            `INSERT INTO payment_email_accounts (tenant_slug, email_senders, updated_at)
             VALUES ($1, $2, NOW())
             ON CONFLICT (tenant_slug) DO UPDATE SET email_senders = EXCLUDED.email_senders, updated_at = NOW()`,
            [tenantSlug, senders || null]
        );
        return res.json({ ok: true, senders: senders || svc.DEFAULT_EMAIL_SENDERS });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.post('/sync', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const dbPool = tenantContext.getStore()?.db;
        if (!dbPool) {
            return res.status(500).json({ error: 'Sin conexión a base de datos de la sede.' });
        }
        const result = await svc.syncTenantMailbox(tenantSlug, dbPool);
        return res.json({ ok: true, ...result });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.get('/daily-report', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const config = await dailyReportSvc.getConfig(tenantSlug);
        return res.json({ config });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.put('/daily-report', async (req, res) => {
    try {
        const tenantSlug = getTenantSlug(req);
        const userId = req.user?.id !== undefined && req.user?.id !== null
            ? String(req.user.id)
            : (req.user?.username || null);
        const config = await dailyReportSvc.upsertConfig(tenantSlug, req.body || {}, userId);
        return res.json({ ok: true, config });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.post('/daily-report/create-template', async (req, res) => {
    try {
        const tenant = tenantContext.getStore()?.tenant || req.tenant;
        if (!tenant) {
            return res.status(400).json({ error: 'Sede no resuelta.' });
        }
        const result = await dailyReportSvc.ensureDailyReportMetaTemplate(tenant);
        return res.json({ ok: true, ...result });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

protectedRouter.post('/daily-report/test', async (req, res) => {
    try {
        const tenant = tenantContext.getStore()?.tenant || req.tenant;
        if (!tenant) {
            return res.status(400).json({ error: 'Sede no resuelta.' });
        }
        const userId = req.user?.id !== undefined && req.user?.id !== null
            ? String(req.user.id)
            : (req.user?.username || null);
        const saved = await dailyReportSvc.getConfig(tenant.slug);
        const testConfig = {
            ...saved,
            ...(req.body || {}),
            lizto_user_id: userId || saved.lizto_user_id
        };
        const summary = await dailyReportSvc.sendDailyReportForTenant(tenant, testConfig, { isTest: true });
        return res.json({ ok: true, summary });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

module.exports = { publicRouter, protectedRouter };
