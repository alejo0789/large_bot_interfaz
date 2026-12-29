const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const { pool, dbManager } = require('../config/database');
const { tenantContext } = require('../utils/tenantContext');

const router = express.Router();

const LIZTO_SERVICE_URL = (process.env.LIZTO_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const LIZTO_INTERNAL_API_KEY = (process.env.LIZTO_INTERNAL_API_KEY || '').trim();
const RAW_SECRET = process.env.LIZTO_CREDENTIALS_KEY || process.env.JWT_SECRET || 'lizto_fallback_dev_key';

if (!process.env.LIZTO_CREDENTIALS_KEY) {
    console.warn('⚠️ LIZTO_CREDENTIALS_KEY no está definida; usando JWT_SECRET como respaldo para cifrar credenciales Lizto.');
}

const ENC_KEY = crypto.createHash('sha256').update(String(RAW_SECRET)).digest();

// In-memory cache of active microservice session tokens keyed by `${userId}:${tenantSlug}`
const sessionTokens = new Map();

let tableReady = false;
async function ensureCredentialsTable() {
    if (tableReady) return;
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS lizto_credentials (
            user_id VARCHAR(120) NOT NULL,
            tenant_slug VARCHAR(120) NOT NULL,
            lizto_email VARCHAR(255) NOT NULL,
            lizto_password_enc TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, tenant_slug)
        )
    `);
    tableReady = true;
}

let mappingsTableReady = false;
async function ensureMappingsTable() {
    if (mappingsTableReady) return;
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS lizto_tenant_mappings (
            tenant_slug VARCHAR(120) PRIMARY KEY,
            lizto_location_id INTEGER NOT NULL,
            lizto_location_name VARCHAR(255),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    mappingsTableReady = true;
}

function normalizeMatchText(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[_.-]+/g, ' ')
        .trim();
}

async function resolveDefaultLocationForTenant(locations, tenantSlug, tenantName, fallbackId) {
    if (!Array.isArray(locations) || locations.length === 0) return fallbackId || null;
    try {
        await ensureMappingsTable();
        const { rows } = await dbManager.masterPool.query(
            'SELECT lizto_location_id FROM lizto_tenant_mappings WHERE tenant_slug = $1 LIMIT 1',
            [String(tenantSlug)]
        );
        if (rows[0]?.lizto_location_id) {
            const savedLoc = locations.find((l) => Number(l.id) === Number(rows[0].lizto_location_id));
            if (savedLoc) return savedLoc.id;
        }
    } catch (_) {}

    const slugNorm = normalizeMatchText(tenantSlug);
    const nameNorm = normalizeMatchText(tenantName);
    const stopWords = new Set(['sede', 'large', 'ventas', 'paula', 'clientes', 'finales', 'de', 'la', 'el', 'los']);
    const tokens = `${nameNorm} ${slugNorm}`
        .replace(/[0-9]+/g, ' ')
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 4 && !stopWords.has(t));

    if (tokens.length > 0) {
        const matched = locations.find((loc) => {
            const lName = normalizeMatchText(loc.name);
            return tokens.some((tok) => lName.includes(tok));
        });
        if (matched) return matched.id;
    }

    return fallbackId || locations[0].id;
}

function encryptPassword(plainText) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptPassword(payload) {
    const [ivB64, tagB64, dataB64] = String(payload || '').split(':');
    if (!ivB64 || !tagB64 || !dataB64) {
        throw new Error('Formato de contraseña cifrada inválido');
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
    return decrypted.toString('utf8');
}

function getScopeKey(req) {
    const userId = req.user?.id !== undefined && req.user?.id !== null
        ? String(req.user.id)
        : (req.user?.username || 'system');
    const tenantSlug = req.tenant?.slug || req.headers['x-sede-slug'] || 'cali';
    return {
        userId,
        tenantSlug: String(tenantSlug),
        cacheKey: `${userId}:${tenantSlug}`
    };
}

function buildMicroHeaders(sessionToken) {
    const headers = {};
    if (LIZTO_INTERNAL_API_KEY) {
        headers['X-Internal-Key'] = LIZTO_INTERNAL_API_KEY;
    }
    if (sessionToken) {
        headers['X-Lizto-Session'] = sessionToken;
    }
    return headers;
}

async function getSavedCredentials(userId, tenantSlug) {
    await ensureCredentialsTable();
    const { rows } = await dbManager.masterPool.query(
        `SELECT lizto_email, lizto_password_enc, updated_at
         FROM lizto_credentials
         WHERE user_id = $1 AND tenant_slug = $2`,
        [userId, tenantSlug]
    );
    if (rows[0]) return rows[0];

    const fallback = await dbManager.masterPool.query(
        `SELECT lizto_email, lizto_password_enc, updated_at
         FROM lizto_credentials
         WHERE user_id = $1
         ORDER BY updated_at DESC
         LIMIT 1`,
        [userId]
    );
    return fallback.rows[0] || null;
}

async function saveCredentials(userId, tenantSlug, email, password) {
    await ensureCredentialsTable();
    const enc = encryptPassword(password);
    await dbManager.masterPool.query(
        `INSERT INTO lizto_credentials (user_id, tenant_slug, lizto_email, lizto_password_enc, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (user_id, tenant_slug)
         DO UPDATE SET lizto_email = EXCLUDED.lizto_email,
                       lizto_password_enc = EXCLUDED.lizto_password_enc,
                       updated_at = NOW()`,
        [userId, tenantSlug, email, enc]
    );
}

async function deleteCredentials(userId, tenantSlug) {
    await ensureCredentialsTable();
    await dbManager.masterPool.query(
        `DELETE FROM lizto_credentials WHERE user_id = $1 AND tenant_slug = $2`,
        [userId, tenantSlug]
    );
}

async function loginToMicro(email, password, locationId = undefined) {
    const body = { email, password };
    if (locationId !== undefined && locationId !== null && locationId !== '') {
        body.location_id = Number(locationId);
    }
    const resp = await axios.post(`${LIZTO_SERVICE_URL}/api/auth/login`, body, {
        headers: buildMicroHeaders(null),
        timeout: 35000
    });
    return resp.data;
}

async function getOrCreateSession(scope) {
    const cached = sessionTokens.get(scope.cacheKey);
    if (cached) return { token: cached, credentials: null };

    const saved = await getSavedCredentials(scope.userId, scope.tenantSlug);
    if (!saved) return { token: null, credentials: null };

    const password = decryptPassword(saved.lizto_password_enc);
    const loginData = await loginToMicro(saved.lizto_email, password);
    sessionTokens.set(scope.cacheKey, loginData.session_token);
    return { token: loginData.session_token, credentials: saved, loginData };
}

function handleAxiosError(res, err, fallbackMessage = 'Error comunicándose con el servicio de Lizto') {
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === 'ECONNRESET') {
        return res.status(503).json({
            error: `El microservicio de Lizto no está disponible en ${LIZTO_SERVICE_URL}. Verifica que esté corriendo.`,
            service_unavailable: true
        });
    }
    const status = err.response?.status;
    const detail = err.response?.data?.detail || err.response?.data?.error || err.message || fallbackMessage;

    if (status === 401) {
        // Never return 401 to the CRM frontend so its global auth interceptor doesn't log out the user.
        return res.status(422).json({
            error: detail,
            needs_credentials: true,
            invalid_credentials: true
        });
    }

    return res.status(status >= 400 && status < 600 ? status : 502).json({ error: detail });
}

async function callMicroWithAutoRelogin(scope, requestConfig) {
    const initial = await getOrCreateSession(scope);
    if (!initial.token) {
        return { missingCredentials: true };
    }

    try {
        const resp = await axios({
            ...requestConfig,
            headers: {
                ...requestConfig.headers,
                ...buildMicroHeaders(initial.token)
            },
            timeout: requestConfig.timeout || 60000
        });
        return { resp };
    } catch (err) {
        if (err.response?.status !== 401) {
            throw err;
        }
        // Session expired on microservice — clear cached token and retry once with saved credentials
        sessionTokens.delete(scope.cacheKey);
        const saved = await getSavedCredentials(scope.userId, scope.tenantSlug);
        if (!saved) {
            return { missingCredentials: true };
        }
        const password = decryptPassword(saved.lizto_password_enc);
        const loginData = await loginToMicro(saved.lizto_email, password);
        sessionTokens.set(scope.cacheKey, loginData.session_token);

        const retryResp = await axios({
            ...requestConfig,
            headers: {
                ...requestConfig.headers,
                ...buildMicroHeaders(loginData.session_token)
            },
            timeout: requestConfig.timeout || 60000
        });
        return { resp: retryResp };
    }
}

// GET /api/lizto/status
router.get('/status', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const saved = await getSavedCredentials(scope.userId, scope.tenantSlug);
        let configData = null;
        let serviceOnline = false;

        if (saved) {
            try {
                const meResult = await callMicroWithAutoRelogin(scope, {
                    method: 'get',
                    url: `${LIZTO_SERVICE_URL}/api/auth/me`,
                    timeout: 25000
                });
                if (meResult.resp?.data) {
                    configData = {
                        default_location_id: meResult.resp.data.default_location_id,
                        locations: meResult.resp.data.locations || [],
                        today: meResult.resp.data.today
                    };
                    serviceOnline = true;
                }
            } catch (meErr) {
                console.warn('⚠️ No se pudo leer /api/auth/me del microservicio Lizto:', meErr.message);
                // If credentials were rejected (401), surface needs_credentials cleanly
                if (meErr.response?.status === 401) {
                    return res.json({
                        configured: false,
                        email: saved.lizto_email,
                        invalid_credentials: true,
                        tenant_slug: scope.tenantSlug,
                        service_online: true,
                        locations: [],
                        default_location_id: null,
                        today: new Date().toISOString().slice(0, 10)
                    });
                }
            }
        }

        if (!configData) {
            try {
                const cfgResp = await axios.get(`${LIZTO_SERVICE_URL}/api/config`, {
                    headers: buildMicroHeaders(null),
                    timeout: 10000
                });
                configData = cfgResp.data;
                serviceOnline = true;
            } catch (cfgErr) {
                console.warn('⚠️ No se pudo leer /api/config del microservicio Lizto:', cfgErr.message);
            }
        }

        if (configData && Array.isArray(configData.locations) && configData.locations.length > 0) {
            configData.default_location_id = await resolveDefaultLocationForTenant(
                configData.locations,
                scope.tenantSlug,
                req.tenant?.name,
                configData.default_location_id
            );
        }

        return res.json({
            configured: Boolean(saved),
            email: saved?.lizto_email || null,
            updated_at: saved?.updated_at || null,
            tenant_slug: scope.tenantSlug,
            service_online: serviceOnline,
            ...(configData || { locations: [], default_location_id: null, today: new Date().toISOString().slice(0, 10) })
        });
    } catch (err) {
        return handleAxiosError(res, err, 'Error verificando estado de Lizto');
    }
});

// POST /api/lizto/credentials — validates against Lizto and saves encrypted once
router.post('/credentials', async (req, res) => {
    const scope = getScopeKey(req);
    const email = String(req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    const locationId = req.body?.location_id;

    if (!email || !password) {
        return res.status(400).json({ error: 'Debes ingresar tu correo y contraseña de Lizto.' });
    }

    try {
        const loginData = await loginToMicro(email, password, locationId);
        await saveCredentials(scope.userId, scope.tenantSlug, email, password);
        sessionTokens.set(scope.cacheKey, loginData.session_token);

        return res.json({
            configured: true,
            email,
            tenant_slug: scope.tenantSlug,
            default_location_id: loginData.default_location_id,
            locations: loginData.locations || [],
            today: loginData.today
        });
    } catch (err) {
        return handleAxiosError(res, err, 'Credenciales de Lizto inválidas');
    }
});

// DELETE /api/lizto/credentials
router.delete('/credentials', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const existingToken = sessionTokens.get(scope.cacheKey);
        sessionTokens.delete(scope.cacheKey);
        if (existingToken) {
            axios.post(`${LIZTO_SERVICE_URL}/api/auth/logout`, {}, {
                headers: buildMicroHeaders(existingToken),
                timeout: 5000
            }).catch(() => {});
        }
        await deleteCredentials(scope.userId, scope.tenantSlug);
        return res.json({ configured: false, ok: true });
    } catch (err) {
        return handleAxiosError(res, err, 'Error eliminando credenciales de Lizto');
    }
});

// GET /api/lizto/config
router.get('/config', async (req, res) => {
    try {
        const resp = await axios.get(`${LIZTO_SERVICE_URL}/api/config`, {
            headers: buildMicroHeaders(null),
            timeout: 15000
        });
        return res.json(resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/staff
router.get('/staff', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/staff`,
            params: {
                location_id: req.query.location_id,
                refresh: req.query.refresh
            }
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/clients
router.get('/clients', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/clients`,
            params: {
                from: req.query.from,
                to: req.query.to,
                staff_id: req.query.staff_id,
                location_id: req.query.location_id,
                refresh: req.query.refresh
            },
            timeout: 90000
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/clients/export
router.get('/clients/export', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/clients/export`,
            params: {
                from: req.query.from,
                to: req.query.to,
                staff_id: req.query.staff_id,
                location_id: req.query.location_id,
                mode: req.query.mode || 'grouped'
            },
            responseType: 'stream',
            timeout: 90000
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto.',
                needs_credentials: true
            });
        }
        const contentType = result.resp.headers['content-type'] || 'text/csv; charset=utf-8';
        const contentDisposition = result.resp.headers['content-disposition'] || 'attachment; filename="lizto_reporte.csv"';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', contentDisposition);
        return result.resp.data.pipe(res);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// ─── Booking / Customers / Deposits Proxy Routes ─────────────────────────────

