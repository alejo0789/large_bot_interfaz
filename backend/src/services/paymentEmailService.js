const crypto = require('crypto');
const { dbManager } = require('../config/database');

const PREFIX = 'v1';
const RAW_ENC_KEY =
    process.env.OAUTH_ENCRYPTION_KEY ||
    process.env.ENCRYPTION_KEY ||
    process.env.LIZTO_CREDENTIALS_KEY ||
    process.env.JWT_SECRET ||
    'payment_email_dev_key';

if (!process.env.OAUTH_ENCRYPTION_KEY && !process.env.ENCRYPTION_KEY) {
    console.warn('⚠️ OAUTH_ENCRYPTION_KEY no está definida; usando clave de respaldo para tokens de correo.');
}

function getCryptoKey() {
    if (/^[0-9a-fA-F]{64}$/.test(RAW_ENC_KEY)) {
        return Buffer.from(RAW_ENC_KEY, 'hex');
    }
    const b64 = Buffer.from(RAW_ENC_KEY, 'base64');
    if (b64.length === 32) return b64;
    return crypto.createHash('sha256').update(String(RAW_ENC_KEY)).digest();
}

const ENC_KEY = getCryptoKey();

function encrypt(plaintext) {
    if (!plaintext) return null;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [PREFIX, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

function decrypt(token) {
    if (!token) return null;
    try {
        const [version, ivB64, tagB64, ctB64] = String(token).split(':');
        if (version !== PREFIX || !ivB64 || !tagB64 || !ctB64) return null;
        const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(ivB64, 'base64'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
        const pt = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]);
        return pt.toString('utf8');
    } catch {
        return null;
    }
}

const DEFAULT_EMAIL_SENDERS =
    process.env.EMAIL_DEFAULT_SENDERS ||
    'alertasynotificaciones@an.notificacionesbancolombia.com,alertasynotificaciones@bancolombia.com.co';

const FIRST_RUN_LOOKBACK_MINUTES = parseInt(process.env.EMAIL_FIRST_RUN_LOOKBACK_MINUTES || '120', 10);
const QUERY_SAFETY_MARGIN_SECONDS = parseInt(process.env.EMAIL_QUERY_SAFETY_MARGIN_SECONDS || '300', 10);

let tableReady = false;
async function ensureEmailAccountsTable() {
    if (tableReady) return;
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS payment_email_accounts (
            tenant_slug VARCHAR(120) PRIMARY KEY,
            gmail_email VARCHAR(255),
            gmail_refresh_token_enc TEXT,
            gmail_connected_at TIMESTAMPTZ,
            gmail_last_checked_at TIMESTAMPTZ,
            outlook_email VARCHAR(255),
            outlook_refresh_token_enc TEXT,
            outlook_connected_at TIMESTAMPTZ,
            outlook_last_checked_at TIMESTAMPTZ,
            email_senders TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    tableReady = true;
}

async function getAccountRow(tenantSlug) {
    await ensureEmailAccountsTable();
    const { rows } = await dbManager.masterPool.query(
        'SELECT * FROM payment_email_accounts WHERE tenant_slug = $1',
        [tenantSlug]
    );
    return rows[0] || null;
}

function getPublicBaseUrl(req = null) {
    const envBase =
        process.env.PUBLIC_API_URL ||
        process.env.BACKEND_URL ||
        process.env.RAILWAY_PUBLIC_DOMAIN && `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
    if (envBase) return String(envBase).replace(/\/+$/, '');
    if (req) {
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
        const host = req.headers['x-forwarded-host'] || req.get('host');
        if (host) return `${proto}://${host}`.replace(/\/+$/, '');
    }
    return `http://localhost:${process.env.PORT || 4000}`;
}

// ─── Google OAuth ─────────────────────────────────────────────────────────────
function getGoogleCreds() {
    return {
        clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || null,
        clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || null
    };
}

function getGoogleRedirectUri(req = null) {
    if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
    return `${getPublicBaseUrl(req)}/api/payment-email/gmail/callback`;
}

function buildGmailAuthorizeUrl(state, req = null) {
    const { clientId } = getGoogleCreds();
    if (!clientId) {
        throw new Error('GOOGLE_OAUTH_CLIENT_ID no está configurado en el servidor.');
    }
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: getGoogleRedirectUri(req),
        response_type: 'code',
        scope: 'openid email https://www.googleapis.com/auth/gmail.readonly',
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'true',
        state
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function exchangeGmailCode(code, req = null) {
    const { clientId, clientSecret } = getGoogleCreds();
    if (!clientId || !clientSecret) {
        throw new Error('Credenciales OAuth de Google incompletas en el servidor.');
    }
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: getGoogleRedirectUri(req),
            grant_type: 'authorization_code'
        })
    });
    const data = await res.json();
    if (!res.ok) {
        throw new Error(`Google rechazó el código: ${data.error_description || data.error || res.status}`);
    }
    return data;
}

