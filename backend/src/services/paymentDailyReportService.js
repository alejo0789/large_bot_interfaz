const { dbManager } = require('../config/database');
const { tenantContext } = require('../utils/tenantContext');
const whatsappFactory = require('./whatsappFactory');
const paymentEmailService = require('./paymentEmailService');
const liztoRouter = require('../routes/lizto');

const GRAPH_API_VERSION = process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
const DAILY_REPORT_TEMPLATE_NAME = 'resumen_diario_ingresos_v2';

let tableReady = false;
async function ensureDailyReportTable() {
    if (tableReady) return;
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS payment_daily_report_configs (
            tenant_slug VARCHAR(120) PRIMARY KEY,
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            send_time VARCHAR(5) NOT NULL DEFAULT '21:00',
            recipient_phone VARCHAR(40),
            lizto_user_id VARCHAR(120),
            lizto_location_id VARCHAR(40),
            template_name VARCHAR(255),
            template_language VARCHAR(20) NOT NULL DEFAULT 'es',
            last_sent_date VARCHAR(10),
            last_sent_at TIMESTAMPTZ,
            last_error TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    tableReady = true;
}

function getColombiaDateAndTime(now = new Date()) {
    const dateStr = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(now);

    const timeParts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Bogota',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(now);

    const hour = timeParts.find((p) => p.type === 'hour')?.value || '00';
    const minute = timeParts.find((p) => p.type === 'minute')?.value || '00';
    return { dateStr, hhmm: `${hour}:${minute}` };
}

function formatCOP(value) {
    const num = Math.round(Number(value || 0));
    return `$${num.toLocaleString('es-CO')}`;
}

function normalizeWaPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`;
    return digits;
}

async function getConfig(tenantSlug) {
    await ensureDailyReportTable();
    const { rows } = await dbManager.masterPool.query(
        'SELECT * FROM payment_daily_report_configs WHERE tenant_slug = $1',
        [tenantSlug]
    );
    return rows[0] || {
        tenant_slug: tenantSlug,
        enabled: false,
        send_time: '21:00',
        recipient_phone: '',
        lizto_user_id: null,
        lizto_location_id: '',
        template_name: '',
        template_language: 'es',
        last_sent_date: null,
        last_sent_at: null,
        last_error: null
    };
}

async function upsertConfig(tenantSlug, payload, userId = null) {
    await ensureDailyReportTable();
    const existing = await getConfig(tenantSlug);
    const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : Boolean(existing.enabled);
    const sendTime = /^\d{2}:\d{2}$/.test(String(payload.send_time || ''))
        ? String(payload.send_time)
        : (existing.send_time || '21:00');
    const recipientPhone = payload.recipient_phone !== undefined
        ? normalizeWaPhone(payload.recipient_phone)
        : (existing.recipient_phone || '');
    const liztoLocationId = payload.lizto_location_id !== undefined
        ? String(payload.lizto_location_id || '').trim()
        : (existing.lizto_location_id || '');
    const templateName = payload.template_name !== undefined
        ? String(payload.template_name || '').trim()
        : (existing.template_name || '');
    const templateLanguage = payload.template_language !== undefined
        ? (String(payload.template_language || '').trim() || 'es')
        : (existing.template_language || 'es');
    const liztoUserId = userId ? String(userId) : (existing.lizto_user_id || null);
    const shouldResetLastSent = (sendTime !== existing.send_time) || (!existing.enabled && enabled);

    const { rows } = await dbManager.masterPool.query(
        `INSERT INTO payment_daily_report_configs (
            tenant_slug, enabled, send_time, recipient_phone,
            lizto_user_id, lizto_location_id, template_name, template_language, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
        ON CONFLICT (tenant_slug) DO UPDATE SET
            enabled = EXCLUDED.enabled,
            send_time = EXCLUDED.send_time,
            recipient_phone = EXCLUDED.recipient_phone,
            lizto_user_id = COALESCE(EXCLUDED.lizto_user_id, payment_daily_report_configs.lizto_user_id),
            lizto_location_id = EXCLUDED.lizto_location_id,
            template_name = EXCLUDED.template_name,
            template_language = EXCLUDED.template_language,
            last_sent_date = CASE WHEN $9 THEN NULL ELSE payment_daily_report_configs.last_sent_date END,
            last_error = CASE WHEN $9 THEN NULL ELSE payment_daily_report_configs.last_error END,
            updated_at = NOW()
        RETURNING *`,
        [tenantSlug, enabled, sendTime, recipientPhone, liztoUserId, liztoLocationId, templateName, templateLanguage, shouldResetLastSent]
    );
    return rows[0];
}

async function resolveLiztoScope(tenantSlug, preferredUserId) {
    if (preferredUserId) {
        const { rows } = await dbManager.masterPool.query(
            'SELECT user_id FROM lizto_credentials WHERE user_id = $1 AND tenant_slug = $2 LIMIT 1',
            [String(preferredUserId), tenantSlug]
        );
        if (rows[0]) {
            const uid = String(rows[0].user_id);
            return { userId: uid, tenantSlug: String(tenantSlug), cacheKey: `${uid}:${tenantSlug}` };
        }
    }
    const { rows } = await dbManager.masterPool.query(
        'SELECT user_id FROM lizto_credentials WHERE tenant_slug = $1 ORDER BY updated_at DESC LIMIT 1',
        [tenantSlug]
    );
    if (rows[0]) {
        const uid = String(rows[0].user_id);
        return { userId: uid, tenantSlug: String(tenantSlug), cacheKey: `${uid}:${tenantSlug}` };
    }
    return null;
}

async function fetchLiztoIncomeForTenant(tenantSlug, config, dateStr) {
    const scope = await resolveLiztoScope(tenantSlug, config?.lizto_user_id);
    if (!scope) {
        return { accounts: [], total_income: 0, location_name: null, missingCredentials: true };
    }
    const LIZTO_SERVICE_URL = (process.env.LIZTO_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
    const params = { from: dateStr, to: dateStr, only_positive: 'true' };
    if (config?.lizto_location_id) params.location_id = config.lizto_location_id;

    const result = await liztoRouter.callMicroWithAutoRelogin(scope, {
        method: 'get',
        url: `${LIZTO_SERVICE_URL}/api/reports/cash-register-income`,
        params,
        timeout: 45000
    });
    if (result?.missingCredentials) {
        return { accounts: [], total_income: 0, location_name: null, missingCredentials: true };
    }
    return result?.resp?.data || { accounts: [], total_income: 0, location_name: null };
}

async function buildDailySummaryData(tenant, config) {
    const { dateStr } = getColombiaDateAndTime();
    const tenantPool = await dbManager.getPool(tenant.id, tenant.db_url || tenant.db_connection_string);

    // 1. Check if email is linked & sync before reporting (non-blocking if fails)
    let emailConnected = false;
    try {
        const accountRow = await paymentEmailService.getAccountRow(tenant.slug);
        emailConnected = Boolean(accountRow?.gmail_refresh_token_enc || accountRow?.outlook_refresh_token_enc);
        if (emailConnected) {
            await paymentEmailService.syncTenantMailbox(tenant.slug, tenantPool);
        }
    } catch (err) {
        console.warn(`⚠️ [DailyReport] No se pudo sincronizar correo para ${tenant.slug}: ${err.message}`);
    }

    // 2. Real Bancolombia incoming amount from tenant payments table for today (Colombia date)
    let realBancolombia = 0;
    try {
        const { rows } = await tenantPool.query(
            `SELECT COALESCE(SUM(CASE WHEN COALESCE(direction, 'incoming') = 'incoming' THEN amount ELSE 0 END), 0) AS incoming_amount
             FROM payments
             WHERE (payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date = $1::date`,
            [dateStr]
        );
        realBancolombia = Number(rows[0]?.incoming_amount || 0);
    } catch (err) {
        console.warn(`⚠️ [DailyReport] Error consultando payments para ${tenant.slug}: ${err.message}`);
    }

    // 3. Lizto income by payment method for today
    const liztoData = await fetchLiztoIncomeForTenant(tenant.slug, config, dateStr);
    const accounts = Array.isArray(liztoData?.accounts) ? liztoData.accounts : [];
    const bancolombiaAccounts = accounts.filter((a) => /bancolombia/i.test(a.name || ''));
    const otherAccounts = accounts.filter((a) => !/bancolombia/i.test(a.name || ''));

    const liztoBancolombia = bancolombiaAccounts.reduce((s, a) => s + Number(a.total || 0), 0);
    const totalLizto = Number(liztoData?.total_income || accounts.reduce((s, a) => s + Number(a.total || 0), 0));
    const includeRealBancolombia = emailConnected && realBancolombia > 0;
    const diff = realBancolombia - liztoBancolombia;

    const sedeLabel = liztoData?.location_name || tenant.name || tenant.slug;
    const diffText = Math.abs(diff) < 1
        ? 'Cuadrado ($0)'
        : diff > 0
            ? `+${formatCOP(diff)} en banco`
            : `-${formatCOP(Math.abs(diff))} faltante en banco`;

    const otherMethodsLines = otherAccounts.length > 0
        ? otherAccounts.map((a) => `• ${a.name}: ${formatCOP(a.total)}`).join('\n')
        : '• Sin otros medios mayores a $0';
    const otherMethodsCompact = otherAccounts.length > 0
        ? otherAccounts.map((a) => `${a.name}: ${formatCOP(a.total)}`).join(', ')
        : 'Sin otros medios > $0';

    const lines = [
        `📊 *Resumen diario de ingresos - ${sedeLabel}*`,
        `📅 Fecha: ${dateStr}`,
        '',
        `🏦 *Bancolombia (Lizto):* ${formatCOP(liztoBancolombia)}`
    ];

    if (includeRealBancolombia) {
        lines.push(`📩 *Bancolombia Real (Correo):* ${formatCOP(realBancolombia)}`);
        lines.push(`⚖️ *Diferencia:* ${diffText}`);
    }

    lines.push('');
    lines.push('💳 *Otros medios en Lizto:*');
    lines.push(otherMethodsLines);
    lines.push('');
    lines.push(`💰 *Total Lizto del día:* ${formatCOP(totalLizto)}`);

    const textMessage = lines.join('\n');

    const singleLineSummary = includeRealBancolombia
        ? `${sedeLabel} (${dateStr}) | Bancolombia Lizto: ${formatCOP(liztoBancolombia)} | Bancolombia Real: ${formatCOP(realBancolombia)} (${diffText}) | Otros Lizto: ${otherMethodsCompact} | Total Lizto: ${formatCOP(totalLizto)}`
        : `${sedeLabel} (${dateStr}) | Bancolombia Lizto: ${formatCOP(liztoBancolombia)} | Otros Lizto: ${otherMethodsCompact} | Total Lizto: ${formatCOP(totalLizto)}`;

    const realBancolombiaParam = includeRealBancolombia
        ? `${formatCOP(realBancolombia)} (${diffText})`
        : 'Solo Lizto (sin correo/saldo)';

    return {
        dateStr,
        sedeLabel,
        liztoBancolombia,
        realBancolombia,
        includeRealBancolombia,
        diff,
        diffText,
        otherAccounts,
        otherMethodsCompact,
        totalLizto,
        textMessage,
        singleLineSummary,
        structuredParams: [
            `${sedeLabel} (${dateStr})`,
            formatCOP(liztoBancolombia),
            realBancolombiaParam,
            otherMethodsCompact,
            formatCOP(totalLizto)
        ]
    };
}

async function ensureDailyReportMetaTemplate(tenant) {
    const wabaId = tenant?.wa_business_account_id || tenant?.wa_waba_id;
    if (!wabaId || !tenant?.wa_access_token) {
        throw new Error('La sede no tiene configurado WABA ID (wa_business_account_id) o Access Token de WhatsApp Oficial.');
    }

    const checkUrl = `${GRAPH_BASE}/${wabaId}/message_templates?name=${encodeURIComponent(DAILY_REPORT_TEMPLATE_NAME)}`;
    const checkRes = await fetch(checkUrl, {
        headers: { Authorization: `Bearer ${tenant.wa_access_token}` }
    });
    const checkData = await checkRes.json();
    const existing = Array.isArray(checkData?.data)
        ? checkData.data.find((t) => t.name === DAILY_REPORT_TEMPLATE_NAME)
        : null;

    if (existing) {
        await upsertConfig(tenant.slug, {
            template_name: existing.name,
            template_language: existing.language || 'es'
        });
        return {
            created: false,
            exists: true,
            name: existing.name,
            language: existing.language || 'es',
            status: existing.status || 'UNKNOWN'
        };
    }

    const createRes = await fetch(`${GRAPH_BASE}/${wabaId}/message_templates`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${tenant.wa_access_token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            name: DAILY_REPORT_TEMPLATE_NAME,
            category: 'UTILITY',
            language: 'es',
            components: [
                {
                    type: 'BODY',
                    text: '📊 *Resumen diario de ingresos - {{1}}*\n\n🏦 *Bancolombia (Lizto):* {{2}}\n📩 *Bancolombia Real (Correo):* {{3}}\n\n💳 *Otros medios en Lizto:*\n{{4}}\n\n💰 *Total Lizto del día:* {{5}}\n\n_Reporte automático generado por el CRM._',
                    example: {
                        body_text: [[
                            'Sede Cali (2026-12-14)',
                            '$1.200.000',
                            '$1.200.000 (Cuadrado ($0))',
                            'Efectivo: $350.000, Addi: $200.000',
                            '$1.750.000'
                        ]]
                    }
                }
            ]
        })
    });
    const createData = await createRes.json();
    if (!createRes.ok) {
        throw new Error(createData?.error?.error_user_msg || createData?.error?.message || 'Error creando plantilla en Meta');
    }

    await upsertConfig(tenant.slug, {
        template_name: DAILY_REPORT_TEMPLATE_NAME,
        template_language: 'es'
    });

    return {
        created: true,
        exists: false,
        name: DAILY_REPORT_TEMPLATE_NAME,
        language: 'es',
        status: createData.status || 'PENDING',
        id: createData.id || null
    };
}

async function getTemplateParamCount(tenant, templateName) {
    const wabaId = tenant?.wa_business_account_id || tenant?.wa_waba_id;
    if (!wabaId || !tenant?.wa_access_token || !templateName) return null;
    try {
        const url = `${GRAPH_BASE}/${wabaId}/message_templates?name=${encodeURIComponent(templateName)}`;
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${tenant.wa_access_token}` }
        });
        const data = await res.json();
        const tpl = Array.isArray(data?.data) ? data.data.find((t) => t.name === templateName) || data.data[0] : null;
        if (!tpl) return null;
        const bodyComp = (tpl.components || []).find((c) => c.type === 'BODY');
        const matches = String(bodyComp?.text || '').match(/\{\{\d+\}\}/g);
        if (!matches) return 0;
        const maxIdx = Math.max(...matches.map((m) => parseInt(m.replace(/\D/g, ''), 10) || 0));
        return maxIdx;
    } catch {
        return null;
    }
}