// GET /api/lizto/customers/search
router.get('/customers/search', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/customers/search`,
            params: {
                q: req.query.q || '',
                location_id: req.query.location_id,
                limit: req.query.limit || 15
            }
        });
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// POST /api/lizto/customers
router.post('/customers', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'post',
            url: `${LIZTO_SERVICE_URL}/api/customers`,
            data: req.body
        });
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

async function forceReloginAndCall(scope, requestConfig) {
    sessionTokens.delete(scope.cacheKey);
    const saved = await getSavedCredentials(scope.userId, scope.tenantSlug);
    if (!saved) {
        return { missingCredentials: true };
    }
    const password = decryptPassword(saved.lizto_password_enc);
    const loginData = await loginToMicro(saved.lizto_email, password);
    sessionTokens.set(scope.cacheKey, loginData.session_token);
    const resp = await axios({
        ...requestConfig,
        headers: {
            ...requestConfig.headers,
            ...buildMicroHeaders(loginData.session_token)
        },
        timeout: requestConfig.timeout || 60000
    });
    return { resp, relogged: true, loginData };
}

// POST /api/lizto/refresh-session
router.post('/refresh-session', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        sessionTokens.delete(scope.cacheKey);
        const saved = await getSavedCredentials(scope.userId, scope.tenantSlug);
        if (!saved) {
            return res.status(422).json({
                error: 'No hay credenciales guardadas de Lizto para esta sede.',
                needs_credentials: true
            });
        }
        const password = decryptPassword(saved.lizto_password_enc);
        const locationId = req.body?.location_id;
        const loginData = await loginToMicro(saved.lizto_email, password, locationId);
        sessionTokens.set(scope.cacheKey, loginData.session_token);
        return res.json({
            ok: true,
            email: saved.lizto_email,
            default_location_id: loginData.default_location_id,
            locations: loginData.locations || []
        });
    } catch (err) {
        return handleAxiosError(res, err, 'No se pudo reiniciar la sesión de Lizto');
    }
});

// GET /api/lizto/services
router.get('/services', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const reqCfg = {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/services`,
            params: {
                q: req.query.q || '',
                location_id: req.query.location_id,
                refresh: req.query.refresh
            }
        };
        let result = await callMicroWithAutoRelogin(scope, reqCfg);
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }
        const items = result.resp?.data?.items;
        if (Array.isArray(items) && items.length === 0) {
            const retried = await forceReloginAndCall(scope, {
                ...reqCfg,
                params: { ...reqCfg.params, refresh: 'true' }
            });
            if (!retried.missingCredentials && retried.resp) {
                result = retried;
            }
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/calendar/availability
router.get('/calendar/availability', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/calendar/availability`,
            params: {
                date: req.query.date,
                time: req.query.time,
                duration_minutes: req.query.duration_minutes || 60,
                location_id: req.query.location_id
            }
        });
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// POST /api/lizto/reservations
router.post('/reservations', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'post',
            url: `${LIZTO_SERVICE_URL}/api/reservations`,
            data: req.body
        });
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/billing/meta
router.get('/billing/meta', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const reqCfg = {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/billing/meta`,
            params: { location_id: req.query.location_id }
        };
        let result = await callMicroWithAutoRelogin(scope, reqCfg);
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }
        const pms = result.resp?.data?.payment_methods;
        if (Array.isArray(pms) && pms.length === 0) {
            const retried = await forceReloginAndCall(scope, reqCfg);
            if (!retried.missingCredentials && retried.resp) {
                result = retried;
            }
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

const closedDepositsTablesReady = new Set();
async function ensureClosedDepositsTable() {
    const ctx = tenantContext.getStore();
    const slug = ctx?.tenant?.slug || 'default';
    if (closedDepositsTablesReady.has(slug)) return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS lizto_closed_register_deposits (
            id SERIAL PRIMARY KEY,
            lizto_location_id INTEGER NOT NULL,
            customer_id INTEGER,
            customer_name VARCHAR(255),
            amount NUMERIC(12,2) NOT NULL,
            pay_method_id INTEGER,
            pay_method_name VARCHAR(120),
            payment_verification_code VARCHAR(120),
            transaction_id VARCHAR(120),
            bank_date DATE NOT NULL,
            lizto_cash_date DATE NOT NULL,
            created_by VARCHAR(120),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    closedDepositsTablesReady.add(slug);
}

function getColombiaIsoDate(offsetDays = 0) {
    const now = new Date();
    const coStr = now.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    if (!offsetDays) return coStr;
    const [y, m, d] = coStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
    return dt.toISOString().slice(0, 10);
}

// POST /api/lizto/vouchers/deposit
router.post('/vouchers/deposit', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const {
            register_closed,
            register_date,
            pay_method_name,
            customer_name,
            ...forwardBody
        } = req.body || {};

        const result = await callMicroWithAutoRelogin(scope, {
            method: 'post',
            url: `${LIZTO_SERVICE_URL}/api/vouchers/deposit`,
            data: forwardBody
        });
        if (result.missingCredentials) {
            return res.status(422).json({ error: 'Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.', needs_credentials: true });
        }

        if (register_closed) {
            try {
                await ensureClosedDepositsTable();
                const bankDate = getColombiaIsoDate(0);
                const regDate = register_date ? String(register_date).slice(0, 10) : '';
                const liztoCashDate = (regDate && regDate > bankDate) ? regDate : getColombiaIsoDate(1);
                const txId = result.resp?.data?.transaction?.id || result.resp?.data?.transaction?.full_consecutive || null;
                await pool.query(
                    `INSERT INTO lizto_closed_register_deposits (
                        lizto_location_id, customer_id, customer_name, amount,
                        pay_method_id, pay_method_name, payment_verification_code,
                        transaction_id, bank_date, lizto_cash_date, created_by
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                    [
                        Number(forwardBody.location_id || 0),
                        forwardBody.customer_id ? Number(forwardBody.customer_id) : null,
                        customer_name ? String(customer_name).slice(0, 255) : null,
                        Number(forwardBody.amount || 0),
                        forwardBody.pay_method_id ? Number(forwardBody.pay_method_id) : null,
                        pay_method_name ? String(pay_method_name).slice(0, 120) : null,
                        forwardBody.payment_verification_code ? String(forwardBody.payment_verification_code).slice(0, 120) : null,
                        txId ? String(txId).slice(0, 120) : null,
                        bankDate,
                        liztoCashDate,
                        req.user?.username || 'crm'
                    ]
                );
            } catch (trackErr) {
                console.warn('⚠️ No se pudo registrar abono con caja cerrada:', trackErr.message);
            }
        }

        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/closed-register-deposits
router.get('/closed-register-deposits', async (req, res) => {
    try {
        await ensureClosedDepositsTable();
        const from = String(req.query.from || getColombiaIsoDate(0)).slice(0, 10);
        const to = String(req.query.to || from).slice(0, 10);
        const locId = req.query.location_id ? Number(req.query.location_id) : null;

        const locClause = locId ? 'AND lizto_location_id = $3' : '';
        const params = locId ? [from, to, locId] : [from, to];

        const [inRes, outRes] = await Promise.all([
            pool.query(
                `SELECT id, customer_name, amount, pay_method_name, bank_date::text, lizto_cash_date::text, created_at
                 FROM lizto_closed_register_deposits
                 WHERE lizto_cash_date BETWEEN $1 AND $2 AND bank_date < $1 ${locClause}
                 ORDER BY created_at DESC`,
                params
            ),
            pool.query(
                `SELECT id, customer_name, amount, pay_method_name, bank_date::text, lizto_cash_date::text, created_at
                 FROM lizto_closed_register_deposits
                 WHERE bank_date BETWEEN $1 AND $2 AND lizto_cash_date > $2 ${locClause}
                 ORDER BY created_at DESC`,
                params
            )
        ]);

        const sumAll = (rows) => rows.reduce((s, r) => s + Number(r.amount || 0), 0);
        const sumBancolombia = (rows) => rows
            .filter((r) => /bancolombia/i.test(r.pay_method_name || ''))
            .reduce((s, r) => s + Number(r.amount || 0), 0);

        res.json({
            from,
            to,
            carried_in: inRes.rows,
            carried_out: outRes.rows,
            total_carried_in: sumAll(inRes.rows),
            total_carried_out: sumAll(outRes.rows),
            bancolombia_carried_in: sumBancolombia(inRes.rows),
            bancolombia_carried_out: sumBancolombia(outRes.rows)
        });
    } catch (err) {
        console.error('Error fetching closed-register deposits:', err);
        res.status(500).json({ error: 'Error consultando abonos con caja cerrada' });
    }
});

// GET /api/lizto/calendar/appointments
router.get('/calendar/appointments', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/calendar/appointments`,
            params: {
                date: req.query.date,
                location_id: req.query.location_id
            },
            timeout: 45000
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Conecta tu cuenta de Lizto en Reportes Lizto para consultar citas.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/tenant-mappings
router.get('/tenant-mappings', async (req, res) => {
    try {
        await ensureMappingsTable();
        const { rows } = await dbManager.masterPool.query(
            'SELECT tenant_slug, lizto_location_id, lizto_location_name, updated_at FROM lizto_tenant_mappings ORDER BY tenant_slug'
        );
        return res.json({ mappings: rows });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// PUT /api/lizto/tenant-mappings
router.put('/tenant-mappings', async (req, res) => {
    try {
        await ensureMappingsTable();
        const list = Array.isArray(req.body?.mappings)
            ? req.body.mappings
            : (req.body?.tenant_slug ? [req.body] : []);

        for (const item of list) {
            const slug = String(item?.tenant_slug || '').trim();
            const locId = item?.lizto_location_id ? parseInt(item.lizto_location_id, 10) : null;
            const locName = item?.lizto_location_name ? String(item.lizto_location_name).trim() : null;
            if (!slug) continue;
            if (!locId) {
                await dbManager.masterPool.query('DELETE FROM lizto_tenant_mappings WHERE tenant_slug = $1', [slug]);
            } else {
                await dbManager.masterPool.query(
                    `INSERT INTO lizto_tenant_mappings (tenant_slug, lizto_location_id, lizto_location_name, updated_at)
                     VALUES ($1, $2, $3, NOW())
                     ON CONFLICT (tenant_slug) DO UPDATE SET
                        lizto_location_id = EXCLUDED.lizto_location_id,
                        lizto_location_name = EXCLUDED.lizto_location_name,
                        updated_at = NOW()`,
                    [slug, locId, locName]
                );
            }
        }

        const { rows } = await dbManager.masterPool.query(
            'SELECT tenant_slug, lizto_location_id, lizto_location_name, updated_at FROM lizto_tenant_mappings ORDER BY tenant_slug'
        );
        return res.json({ ok: true, mappings: rows });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/lizto/datasheet-templates
router.get('/datasheet-templates', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/datasheet-templates`,
            params: {
                search: req.query.search,
                limit: req.query.limit
            }
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/customers/:customerId/datasheets
router.get('/customers/:customerId/datasheets', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/customers/${encodeURIComponent(req.params.customerId)}/datasheets`,
            params: { page: req.query.page }
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// POST /api/lizto/datasheet-templates/send
router.post('/datasheet-templates/send', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'post',
            url: `${LIZTO_SERVICE_URL}/api/datasheet-templates/send`,
            data: req.body
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// POST /api/lizto/reconcile-bancolombia
router.post('/reconcile-bancolombia', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const from = String(req.body?.from || getColombiaIsoDate(0)).slice(0, 10);
        const to = String(req.body?.to || from).slice(0, 10);
        const locationId = req.body?.location_id ? Number(req.body.location_id) : null;
        const tolerance = Math.max(0, Math.min(Number(req.body?.tolerance ?? 200), 1000));

        const liztoResp = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/reports/cash-register-movements`,
            params: {
                from,
                to,
                ...(locationId ? { location_id: locationId } : {}),
                pay_method_slug: 'transferencia-bancolombia'
            },
            timeout: 45000
        });
        if (liztoResp.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto en Reportes Lizto.',
                needs_credentials: true
            });
        }

        const liztoMovements = Array.isArray(liztoResp.resp?.data?.movements)
            ? liztoResp.resp.data.movements
            : [];

        const startTs = `${from}T00:00:00-05:00`;
        const endTs = `${to}T23:59:59.999-05:00`;
        const prevFromDate = new Date(`${from}T12:00:00-05:00`);
        prevFromDate.setDate(prevFromDate.getDate() - 1);
        const prevFromStr = prevFromDate.toISOString().slice(0, 10);
        const prevStartTs = `${prevFromStr}T14:00:00-05:00`;

        const [{ rows: bankRows }, { rows: carryoverRows }] = await Promise.all([
            pool.query(
                `SELECT id, reference, amount::numeric AS amount, bank, payer_name,
                        COALESCE(payment_date, created_at) AS dt, email_subject, status
                 FROM payments
                 WHERE COALESCE(direction, 'incoming') = 'incoming'
                   AND COALESCE(payment_date, created_at) >= $1::timestamptz
                   AND COALESCE(payment_date, created_at) <= $2::timestamptz
                 ORDER BY dt ASC`,
                [startTs, endTs]
            ),
            pool.query(
                `SELECT id, reference, amount::numeric AS amount, bank, payer_name,
                        COALESCE(payment_date, created_at) AS dt, email_subject, status
                 FROM payments
                 WHERE COALESCE(direction, 'incoming') = 'incoming'
                   AND reconciled_at IS NULL
                   AND COALESCE(payment_date, created_at) >= $1::timestamptz
                   AND COALESCE(payment_date, created_at) < $2::timestamptz
                 ORDER BY dt ASC`,
                [prevStartTs, startTs]
            )
        ]);

        const candidateBankRows = [
            ...bankRows.map((b) => ({ ...b, is_carryover: false })),
            ...carryoverRows.map((b) => ({ ...b, is_carryover: true }))
        ];

        const toMs = (val) => {
            if (!val) return 0;
            const s = String(val);
            // Lizto dates come as "YYYY-MM-DD HH:MM:SS" in Colombia time (-05:00)
            const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)
                ? s.replace(' ', 'T') + '-05:00'
                : s;
            const ms = Date.parse(iso);
            return Number.isFinite(ms) ? ms : 0;
        };

        const usedBankIds = new Set();
        const usedLiztoIdx = new Set();
        const matched = [];

        const normalizeNameTokens = (str) => {
            if (!str) return [];
            const stop = new Set(['de', 'la', 'el', 'del', 'los', 'las', 'y']);
            return String(str)
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, ' ')
                .split(/\s+/)
                .filter((w) => w.length >= 2 && !stop.has(w));
        };

        const computeNameSimilarity = (a, b) => {
            const ta = normalizeNameTokens(a);
            const tb = normalizeNameTokens(b);
            if (ta.length === 0 || tb.length === 0) return 0;
            const setB = new Set(tb);
            let matches = 0;
            for (const w of ta) {
                if (setB.has(w) || tb.some((wb) => wb.includes(w) || w.includes(wb))) {
                    matches += 1;
                }
            }
            return matches / Math.min(ta.length, tb.length);
        };

        // Pass 0: Explicit multi-client associations saved in payment_allocations (e.g. $40k -> 2x $20k)
        try {
            const bankIds = candidateBankRows.map((b) => b.id);
            if (bankIds.length > 0) {
                const { rows: allocRows } = await pool.query(
                    `SELECT payment_id, allocated_amount::numeric AS allocated_amount, customer_name, lizto_transaction_id, created_by
                     FROM payment_allocations
                     WHERE payment_id = ANY($1::int[])`,
                    [bankIds]
                );
                const allocByPayment = new Map();
                for (const a of allocRows) {
                    if (!allocByPayment.has(a.payment_id)) allocByPayment.set(a.payment_id, []);
                    allocByPayment.get(a.payment_id).push(a);
                }

                for (const bRow of candidateBankRows) {
                    const allocs = allocByPayment.get(bRow.id);
                    if (!allocs || allocs.length === 0) continue;

                    const matchedForBank = [];
                    for (const a of allocs) {
                        const aAmt = Number(a.allocated_amount || 0);
                        const txId = String(a.lizto_transaction_id || '').trim();
                        // Match by transaction/consecutive ID first, then by exact allocated amount
                        let lIdx = txId
                            ? liztoMovements.findIndex((m, idx) =>
                                !usedLiztoIdx.has(idx) &&
                                (String(m.transaction_id || '') === txId || String(m.id || '') === txId || String(m.document || '').includes(txId))
                            )
                            : -1;
                        if (lIdx === -1 && a.customer_name) {
                            let bestNameScore = 0;
                            liztoMovements.forEach((m, idx) => {
                                if (usedLiztoIdx.has(idx)) return;
                                if (Math.abs(Number(m.amount || 0) - aAmt) >= 0.01) return;
                                const score = computeNameSimilarity(a.customer_name, m.customer_name);
                                if (score >= 0.4 && score > bestNameScore) {
                                    bestNameScore = score;
                                    lIdx = idx;
                                }
                            });
                        }
                        if (lIdx === -1 && !a.customer_name && Math.abs(aAmt - 20000) >= 1) {
                            lIdx = liztoMovements.findIndex((m, idx) =>
                                !usedLiztoIdx.has(idx) && Math.abs(Number(m.amount || 0) - aAmt) < 0.01
                            );
                        }
                        if (lIdx !== -1) {
                            usedLiztoIdx.add(lIdx);
                            matchedForBank.push({ lMov: liztoMovements[lIdx], alloc: a });
                        }
                    }

                    if (matchedForBank.length > 0) {
                        const totalAllocMatched = matchedForBank.reduce((s, x) => s + Number(x.lMov.amount || 0), 0);
                        const hasManual = matchedForBank.some((x) => x.alloc.created_by === 'manual_reconcile');
                        if (hasManual || Math.abs(totalAllocMatched - Number(bRow.amount || 0)) < 0.01) {
                            usedBankIds.add(bRow.id);
                        }
                        const bAmt = Number(bRow.amount || 0);
                        for (const item of matchedForBank) {
                            const isManual = item.alloc.created_by === 'manual_reconcile';
                            const lAmt = Number(item.lMov.amount || 0);
                            matched.push({
                                match_type: isManual ? 'manual' : 'exact',
                                diff: isManual ? Number((bAmt - lAmt).toFixed(2)) : 0,
                                lizto: item.lMov,
                                bank: {
                                    id: bRow.id,
                                    amount: bAmt,
                                    payer_name: `${bRow.payer_name || ''}${item.alloc.customer_name && !isManual ? ` → ${item.alloc.customer_name}` : ''}`,
                                    reference: bRow.reference || '',
                                    dt: bRow.dt,
                                    status: bRow.status
                                }
                            });
                        }
                    }
                }
            }
        } catch (_) {}

        const runPass = (maxDiff, matchType, { requireNameMatch = false, skipAmbiguousAmounts = false } = {}) => {
            const liztoAmtCounts = new Map();
            const bankAmtCounts = new Map();
            if (skipAmbiguousAmounts) {
                liztoMovements.forEach((m, idx) => {
                    if (usedLiztoIdx.has(idx)) return;
                    const k = Math.round(Number(m.amount || 0));
                    liztoAmtCounts.set(k, (liztoAmtCounts.get(k) || 0) + 1);
                });
                bankRows.forEach((b) => {
                    if (usedBankIds.has(b.id)) return;
                    const k = Math.round(Number(b.amount || 0));
                    bankAmtCounts.set(k, (bankAmtCounts.get(k) || 0) + 1);
                });
            }

            liztoMovements.forEach((lMov, lIdx) => {
                if (usedLiztoIdx.has(lIdx)) return;
                const lAmt = Number(lMov.amount || 0);
                const lAmtKey = Math.round(lAmt);
                if (
                    skipAmbiguousAmounts &&
                    (Math.abs(lAmt - 20000) < 1 || (liztoAmtCounts.get(lAmtKey) || 0) > 1 || (bankAmtCounts.get(lAmtKey) || 0) > 1)
                ) {
                    return;
                }
                const lMs = toMs(lMov.date);

                let bestBank = null;
                let bestScore = Infinity;

                for (const bRow of candidateBankRows) {
                    if (usedBankIds.has(bRow.id)) continue;
                    if (skipAmbiguousAmounts && bRow.is_carryover) continue;
                    const bAmt = Number(bRow.amount || 0);
                    const diff = Math.abs(bAmt - lAmt);
                    if (maxDiff === 0 ? diff >= 0.01 : diff > maxDiff) continue;

                    const nameScore = lMov.customer_name ? computeNameSimilarity(lMov.customer_name, bRow.payer_name) : 0;
                    if (requireNameMatch && nameScore < 0.4) continue;

                    const bMs = bRow.dt ? new Date(bRow.dt).getTime() : 0;
                    const rawTimeDiff = (lMs && bMs) ? Math.abs(bMs - lMs) : 0;
                    const timeDiff = bRow.is_carryover && lMs && bMs
                        ? Math.min(rawTimeDiff, Math.abs(bMs + 86400000 - lMs))
                        : rawTimeDiff;
                    const carryoverPenalty = bRow.is_carryover ? 600000 : 0;
                    const score = diff * 1000000 + timeDiff + carryoverPenalty - nameScore * 3600000;
                    if (score < bestScore) {
                        bestScore = score;
                        bestBank = bRow;
                    }
                }

                if (bestBank) {
                    usedLiztoIdx.add(lIdx);
                    usedBankIds.add(bestBank.id);
                    const bAmt = Number(bestBank.amount || 0);
                    matched.push({
                        match_type: matchType,
                        diff: Number((bAmt - lAmt).toFixed(2)),
                        lizto: lMov,
                        bank: {
                            id: bestBank.id,
                            amount: bAmt,
                            payer_name: bestBank.payer_name || '',
                            reference: bestBank.reference || '',
                            dt: bestBank.dt,
                            status: bestBank.status
                        }
                    });
                }
            });
        };

        // Pass 1A: Exact amount + matching name first (prevents stealing repeated amounts like $20,000)
        runPass(0, 'exact', { requireNameMatch: true });
        // Pass 1B: Remaining exact amounts only if unique/unambiguous (never auto-guess $20,000 or repeated amounts without name match)
        runPass(0, 'exact', { skipAmbiguousAmounts: true });
        // Pass 2: Small rounding tolerance (e.g. +/- $200 for $161,900 vs $162,000)
        if (tolerance > 0) {
            runPass(tolerance, 'rounded', { requireNameMatch: true });
            runPass(tolerance, 'rounded', { skipAmbiguousAmounts: true });
        }

        // Mark matched bank payments as reconciled so they don't show up as available in Buscar abono
        if (matched.length > 0) {
            try {
                await pool.query('ALTER TABLE payments ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ');
                await pool.query('ALTER TABLE payments ADD COLUMN IF NOT EXISTS reconciled_lizto_doc VARCHAR(120)');
                for (const m of matched) {
                    await pool.query(
                        `UPDATE payments
                         SET reconciled_at = COALESCE(reconciled_at, NOW()),
                             reconciled_lizto_doc = COALESCE(reconciled_lizto_doc, $1)
                         WHERE id = $2`,
                        [String(m.lizto.document || '').slice(0, 120), m.bank.id]
                    );
                }
            } catch (recErr) {
                console.warn('⚠️ No se pudo marcar reconciled_at en payments:', recErr.message);
            }
        }

        const unmatchedBank = bankRows
            .filter((b) => !usedBankIds.has(b.id))
            .map((b) => ({
                id: b.id,
                amount: Number(b.amount || 0),
                payer_name: b.payer_name || '',
                reference: b.reference || '',
                dt: b.dt,
                status: b.status
            }));

        const unmatchedCandidateBank = candidateBankRows
            .filter((b) => !usedBankIds.has(b.id))
            .map((b) => ({
                id: b.id,
                amount: Number(b.amount || 0),
                payer_name: b.payer_name || '',
                reference: b.reference || '',
                dt: b.dt,
                status: b.status,
                is_carryover: Boolean(b.is_carryover)
            }));

        const rawUnmatchedLizto = liztoMovements.filter((_, idx) => !usedLiztoIdx.has(idx));
        const unmatchedLizto = rawUnmatchedLizto.map((lMov) => {
            const lAmt = Number(lMov.amount || 0);
            const lMs = toMs(lMov.date);
            const lName = lMov.customer_name || '';

            const suggestions = unmatchedCandidateBank
                .map((b) => {
                    const bAmt = Number(b.amount || 0);
                    const amountDiff = Math.abs(bAmt - lAmt);
                    const bMs = b.dt ? new Date(b.dt).getTime() : 0;
                    const rawDiffMs = (lMs && bMs) ? Math.abs(bMs - lMs) : null;
                    const effDiffMs = (b.is_carryover && lMs && bMs)
                        ? Math.min(rawDiffMs, Math.abs(bMs + 86400000 - lMs))
                        : rawDiffMs;
                    const timeDiffMin = effDiffMs !== null ? Math.round(effDiffMs / 60000) : null;
                    const nameScore = lName ? computeNameSimilarity(lName, b.payer_name) : 0;

                    const amountScale = Math.max(lAmt * 0.25, 10000);
                    const amountScore = Math.max(0, 1 - amountDiff / amountScale);
                    const timeScore = timeDiffMin !== null ? Math.max(0, 1 - timeDiffMin / 240) : 0;

                    const isRelevant =
                        nameScore >= 0.4 ||
                        (amountScore > 0 && (timeDiffMin === null || timeDiffMin <= 360)) ||
                        (timeDiffMin !== null && timeDiffMin <= 60 && amountDiff <= Math.max(20000, lAmt * 0.5));

                    if (!isRelevant) return null;

                    const score = nameScore > 0
                        ? (0.40 * amountScore + 0.30 * timeScore + 0.30 * nameScore)
                        : (0.55 * amountScore + 0.45 * timeScore);

                    const reasons = [];
                    if (b.is_carryover) reasons.push('Día anterior (caja cerrada)');
                    if (timeDiffMin !== null && timeDiffMin <= 60) reasons.push('Hora cercana');
                    if (amountDiff <= Math.max(5000, lAmt * 0.1)) reasons.push('Valor cercano');
                    if (nameScore >= 0.4) reasons.push('Nombre similar');

                    return {
                        bank_id: b.id,
                        amount: bAmt,
                        diff: Number((bAmt - lAmt).toFixed(2)),
                        payer_name: b.payer_name,
                        reference: b.reference,
                        dt: b.dt,
                        time_diff_min: timeDiffMin,
                        score: Math.round(score * 100),
                        reasons
                    };
                })
                .filter(Boolean)
                .sort((a, b) => b.score - a.score)
                .slice(0, 3);

            return {
                ...lMov,
                suggestions
            };
        });

        const sumAmt = (arr, fn) => arr.reduce((s, x) => s + Number(fn(x) || 0), 0);

        res.json({
            from,
            to,
            location_id: liztoResp.resp?.data?.location_id || locationId,
            summary: {
                lizto_count: liztoMovements.length,
                lizto_total: sumAmt(liztoMovements, (m) => m.amount),
                bank_count: bankRows.length,
                bank_total: sumAmt(bankRows, (b) => b.amount),
                exact_count: matched.filter((m) => m.match_type === 'exact').length,
                rounded_count: matched.filter((m) => m.match_type === 'rounded').length,
                unmatched_lizto_count: unmatchedLizto.length,
                unmatched_lizto_total: sumAmt(unmatchedLizto, (m) => m.amount),
                unmatched_bank_count: unmatchedBank.length,
                unmatched_bank_total: sumAmt(unmatchedBank, (b) => b.amount)
            },
            matched,
            unmatched_lizto: unmatchedLizto,
            unmatched_bank: unmatchedBank
        });
    } catch (err) {
        return handleAxiosError(res, err, 'Error ejecutando conciliación con Lizto');
    }
});

// POST /api/lizto/reconcile-bancolombia/manual
router.post('/reconcile-bancolombia/manual', async (req, res) => {
    try {
        const bankId = Number(req.body?.bank_id);
        const liztoDoc = String(req.body?.lizto_document || '').trim().slice(0, 120);
        const liztoTxId = String(req.body?.lizto_transaction_id || req.body?.lizto_id || '').trim().slice(0, 120);
        const liztoAmount = Number(req.body?.lizto_amount || 0);
        const customerName = String(req.body?.customer_name || '').trim().slice(0, 255);

        if (!bankId) {
            return res.status(400).json({ error: 'bank_id es requerido' });
        }

        await pool.query('ALTER TABLE payments ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ');
        await pool.query('ALTER TABLE payments ADD COLUMN IF NOT EXISTS reconciled_lizto_doc VARCHAR(120)');
        await pool.query(
            `UPDATE payments
             SET reconciled_at = COALESCE(reconciled_at, NOW()),
                 reconciled_lizto_doc = COALESCE(reconciled_lizto_doc, $1)
             WHERE id = $2`,
            [liztoDoc || liztoTxId || 'manual', bankId]
        );

        if (liztoAmount > 0 && liztoTxId) {
            try {
                await pool.query(`
                    CREATE TABLE IF NOT EXISTS payment_allocations (
                        id SERIAL PRIMARY KEY,
                        payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
                        allocated_amount NUMERIC NOT NULL,
                        customer_name VARCHAR(255),
                        customer_phone VARCHAR(64),
                        lizto_transaction_id VARCHAR(120),
                        created_by VARCHAR(120),
                        created_at TIMESTAMPTZ DEFAULT NOW()
                    )
                `);
                const existing = await pool.query(
                    `SELECT id FROM payment_allocations WHERE payment_id = $1 AND lizto_transaction_id = $2 LIMIT 1`,
                    [bankId, liztoTxId]
                );
                if (existing.rows.length === 0) {
                    await pool.query(
                        `INSERT INTO payment_allocations (payment_id, allocated_amount, customer_name, lizto_transaction_id, created_by)
                         VALUES ($1, $2, $3, $4, 'manual_reconcile')`,
                        [bankId, liztoAmount, customerName || null, liztoTxId]
                    );
                }
            } catch (allocErr) {
                console.warn('⚠️ No se pudo guardar en payment_allocations:', allocErr.message);
            }
        }

        return res.json({ ok: true, bank_id: bankId, lizto_document: liztoDoc });
    } catch (err) {
        return res.status(500).json({ error: err.message || 'Error al conciliar manualmente' });
    }
});

// GET /api/lizto/reports/cash-register-income
router.get('/reports/cash-register-income', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/reports/cash-register-income`,
            params: {
                date: req.query.date,
                from: req.query.from,
                to: req.query.to,
                location_id: req.query.location_id,
                only_positive: req.query.only_positive ?? 'true',
                refresh: req.query.refresh
            },
            timeout: 65000
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Conecta tu cuenta de Lizto en Reportes Lizto para ver ingresos de caja.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});

// GET /api/lizto/reports/sales-by-customer
router.get('/reports/sales-by-customer', async (req, res) => {
    const scope = getScopeKey(req);
    try {
        const params = {
            from: req.query.from,
            to: req.query.to,
            location_id: req.query.location_id,
            min_total: req.query.min_total ?? 0,
            service: req.query.service ?? '',
            enrich_phones: req.query.enrich_phones ?? 'true'
        };
        if (req.query.max_total !== undefined && req.query.max_total !== '') {
            params.max_total = req.query.max_total;
        }
        const result = await callMicroWithAutoRelogin(scope, {
            method: 'get',
            url: `${LIZTO_SERVICE_URL}/api/reports/sales-by-customer`,
            params,
            timeout: 180000
        });
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Conecta tu cuenta de Lizto en Reportes Lizto para consultar ventas por cliente.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err);
    }
});
async function fetchLiztoInventoryProducts(req, locationId = null, includeInactive = false) {
    const scope = getScopeKey(req);
    let effectiveScope = scope;

    // Allow any CRM user in the same tenant (e.g. store managers/admins) to read inventory
    // using the tenant's saved Lizto credentials if their own user doesn't have one saved.
    const ownCred = await getSavedCredentials(scope.userId, scope.tenantSlug);
    if (!ownCred) {
        await ensureCredentialsTable();
        const { rows } = await dbManager.masterPool.query(
            `SELECT user_id FROM lizto_credentials WHERE tenant_slug = $1 ORDER BY updated_at DESC LIMIT 1`,
            [scope.tenantSlug]
        );
        if (rows[0]?.user_id) {
            effectiveScope = {
                userId: String(rows[0].user_id),
                tenantSlug: scope.tenantSlug,
                cacheKey: `${rows[0].user_id}:${scope.tenantSlug}`
            };
        }
    }

    let resolvedLocationId = locationId;
    if (!resolvedLocationId) {
        await ensureMappingsTable();
        const { rows: mapRows } = await dbManager.masterPool.query(
            'SELECT lizto_location_id FROM lizto_tenant_mappings WHERE tenant_slug = $1 LIMIT 1',
            [String(scope.tenantSlug)]
        );
        if (mapRows[0]?.lizto_location_id) {
            resolvedLocationId = Number(mapRows[0].lizto_location_id);
        }
    }

    const result = await callMicroWithAutoRelogin(effectiveScope, {
        method: 'get',
        url: `${LIZTO_SERVICE_URL}/api/inventory/products`,
        params: {
            ...(resolvedLocationId ? { location_id: resolvedLocationId } : {}),
            include_inactive: includeInactive ? 'true' : 'false'
        },
        timeout: 45000
    });
    return result;
}

router.get('/inventory/products', async (req, res) => {
    try {
        const result = await fetchLiztoInventoryProducts(
            req,
            req.query.location_id ? Number(req.query.location_id) : null,
            req.query.include_inactive === 'true'
        );
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto en Reportes Lizto para sincronizar el inventario.',
                needs_credentials: true
            });
        }
        return res.json(result.resp.data);
    } catch (err) {
        return handleAxiosError(res, err, 'Error consultando inventario de Lizto');
    }
});

async function adjustLiztoProductStock(action, req, payload) {
    const scope = getScopeKey(req);
    let effectiveScope = scope;

    const ownCred = await getSavedCredentials(scope.userId, scope.tenantSlug);
    if (!ownCred) {
        await ensureCredentialsTable();
        const { rows } = await dbManager.masterPool.query(
            `SELECT user_id FROM lizto_credentials WHERE tenant_slug = $1 ORDER BY updated_at DESC LIMIT 1`,
            [scope.tenantSlug]
        );
        if (rows[0]?.user_id) {
            effectiveScope = {
                userId: String(rows[0].user_id),
                tenantSlug: scope.tenantSlug,
                cacheKey: `${rows[0].user_id}:${scope.tenantSlug}`
            };
        }
    }

    let resolvedLocationId = payload?.location_id || null;
    if (!resolvedLocationId) {
        await ensureMappingsTable();
        const { rows: mapRows } = await dbManager.masterPool.query(
            'SELECT lizto_location_id FROM lizto_tenant_mappings WHERE tenant_slug = $1 LIMIT 1',
            [String(scope.tenantSlug)]
        );
        if (mapRows[0]?.lizto_location_id) {
            resolvedLocationId = Number(mapRows[0].lizto_location_id);
        }
    }

    return callMicroWithAutoRelogin(effectiveScope, {
        method: 'post',
        url: `${LIZTO_SERVICE_URL}/api/inventory/${action}`,
        data: {
            ...payload,
            ...(resolvedLocationId ? { location_id: resolvedLocationId } : {})
        },
        timeout: 45000
    });
}

async function subtrackLiztoProductStock(req, payload) {
    return adjustLiztoProductStock('subtrack', req, payload);
}

async function addLiztoProductStock(req, payload) {
    return adjustLiztoProductStock('add', req, payload);
}

async function fetchLiztoStaff(req, locationId = null, refresh = false) {
    const scope = getScopeKey(req);
    let effectiveScope = scope;

    const ownCred = await getSavedCredentials(scope.userId, scope.tenantSlug);
    if (!ownCred) {
        await ensureCredentialsTable();
        const { rows } = await dbManager.masterPool.query(
            `SELECT user_id FROM lizto_credentials WHERE tenant_slug = $1 ORDER BY updated_at DESC LIMIT 1`,
            [scope.tenantSlug]
        );
        if (rows[0]?.user_id) {
            effectiveScope = {
                userId: String(rows[0].user_id),
                tenantSlug: scope.tenantSlug,
                cacheKey: `${rows[0].user_id}:${scope.tenantSlug}`
            };
        }
    }

    let resolvedLocationId = locationId;
    if (!resolvedLocationId) {
        await ensureMappingsTable();
        const { rows: mapRows } = await dbManager.masterPool.query(
            'SELECT lizto_location_id FROM lizto_tenant_mappings WHERE tenant_slug = $1 LIMIT 1',
            [String(scope.tenantSlug)]
        );
        if (mapRows[0]?.lizto_location_id) {
            resolvedLocationId = Number(mapRows[0].lizto_location_id);
        }
    }

    return callMicroWithAutoRelogin(effectiveScope, {
        method: 'get',
        url: `${LIZTO_SERVICE_URL}/api/staff`,
        params: {
            ...(resolvedLocationId ? { location_id: resolvedLocationId } : {}),
            ...(refresh ? { refresh: 'true' } : {})
        },
        timeout: 45000
    });
}

router.callMicroWithAutoRelogin = callMicroWithAutoRelogin;
router.getScopeKey = getScopeKey;
router.fetchLiztoInventoryProducts = fetchLiztoInventoryProducts;
router.subtrackLiztoProductStock = subtrackLiztoProductStock;
router.addLiztoProductStock = addLiztoProductStock;
router.fetchLiztoStaff = fetchLiztoStaff;

module.exports = router;