async function fetchGmailUserInfo(accessToken) {
    const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!res.ok) return {};
    return res.json();
}

async function refreshGmailAccessToken(accountRow) {
    const refreshToken = decrypt(accountRow?.gmail_refresh_token_enc);
    if (!refreshToken) return null;
    const { clientId, clientSecret } = getGoogleCreds();
    if (!clientId || !clientSecret) return null;
    try {
        const res = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                refresh_token: refreshToken,
                client_id: clientId,
                client_secret: clientSecret,
                grant_type: 'refresh_token'
            })
        });
        const data = await res.json();
        if (!res.ok) {
            console.warn(`⚠️ [Gmail OAuth] Refresh falló (${accountRow.tenant_slug}):`, data.error_description || data.error);
            return null;
        }
        return data.access_token || null;
    } catch (err) {
        console.warn(`⚠️ [Gmail OAuth] Error de red en refresh (${accountRow.tenant_slug}):`, err.message);
        return null;
    }
}

// ─── Microsoft OAuth ──────────────────────────────────────────────────────────
function getMicrosoftCreds() {
    return {
        clientId: process.env.MICROSOFT_OAUTH_CLIENT_ID || null,
        clientSecret: process.env.MICROSOFT_OAUTH_CLIENT_SECRET || null,
        tenant: process.env.MICROSOFT_OAUTH_TENANT_ID || 'common'
    };
}

function getMicrosoftRedirectUri(req = null) {
    if (process.env.MICROSOFT_REDIRECT_URI) return process.env.MICROSOFT_REDIRECT_URI;
    return `${getPublicBaseUrl(req)}/api/payment-email/outlook/callback`;
}