async function sendMetaTemplate(tenant, cleanPhone, templateName, templateLanguage, summary) {
    if (!tenant?.wa_phone_number_id || !tenant?.wa_access_token) {
        throw new Error('La sede no tiene configurada la API Oficial de WhatsApp.');
    }

    const paramCount = await getTemplateParamCount(tenant, templateName);
    let parameters = [];
    if (paramCount === 0) {
        parameters = [];
    } else if (paramCount === 1) {
        parameters = [{ type: 'text', text: summary.singleLineSummary.slice(0, 1000) }];
    } else if (paramCount && paramCount > 1 && paramCount < 5) {
        parameters = summary.structuredParams.slice(0, paramCount).map((text) => ({ type: 'text', text: String(text).slice(0, 1000) }));
    } else {
        parameters = summary.structuredParams.map((text) => ({ type: 'text', text: String(text).slice(0, 1000) }));
    }

    const body = {
        messaging_product: 'whatsapp',
        to: cleanPhone,
        type: 'template',
        template: {
            name: templateName,
            language: { code: templateLanguage || 'es' },
            ...(parameters.length > 0
                ? { components: [{ type: 'body', parameters }] }
                : {})
        }
    };

    const res = await fetch(`${GRAPH_BASE}/${tenant.wa_phone_number_id}/messages`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${tenant.wa_access_token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok || !data?.messages?.[0]?.id) {
        throw new Error(data?.error?.message || `Meta API error (${res.status})`);
    }
    return data;
}

async function sendDailyReportForTenant(tenant, config, { isTest = false } = {}) {
    await ensureDailyReportTable();
    const cleanPhone = normalizeWaPhone(config?.recipient_phone);
    if (!cleanPhone) {
        throw new Error('No hay número de WhatsApp destino configurado.');
    }

    const tenantPool = await dbManager.getPool(tenant.id, tenant.db_url || tenant.db_connection_string);
    const summary = await buildDailySummaryData(tenant, config);

    let effectiveTemplateName = config?.template_name || '';
    let effectiveTemplateLang = config?.template_language || 'es';
    if (
        tenant.whatsapp_provider === 'official' &&
        (!effectiveTemplateName || effectiveTemplateName === 'resumen_diario_ingresos' || effectiveTemplateName === DAILY_REPORT_TEMPLATE_NAME)
    ) {
        const ensured = await ensureDailyReportMetaTemplate(tenant);
        effectiveTemplateName = ensured.name;
        effectiveTemplateLang = ensured.language || 'es';
    }

    await tenantContext.run({ tenant, db: tenantPool }, async () => {
        if (tenant.whatsapp_provider === 'official' && effectiveTemplateName) {
            try {
                await sendMetaTemplate(
                    tenant,
                    cleanPhone,
                    effectiveTemplateName,
                    effectiveTemplateLang,
                    summary
                );
            } catch (tplErr) {
                const msg = String(tplErr?.message || '');
                if (msg.includes('132001') || msg.toLowerCase().includes('does not exist')) {
                    let sentFallback = false;
                    if (effectiveTemplateName === DAILY_REPORT_TEMPLATE_NAME) {
                        try {
                            await sendMetaTemplate(tenant, cleanPhone, 'resumen_diario_ingresos', 'es', summary);
                            sentFallback = true;
                        } catch (_) {}
                    }
                    if (!sentFallback) {
                        const textRes = await whatsappFactory.sendText(cleanPhone, summary.textMessage);
                        if (textRes && textRes.success === false) {
                            throw tplErr;
                        }
                    }
                } else {
                    throw tplErr;
                }
            }
        } else {
            const result = await whatsappFactory.sendText(cleanPhone, summary.textMessage);
            if (result && result.success === false) {
                throw new Error(result.error || 'Error enviando mensaje de WhatsApp');
            }
        }
    });

    if (!isTest) {
        await dbManager.masterPool.query(
            `UPDATE payment_daily_report_configs
             SET last_sent_date = $1, last_sent_at = NOW(), last_error = NULL, updated_at = NOW()
             WHERE tenant_slug = $2`,
            [summary.dateStr, tenant.slug]
        );
    }

    return summary;
}

module.exports = {
    DAILY_REPORT_TEMPLATE_NAME,
    ensureDailyReportTable,
    getColombiaDateAndTime,
    getConfig,
    upsertConfig,
    ensureDailyReportMetaTemplate,
    buildDailySummaryData,
    sendDailyReportForTenant
};