function buildOutlookAuthorizeUrl(state, req = null) {
    const { clientId, tenant } = getMicrosoftCreds();
    if (!clientId) {
        throw new Error('MICROSOFT_OAUTH_CLIENT_ID no está configurado en el servidor.');
    }
    const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: getMicrosoftRedirectUri(req),
        response_mode: 'query',
        scope: 'openid offline_access User.Read Mail.Read',
        prompt: 'consent',
        state
    });
    return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${params.toString()}`;
}

async function exchangeOutlookCode(code, req = null) {
    const { clientId, clientSecret, tenant } = getMicrosoftCreds();
    if (!clientId || !clientSecret) {
        throw new Error('Credenciales OAuth de Microsoft incompletas en el servidor.');
    }
    const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: getMicrosoftRedirectUri(req),
            grant_type: 'authorization_code',
            scope: 'openid offline_access User.Read Mail.Read'
        })
    });
    const data = await res.json();
    if (!res.ok) {
        throw new Error(`Microsoft rechazó el código: ${data.error_description || data.error || res.status}`);
    }
    return data;
}

async function fetchOutlookUserInfo(accessToken) {
    const res = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!res.ok) return {};
    return res.json();
}

async function refreshOutlookAccessToken(accountRow) {
    const refreshToken = decrypt(accountRow?.outlook_refresh_token_enc);
    if (!refreshToken) return null;
    const { clientId, clientSecret, tenant } = getMicrosoftCreds();
    if (!clientId || !clientSecret) return null;
    try {
        const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                refresh_token: refreshToken,
                client_id: clientId,
                client_secret: clientSecret,
                grant_type: 'refresh_token',
                scope: 'openid offline_access User.Read Mail.Read'
            })
        });
        const data = await res.json();
        if (!res.ok) {
            console.warn(`⚠️ [Outlook OAuth] Refresh falló (${accountRow.tenant_slug}):`, data.error_description || data.error);
            return null;
        }
        if (data.refresh_token) {
            await dbManager.masterPool.query(
                'UPDATE payment_email_accounts SET outlook_refresh_token_enc = $1, updated_at = NOW() WHERE tenant_slug = $2',
                [encrypt(data.refresh_token), accountRow.tenant_slug]
            );
        }
        return data.access_token || null;
    } catch (err) {
        console.warn(`⚠️ [Outlook OAuth] Error de red en refresh (${accountRow.tenant_slug}):`, err.message);
        return null;
    }
}

// ─── Bank Email Parsing ───────────────────────────────────────────────────────
function parseMoney(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;

    let str = String(value).trim().replace(/[^0-9.,-]/g, '');
    if (!str) return null;

    const hasComma = str.includes(',');
    const hasDot = str.includes('.');

    if (hasComma && hasDot) {
        const lastComma = str.lastIndexOf(',');
        const lastDot = str.lastIndexOf('.');
        if (lastComma > lastDot) {
            str = str.replace(/\./g, '').replace(',', '.');
        } else {
            str = str.replace(/,/g, '');
        }
    } else if (hasComma) {
        const commaCount = (str.match(/,/g) || []).length;
        if (commaCount > 1) {
            str = str.replace(/,/g, '');
        } else if (/^[+-]?\d+,[0-9]{3}$/.test(str)) {
            str = str.replace(',', '');
        } else {
            str = str.replace(',', '.');
        }
    } else if (hasDot) {
        const dotCount = (str.match(/\./g) || []).length;
        if (dotCount > 1) {
            str = str.replace(/\./g, '');
        } else if (/^[+-]?\d+\.[0-9]{3}$/.test(str)) {
            str = str.replace('.', '');
        }
    }

    const amount = Number(str);
    return Number.isFinite(amount) ? amount : null;
}

function inferMovement(rawEmail) {
    const text = String(rawEmail || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

    if (/(compraste|enviaste|transferiste|pagaste|retiraste|hiciste una transferencia|hiciste un pago|realizaste una transferencia|realizaste un pago|transferencia a terceros|transferencia realizada|pago realizado|compra realizada|retiro|debito|debitado|salio de tu cuenta|debitamos de tu cuenta|cargo a tu cuenta|desde (?:la|tu) cuenta terminada en)/.test(text)) {
        return 'outgoing';
    }
    if (/recibiste|recibido|abono recibido|transferencia recibida|consignacion recibida|ingreso a tu cuenta|deposito recibido|se acredito/.test(text)) {
        return 'incoming';
    }
    return 'incoming';
}

function normalizeReference(reference) {
    if (!reference) return null;
    const value = String(reference).trim();
    if (value.length <= 100) return value;
    let hash = 0;
    for (let i = 0; i < value.length; i++) {
        hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
    }
    return `EXT-${Math.abs(hash).toString(36).padStart(8, '0')}-${value.slice(-12)}`;
}

function stripHtml(html) {
    return String(html || '')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

const BANK_PATTERNS = [
    [/bancolombia/i, 'Bancolombia'],
    [/davivienda/i, 'Davivienda'],
    [/bbva/i, 'BBVA'],
    [/bogota|bogotá/i, 'Banco de Bogotá'],
    [/nequi/i, 'Nequi'],
    [/daviplata/i, 'Daviplata'],
    [/occidente/i, 'Banco de Occidente']
];

function detectBank(from, subject, fullText) {
    const headerText = `${from || ''} ${subject || ''}`;
    for (const [re, name] of BANK_PATTERNS) {
        if (re.test(headerText)) return name;
    }
    for (const [re, name] of BANK_PATTERNS) {
        if (re.test(fullText || '')) return name;
    }
    return 'Bancolombia';
}

const PAYER_PATTERNS = [
    /\bde\s+(.+?)\s+(?:a|en|hacia|para)\s+(?:tu|su|la|mi)s?\s+cuentas?\b/i,
    /\bde\s+(.+?)\s+(?:a|en)\s+cuentas?\b/i,
    /\b(?:transferencia|pago|consignaci[óo]n|giro)\s+de\s+(.+?)(?=\s*[,.;]|\s+el\s|\s+por\s|\s+a\s+las\s|$)/i
];

function isValidPayerName(s) {
    if (!s) return false;
    const clean = s.trim();
    return clean.length >= 3
        && clean.length <= 60
        && !/[$\d]/.test(clean)
        && !/^(la|el|los|las|un|una)\b/i.test(clean)
        && !/nuestros\s+agentes/i.test(clean);
}

function extractPayerName(text) {
    const src = String(text || '');
    for (const re of PAYER_PATTERNS) {
        const m = src.match(re);
        if (m && m[1]) {
            const name = m[1].replace(/\s+/g, ' ').trim();
            if (isValidPayerName(name)) return name;
        }
    }
    return 'Desconocido';
}

function parseBankEmail({ messageId, subject = '', from = '', bodyText = '', receivedAt = null }) {
    const cleanBody = stripHtml(bodyText);
    const fullText = `${subject}\n${cleanBody}`;

    // Extract money amount (prefer $ prefix or "por $..." / "por ...")
    let amount = null;
    const moneyPatterns = [
        /(?:por|valor|monto|recibiste|compraste|transferiste|pago|abono)\s*(?:de|:)?\s*\$\s*([0-9.,]+)/i,
        /\$\s*([0-9][0-9.,]{2,})/i,
        /COP\s*([0-9][0-9.,]{2,})/i
    ];
    for (const pat of moneyPatterns) {
        const m = fullText.match(pat);
        if (m && m[1]) {
            const parsed = parseMoney(m[1]);
            if (parsed && parsed > 0) {
                amount = parsed;
                break;
            }
        }
    }

    if (!amount) return null;

    // Infer bank & payer name
    const bank = detectBank(from, subject, fullText);
    const payerName = extractPayerName(cleanBody) !== 'Desconocido'
        ? extractPayerName(cleanBody)
        : extractPayerName(fullText);

    // Extract reference / approval code
    let reference = null;
    const refMatch = fullText.match(/\b(?:aprobaci[oó]n|referencia|comprobante|nro|no)(?:\s*\.|\s*#|\s*:|\s+)\s*(?=[A-Z0-9-]*\d)([A-Z0-9-]{4,30})\b/i);
    if (refMatch && refMatch[1]) {
        reference = normalizeReference(refMatch[1]);
    } else if (messageId) {
        reference = normalizeReference(`MAIL-${messageId}`);
    }

    const direction = inferMovement(fullText);
    const paymentDate = receivedAt ? new Date(receivedAt).toISOString() : new Date().toISOString();

    return {
        reference,
        amount,
        bank,
        payer_name: payerName,
        payer_account: null,
        payment_date: paymentDate,
        email_subject: String(subject || '').slice(0, 255),
        raw_email: cleanBody.slice(0, 4000),
        direction
    };
}

// ─── Gmail / Outlook Fetchers ─────────────────────────────────────────────────
function decodeBase64Url(data) {
    if (!data) return '';
    const norm = String(data).replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(norm, 'base64').toString('utf8');
}

function extractGmailBody(payload) {
    if (!payload) return '';
    if (payload.body?.data) {
        return decodeBase64Url(payload.body.data);
    }
    if (Array.isArray(payload.parts)) {
        const plain = payload.parts.find((p) => p.mimeType === 'text/plain' && p.body?.data);
        if (plain) return decodeBase64Url(plain.body.data);
        const html = payload.parts.find((p) => p.mimeType === 'text/html' && p.body?.data);
        if (html) return decodeBase64Url(html.body.data);
        for (const p of payload.parts) {
            const nested = extractGmailBody(p);
            if (nested) return nested;
        }
    }
    return '';
}

async function fetchGmailBankMessages(accountRow, senders) {
    const accessToken = await refreshGmailAccessToken(accountRow);
    if (!accessToken) return { ok: false, error: 'Token de Gmail expirado o inválido', messages: [] };

    const lastChecked = accountRow.gmail_last_checked_at
        ? new Date(accountRow.gmail_last_checked_at).getTime()
        : (Date.now() - FIRST_RUN_LOOKBACK_MINUTES * 60 * 1000);
    const afterEpoch = Math.max(0, Math.floor(lastChecked / 1000) - QUERY_SAFETY_MARGIN_SECONDS);

    const fromQuery = senders.length > 0
        ? `(${senders.map((s) => `from:${s}`).join(' OR ')})`
        : 'from:bancolombia';
    const q = `${fromQuery} after:${afterEpoch}`;

    const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=50`;
    const listRes = await fetch(listUrl, {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    const listData = await listRes.json();
    if (!listRes.ok) {
        return { ok: false, error: listData?.error?.message || 'Error consultando Gmail', messages: [] };
    }

    const msgIds = (listData.messages || []).map((m) => m.id);
    const parsedList = [];
    for (const id of msgIds) {
        const msgRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, {
            headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (!msgRes.ok) continue;
        const msg = await msgRes.json();
        const headers = msg.payload?.headers || [];
        const subject = headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '';
        const from = headers.find((h) => h.name.toLowerCase() === 'from')?.value || '';
        const bodyText = extractGmailBody(msg.payload) || msg.snippet || '';
        const internalDate = msg.internalDate ? Number(msg.internalDate) : Date.now();
        parsedList.push({ messageId: id, subject, from, bodyText, receivedAt: internalDate });
    }
    return { ok: true, messages: parsedList };
}

async function fetchOutlookBankMessages(accountRow, senders) {
    const accessToken = await refreshOutlookAccessToken(accountRow);
    if (!accessToken) return { ok: false, error: 'Token de Outlook expirado o inválido', messages: [] };

    const lastChecked = accountRow.outlook_last_checked_at
        ? new Date(accountRow.outlook_last_checked_at).getTime()
        : (Date.now() - FIRST_RUN_LOOKBACK_MINUTES * 60 * 1000);
    const afterIso = new Date(Math.max(0, lastChecked - QUERY_SAFETY_MARGIN_SECONDS * 1000)).toISOString();

    const url = `https://graph.microsoft.com/v1.0/me/messages?$filter=receivedDateTime ge ${afterIso}&$top=50&$select=id,subject,from,receivedDateTime,body,bodyPreview`;
    const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    const data = await res.json();
    if (!res.ok) {
        return { ok: false, error: data?.error?.message || 'Error consultando Outlook', messages: [] };
    }

    const senderSet = new Set(senders.map((s) => s.toLowerCase()));
    const parsedList = [];
    for (const m of data.value || []) {
        const fromAddr = String(m.from?.emailAddress?.address || '').toLowerCase();
        if (senderSet.size > 0 && !senderSet.has(fromAddr) && !fromAddr.includes('bancolombia')) {
            continue;
        }
        parsedList.push({
            messageId: m.id,
            subject: m.subject || '',
            from: fromAddr,
            bodyText: m.body?.content || m.bodyPreview || '',
            receivedAt: m.receivedDateTime || new Date().toISOString()
        });
    }
    return { ok: true, messages: parsedList };
}

async function upsertPaymentRecord(dbPool, parsed) {
    const result = await dbPool.query(
        `INSERT INTO payments
            (reference, amount, bank, payer_name, payer_account, payment_date, email_subject, raw_email, direction, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
         ON CONFLICT (reference, payment_date) WHERE reference IS NOT NULL DO UPDATE
            SET updated_at = NOW(),
                direction = EXCLUDED.direction,
                payer_name = CASE
                    WHEN payments.payer_name IS NULL
                      OR payments.payer_name = 'Desconocido'
                      OR payments.payer_name ILIKE '%nuestros agentes%'
                    THEN EXCLUDED.payer_name
                    ELSE payments.payer_name
                END,
                status = CASE WHEN payments.status = 'pending' THEN 'pending' ELSE payments.status END
         RETURNING id, created_at, updated_at`,
        [
            parsed.reference,
            parsed.amount,
            parsed.bank,
            parsed.payer_name,
            parsed.payer_account,
            parsed.payment_date,
            parsed.email_subject,
            parsed.raw_email,
            parsed.direction
        ]
    );
    const row = result.rows[0];
    return row && row.updated_at <= row.created_at; // true if newly inserted
}

async function syncTenantMailbox(tenantSlug, dbPool) {
    const account = await getAccountRow(tenantSlug);
    if (!account) {
        return { synced: 0, skipped: 0, errors: [], configured: false };
    }

    const rawSenders = account.email_senders || DEFAULT_EMAIL_SENDERS;
    const senders = rawSenders.split(',').map((s) => s.trim()).filter(Boolean);

    let totalSynced = 0;
    let totalSkipped = 0;
    const errors = [];

    if (account.gmail_refresh_token_enc) {
        const res = await fetchGmailBankMessages(account, senders);
        if (!res.ok) {
            errors.push(`Gmail: ${res.error}`);
        } else {
            for (const msg of res.messages) {
                const parsed = parseBankEmail(msg);
                if (!parsed) {
                    totalSkipped++;
                    continue;
                }
                const inserted = await upsertPaymentRecord(dbPool, parsed);
                if (inserted) totalSynced++;
                else totalSkipped++;
            }
            await dbManager.masterPool.query(
                'UPDATE payment_email_accounts SET gmail_last_checked_at = NOW(), updated_at = NOW() WHERE tenant_slug = $1',
                [tenantSlug]
            );
        }
    }

    if (account.outlook_refresh_token_enc) {
        const res = await fetchOutlookBankMessages(account, senders);
        if (!res.ok) {
            errors.push(`Outlook: ${res.error}`);
        } else {
            for (const msg of res.messages) {
                const parsed = parseBankEmail(msg);
                if (!parsed) {
                    totalSkipped++;
                    continue;
                }
                const inserted = await upsertPaymentRecord(dbPool, parsed);
                if (inserted) totalSynced++;
                else totalSkipped++;
            }
            await dbManager.masterPool.query(
                'UPDATE payment_email_accounts SET outlook_last_checked_at = NOW(), updated_at = NOW() WHERE tenant_slug = $1',
                [tenantSlug]
            );
        }
    }

    return {
        configured: Boolean(account.gmail_refresh_token_enc || account.outlook_refresh_token_enc),
        synced: totalSynced,
        skipped: totalSkipped,
        errors
    };
}

module.exports = {
    encrypt,
    decrypt,
    DEFAULT_EMAIL_SENDERS,
    ensureEmailAccountsTable,
    getAccountRow,
    getGoogleCreds,
    getMicrosoftCreds,
    buildGmailAuthorizeUrl,
    exchangeGmailCode,
    fetchGmailUserInfo,
    buildOutlookAuthorizeUrl,
    exchangeOutlookCode,
    fetchOutlookUserInfo,
    syncTenantMailbox
};
