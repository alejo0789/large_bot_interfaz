const { dbManager } = require('../config/database');
const { tenantContext } = require('../utils/tenantContext');
const liztoRouter = require('../routes/lizto');
const conversationService = require('./conversationService');
const { normalizePhone } = require('../utils/phoneUtils');
const messageService = require('./messageService');
const whatsappFactory = require('./whatsappFactory');

const GRAPH_API_VERSION = process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

let tablesReady = false;
async function ensureReminderTables() {
    if (tablesReady) return;
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS appointment_reminder_configs (
            tenant_slug VARCHAR(120) NOT NULL,
            reminder_type VARCHAR(30) NOT NULL DEFAULT 'agenda',
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            send_time VARCHAR(5) NOT NULL DEFAULT '18:00',
            lizto_user_id VARCHAR(120),
            lizto_location_id VARCHAR(40),
            template_name VARCHAR(255),
            template_language VARCHAR(20) NOT NULL DEFAULT 'es',
            variable_mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
            last_sent_date VARCHAR(10),
            last_sent_at TIMESTAMPTZ,
            last_sent_count INTEGER NOT NULL DEFAULT 0,
            last_failed_count INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            confirmation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            confirmation_trigger VARCHAR(120) NOT NULL DEFAULT 'confirmo',
            confirmation_message TEXT,
            confirmation_image_url TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (tenant_slug, reminder_type)
        )
    `);
    await dbManager.masterPool.query(`
        ALTER TABLE appointment_reminder_configs
        ADD COLUMN IF NOT EXISTS reminder_type VARCHAR(30) NOT NULL DEFAULT 'agenda',
        ADD COLUMN IF NOT EXISTS confirmation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS confirmation_trigger VARCHAR(120) NOT NULL DEFAULT 'confirmo',
        ADD COLUMN IF NOT EXISTS confirmation_message TEXT,
        ADD COLUMN IF NOT EXISTS confirmation_image_url TEXT
    `);
    await dbManager.masterPool.query(`
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'appointment_reminder_configs_pkey'
                  AND conrelid = 'appointment_reminder_configs'::regclass
                  AND array_length(conkey, 1) = 1
            ) THEN
                ALTER TABLE appointment_reminder_configs DROP CONSTRAINT appointment_reminder_configs_pkey;
                ALTER TABLE appointment_reminder_configs ADD PRIMARY KEY (tenant_slug, reminder_type);
            END IF;
        END $$;
    `);
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS appointment_reminder_logs (
            id SERIAL PRIMARY KEY,
            tenant_slug VARCHAR(120) NOT NULL,
            reminder_type VARCHAR(30) NOT NULL DEFAULT 'agenda',
            target_date VARCHAR(10) NOT NULL,
            reservation_id VARCHAR(80) NOT NULL,
            customer_phone VARCHAR(40),
            customer_name VARCHAR(255),
            status VARCHAR(30) NOT NULL,
            error TEXT,
            sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            confirmed_at TIMESTAMPTZ,
            UNIQUE (tenant_slug, reminder_type, target_date, reservation_id)
        )
    `);
    await dbManager.masterPool.query(`
        ALTER TABLE appointment_reminder_logs
        ADD COLUMN IF NOT EXISTS reminder_type VARCHAR(30) NOT NULL DEFAULT 'agenda',
        ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ
    `);
    await dbManager.masterPool.query(`
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'appointment_reminder_logs_tenant_slug_target_date_reservation_id_key'
                  AND conrelid = 'appointment_reminder_logs'::regclass
            ) THEN
                ALTER TABLE appointment_reminder_logs DROP CONSTRAINT appointment_reminder_logs_tenant_slug_target_date_reservation_id_key;
            END IF;
        END $$;
    `);
    await dbManager.masterPool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_reminder_logs_unique
        ON appointment_reminder_logs (tenant_slug, reminder_type, target_date, reservation_id)
    `);
    tablesReady = true;
}

function normalizeReminderType(t) {
    return t === 'post_care' ? 'post_care' : 'agenda';
}

function getTargetDateForType(reminderType = 'agenda', now = new Date()) {
    if (normalizeReminderType(reminderType) === 'post_care') {
        return getTodayColombiaDateAndTime(now).dateStr;
    }
    return getTomorrowColombiaDateStr(now);
}

function getTodayColombiaDateAndTime(now = new Date()) {
    const dateStr = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(now);

    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Bogota',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(now);

    const hour = parts.find((p) => p.type === 'hour')?.value || '00';
    const minute = parts.find((p) => p.type === 'minute')?.value || '00';
    return { dateStr, hhmm: `${hour}:${minute}` };
}

function getTomorrowColombiaDateStr(now = new Date()) {
    const { dateStr } = getTodayColombiaDateAndTime(now);
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + 1));
    return dt.toISOString().slice(0, 10);
}

function formatTime12h(hm) {
    const m = String(hm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(hm || '');
    let h = parseInt(m[1], 10);
    const min = m[2];
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${min} ${ampm}`;
}

function normalizeWaPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`;
    return digits;
}

async function getConfig(tenantSlug, reminderType = 'agenda') {
    await ensureReminderTables();
    const rType = normalizeReminderType(reminderType);
    const { rows } = await dbManager.masterPool.query(
        'SELECT * FROM appointment_reminder_configs WHERE tenant_slug = $1 AND reminder_type = $2',
        [tenantSlug, rType]
    );
    return rows[0] || {
        tenant_slug: tenantSlug,
        reminder_type: rType,
        enabled: false,
        send_time: rType === 'post_care' ? '20:00' : '18:00',
        lizto_user_id: null,
        lizto_location_id: '',
        template_name: '',
        template_language: 'es',
        variable_mapping: { '1': 'first_name', '2': 'time_12h', '3': 'service_name' },
        last_sent_date: null,
        last_sent_at: null,
        last_sent_count: 0,
        last_failed_count: 0,
        last_error: null,
        confirmation_enabled: false,
        confirmation_trigger: 'confirmo',
        confirmation_message: '',
        confirmation_image_url: ''
    };
}

async function upsertConfig(tenantSlug, payload, userId = null, reminderType = null) {
    await ensureReminderTables();
    const rType = normalizeReminderType(reminderType || payload?.reminder_type);
    const existing = await getConfig(tenantSlug, rType);
    const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : Boolean(existing.enabled);
    const sendTime = /^\d{2}:\d{2}$/.test(String(payload.send_time || ''))
        ? String(payload.send_time)
        : (existing.send_time || (rType === 'post_care' ? '20:00' : '18:00'));
    const liztoLocationId = payload.lizto_location_id !== undefined
        ? String(payload.lizto_location_id || '').trim()
        : (existing.lizto_location_id || '');
    const templateName = payload.template_name !== undefined
        ? String(payload.template_name || '').trim()
        : (existing.template_name || '');
    const templateLanguage = payload.template_language !== undefined
        ? (String(payload.template_language || '').trim() || 'es')
        : (existing.template_language || 'es');
    const variableMapping = payload.variable_mapping && typeof payload.variable_mapping === 'object'
        ? payload.variable_mapping
        : (existing.variable_mapping || {});
    const liztoUserId = userId ? String(userId) : (existing.lizto_user_id || null);
    const confirmationEnabled = payload.confirmation_enabled !== undefined
        ? Boolean(payload.confirmation_enabled)
        : Boolean(existing.confirmation_enabled);
    const confirmationTrigger = payload.confirmation_trigger !== undefined
        ? (String(payload.confirmation_trigger || '').trim() || 'confirmo')
        : (existing.confirmation_trigger || 'confirmo');
    const confirmationMessage = payload.confirmation_message !== undefined
        ? String(payload.confirmation_message || '')
        : (existing.confirmation_message || '');
    const confirmationImageUrl = payload.confirmation_image_url !== undefined
        ? String(payload.confirmation_image_url || '').trim()
        : (existing.confirmation_image_url || '');
    const shouldResetLastSent = (sendTime !== existing.send_time) || (!existing.enabled && enabled);

    const { rows } = await dbManager.masterPool.query(
        `INSERT INTO appointment_reminder_configs (
            tenant_slug, reminder_type, enabled, send_time, lizto_user_id, lizto_location_id,
            template_name, template_language, variable_mapping,
            confirmation_enabled, confirmation_trigger, confirmation_message, confirmation_image_url, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, NOW())
        ON CONFLICT (tenant_slug, reminder_type) DO UPDATE SET
            enabled = EXCLUDED.enabled,
            send_time = EXCLUDED.send_time,
            lizto_user_id = COALESCE(EXCLUDED.lizto_user_id, appointment_reminder_configs.lizto_user_id),
            lizto_location_id = EXCLUDED.lizto_location_id,
            template_name = EXCLUDED.template_name,
            template_language = EXCLUDED.template_language,
            variable_mapping = EXCLUDED.variable_mapping,
            confirmation_enabled = EXCLUDED.confirmation_enabled,
            confirmation_trigger = EXCLUDED.confirmation_trigger,
            confirmation_message = EXCLUDED.confirmation_message,
            confirmation_image_url = EXCLUDED.confirmation_image_url,
            last_sent_date = CASE WHEN $14 THEN NULL ELSE appointment_reminder_configs.last_sent_date END,
            last_error = CASE WHEN $14 THEN NULL ELSE appointment_reminder_configs.last_error END,
            updated_at = NOW()
        RETURNING *`,
        [
            tenantSlug,
            rType,
            enabled,
            sendTime,
            liztoUserId,
            liztoLocationId,
            templateName,
            templateLanguage,
            JSON.stringify(variableMapping),
            confirmationEnabled,
            confirmationTrigger,
            confirmationMessage,
            confirmationImageUrl,
            shouldResetLastSent
        ]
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
    if (preferredUserId) {
        const userFallback = await dbManager.masterPool.query(
            'SELECT user_id, tenant_slug FROM lizto_credentials WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1',
            [String(preferredUserId)]
        );
        if (userFallback.rows[0]) {
            const uid = String(userFallback.rows[0].user_id);
            const tSlug = String(userFallback.rows[0].tenant_slug);
            return { userId: uid, tenantSlug: tSlug, cacheKey: `${uid}:${tSlug}` };
        }
    }
    return null;
}

async function fetchAppointmentsForTenant(tenantSlug, config, targetDateStr) {
    const scope = await resolveLiztoScope(tenantSlug, config?.lizto_user_id);
    if (!scope) {
        throw new Error('No hay credenciales de Lizto conectadas para esta sede.');
    }
    const LIZTO_SERVICE_URL = (process.env.LIZTO_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
    const params = { date: targetDateStr };
    if (config?.lizto_location_id) params.location_id = config.lizto_location_id;

    const result = await liztoRouter.callMicroWithAutoRelogin(scope, {
        method: 'get',
        url: `${LIZTO_SERVICE_URL}/api/calendar/appointments`,
        params,
        timeout: 45000
    });
    if (result?.missingCredentials) {
        throw new Error('No hay credenciales de Lizto conectadas para esta sede.');
    }
    return result?.resp?.data || { date: targetDateStr, items: [], count: 0 };
}

async function fetchTemplateMetaDetails(tenant, templateName) {
    const wabaId = tenant?.wa_business_account_id;
    if (!wabaId || !tenant?.wa_access_token || !templateName) return null;
    try {
        const url = `${GRAPH_BASE}/${wabaId}/message_templates?name=${encodeURIComponent(templateName)}`;
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${tenant.wa_access_token}` }
        });
        const data = await res.json();
        const tpl = Array.isArray(data?.data)
            ? data.data.find((t) => t.name === templateName) || data.data[0]
            : null;
        if (!tpl) return null;
        const bodyComp = (tpl.components || []).find((c) => c.type === 'BODY');
        const headerComp = (tpl.components || []).find((c) => c.type === 'HEADER');
        const headerFormat = headerComp?.format || null;
        const bodyText = String(bodyComp?.text || '');
        const matches = bodyText.match(/\{\{\d+\}\}/g);
        const paramCount = matches
            ? Math.max(...matches.map((m) => parseInt(m.replace(/\D/g, ''), 10) || 0))
            : 0;
        return {
            name: tpl.name,
            language: tpl.language || 'es',
            bodyText,
            paramCount,
            headerFormat
        };
    } catch {
        return null;
    }
}

function resolveAppointmentField(fieldKey, appt, sedeName) {
    switch (fieldKey) {
        case 'first_name':
            return appt.first_name || 'Cliente';
        case 'customer_name':
            return appt.customer_name || 'Cliente';
        case 'time_12h':
            return formatTime12h(appt.start_time);
        case 'time_24h':
            return appt.start_time || '';
        case 'date':
            return appt.date || '';
        case 'service_name':
            return appt.service_name || 'tu cita';
        case 'staff_name':
            return appt.staff_name || 'nuestro equipo';
        case 'sede_name':
            return sedeName || '';
        default:
            return appt.first_name || '';
    }
}

async function getTemplateHeaderImageUrl(tenant, templateName, tenantPool = null) {
    if (!tenant || !templateName) return null;
    try {
        const pool = tenantPool || await dbManager.getPool(tenant.id, tenant.db_url || tenant.db_connection_string);
        if (!pool) return null;
        const { rows } = await pool.query(
            'SELECT media_url FROM official_templates_media WHERE template_name = $1 LIMIT 1',
            [templateName]
        );
        return rows[0]?.media_url || null;
    } catch {
        return null;
    }
}

async function sendMetaReminderTemplate(tenant, cleanPhone, templateName, templateLanguage, tplDetails, appt, mapping, sedeName, headerImageUrl = null) {
    if (!tenant?.wa_phone_number_id || !tenant?.wa_access_token) {
        throw new Error('La sede no tiene configurada la API Oficial de WhatsApp.');
    }

    const paramCount = tplDetails?.paramCount ?? 0;
    const parameters = [];
    for (let i = 1; i <= paramCount; i++) {
        const fieldKey = mapping?.[String(i)] || (i === 1 ? 'first_name' : i === 2 ? 'time_12h' : 'service_name');
        const val = String(resolveAppointmentField(fieldKey, appt, sedeName) || '-').slice(0, 1000);
        parameters.push({ type: 'text', text: val });
    }

    const templateComponents = [];
    if (tplDetails?.headerFormat === 'IMAGE') {
        if (!headerImageUrl) {
            throw new Error(`La plantilla "${templateName}" requiere una imagen de encabezado y no tiene una imagen asociada.`);
        }
        templateComponents.push({
            type: 'header',
            parameters: [{ type: 'image', image: { link: headerImageUrl } }]
        });
    }
    if (parameters.length > 0) {
        templateComponents.push({ type: 'body', parameters });
    }

    const body = {
        messaging_product: 'whatsapp',
        to: cleanPhone,
        type: 'template',
        template: {
            name: templateName,
            language: { code: templateLanguage || 'es' },
            ...(templateComponents.length > 0 ? { components: templateComponents } : {})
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

    let renderedText = tplDetails?.bodyText || `📋 [Recordatorio: ${templateName}]`;
    parameters.forEach((p, idx) => {
        renderedText = renderedText.replace(new RegExp(`\\{\\{${idx + 1}\\}\\}`, 'g'), p.text);
    });

    return { whatsappId: data.messages[0].id, renderedText };
}

async function sendRemindersForTenant(tenant, config, { isTest = false, testPhone = null } = {}) {
    await ensureReminderTables();
    if (!config?.template_name) {
        throw new Error('Selecciona una plantilla Meta para enviar los recordatorios.');
    }
    if (tenant.whatsapp_provider !== 'official') {
        throw new Error('Esta sede no tiene activa la API Oficial de WhatsApp.');
    }

    const rType = normalizeReminderType(config?.reminder_type);
    const { dateStr: todayStr } = getTodayColombiaDateAndTime();
    const targetDate = getTargetDateForType(rType);
    const liztoResp = await fetchAppointmentsForTenant(tenant.slug, config, targetDate);
    const sedeName = liztoResp?.location_name || tenant.name || tenant.slug;
    const allItems = Array.isArray(liztoResp?.items) ? liztoResp.items : [];

    const tenantPool = await dbManager.getPool(tenant.id, tenant.db_url || tenant.db_connection_string);
    const tplDetails = await fetchTemplateMetaDetails(tenant, config.template_name);
    const effectiveLang = tplDetails?.language || config.template_language || 'es';
    const mapping = config.variable_mapping || {};
    const headerImageUrl = tplDetails?.headerFormat === 'IMAGE'
        ? await getTemplateHeaderImageUrl(tenant, config.template_name, tenantPool)
        : null;

    if (tplDetails?.headerFormat === 'IMAGE' && !headerImageUrl) {
        throw new Error(`La plantilla "${config.template_name}" requiere imagen de encabezado, pero no tiene ninguna imagen asociada en Plantillas.`);
    }

    if (isTest && testPhone) {
        const cleanTestPhone = normalizeWaPhone(testPhone);
        if (!cleanTestPhone) throw new Error('Ingresa un número de WhatsApp válido para la prueba.');
        const sampleAppt = allItems[0] || {
            reservation_id: 'TEST',
            customer_name: 'Clienta Prueba',
            first_name: 'Clienta',
            cellphone: cleanTestPhone,
            date: targetDate,
            start_time: '09:00',
            service_name: 'Alisado',
            staff_name: 'Especialista'
        };
        const sentRes = await sendMetaReminderTemplate(
            tenant,
            cleanTestPhone,
            config.template_name,
            effectiveLang,
            tplDetails,
            sampleAppt,
            mapping,
            sedeName,
            headerImageUrl
        );
        await dbManager.masterPool.query(
            `INSERT INTO appointment_reminder_logs (tenant_slug, reminder_type, target_date, reservation_id, customer_phone, customer_name, status, confirmed_at, sent_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'sent', NULL, NOW())
             ON CONFLICT (tenant_slug, reminder_type, target_date, reservation_id)
             DO UPDATE SET customer_phone = EXCLUDED.customer_phone, status = 'sent', confirmed_at = NULL, error = NULL, sent_at = NOW()`,
            [tenant.slug, rType, targetDate, `TEST-${cleanTestPhone}`, cleanTestPhone, sampleAppt.customer_name || 'Prueba']
        );
        return {
            target_date: targetDate,
            total_appointments: allItems.length,
            sent: 1,
            failed: 0,
            skipped_no_phone: 0,
            already_sent: 0,
            test_phone: cleanTestPhone,
            preview_text: sentRes.renderedText
        };
    }

    const { rows: alreadyRows } = await dbManager.masterPool.query(
        `SELECT reservation_id FROM appointment_reminder_logs
         WHERE tenant_slug = $1 AND reminder_type = $2 AND target_date = $3 AND status = 'sent'`,
        [tenant.slug, rType, targetDate]
    );
    const alreadySentIds = new Set(alreadyRows.map((r) => String(r.reservation_id)));

    let sent = 0;
    let failed = 0;
    let skippedNoPhone = 0;
    let alreadySent = 0;
    const errors = [];

    for (const appt of allItems) {
        const resId = String(appt.reservation_id || `${appt.customer_id || appt.customer_name}_${appt.start_time}`);
        if (alreadySentIds.has(resId)) {
            alreadySent++;
            continue;
        }
        const phone = normalizeWaPhone(appt.cellphone);
        if (!phone || phone.length < 10) {
            skippedNoPhone++;
            continue;
        }

        try {
            const { whatsappId, renderedText } = await sendMetaReminderTemplate(
                tenant,
                phone,
                config.template_name,
                effectiveLang,
                tplDetails,
                appt,
                mapping,
                sedeName,
                headerImageUrl
            );
            sent++;

            await dbManager.masterPool.query(
                `INSERT INTO appointment_reminder_logs (tenant_slug, reminder_type, target_date, reservation_id, customer_phone, customer_name, status)
                 VALUES ($1, $2, $3, $4, $5, $6, 'sent')
                 ON CONFLICT (tenant_slug, reminder_type, target_date, reservation_id) DO UPDATE SET status = 'sent', error = NULL, sent_at = NOW()`,
                [tenant.slug, rType, targetDate, resId, phone, appt.customer_name || 'Cliente']
            );

            await tenantContext.run({ tenant, db: tenantPool }, async () => {
                try {
                    const conv = await conversationService.upsert(phone, appt.customer_name || `Cliente ${phone.slice(-4)}`);
                    const convPhone = conv?.phone || normalizePhone(phone) || phone;
                    await messageService.create({
                        phone: convPhone,
                        sender: 'agent',
                        text: renderedText,
                        status: 'sent',
                        whatsappId,
                        timestamp: new Date().toISOString(),
                        mediaType: headerImageUrl ? 'image' : null,
                        mediaUrl: headerImageUrl || null
                    });
                    await conversationService.updateLastMessage(convPhone, renderedText, true);
                } catch (logErr) {
                    console.warn('⚠️ [Reminder] Error guardando plantilla en conversación:', logErr.message);
                }
            });
        } catch (err) {
            failed++;
            errors.push({ customer: appt.customer_name, phone, error: err.message });
            await dbManager.masterPool.query(
                `INSERT INTO appointment_reminder_logs (tenant_slug, reminder_type, target_date, reservation_id, customer_phone, customer_name, status, error)
                 VALUES ($1, $2, $3, $4, $5, $6, 'failed', $7)
                 ON CONFLICT (tenant_slug, reminder_type, target_date, reservation_id) DO UPDATE SET status = 'failed', error = EXCLUDED.error, sent_at = NOW()`,
                [tenant.slug, rType, targetDate, resId, phone, appt.customer_name || 'Cliente', String(err.message).slice(0, 400)]
            ).catch(() => {});
        }
    }

    if (!isTest) {
        await dbManager.masterPool.query(
            `UPDATE appointment_reminder_configs
             SET last_sent_date = $1, last_sent_at = NOW(), last_sent_count = $2, last_failed_count = $3, last_error = $4, updated_at = NOW()
             WHERE tenant_slug = $5 AND reminder_type = $6`,
            [todayStr, sent, failed, errors[0]?.error || null, tenant.slug, rType]
        );
    }

    return {
        target_date: targetDate,
        total_appointments: allItems.length,
        sent,
        failed,
        skipped_no_phone: skippedNoPhone,
        already_sent: alreadySent,
        errors: errors.slice(0, 10)
    };
}

async function handleIncomingConfirmation({ tenant, tenantPool, phone, messageText }) {
    if (!tenant?.slug || !phone || !messageText) return false;
    await ensureReminderTables();

    const cleanPhone = normalizeWaPhone(phone);
    const last10 = cleanPhone.slice(-10);
    if (!last10) return false;

    const { rows } = await dbManager.masterPool.query(
        `SELECT id, reminder_type, customer_phone, customer_name
         FROM appointment_reminder_logs
         WHERE tenant_slug = $1
           AND status = 'sent'
           AND confirmed_at IS NULL
           AND sent_at >= NOW() - INTERVAL '48 hours'
           AND RIGHT(REGEXP_REPLACE(COALESCE(customer_phone, ''), '\\D', '', 'g'), 10) = $2
         ORDER BY sent_at DESC
         LIMIT 1`,
        [tenant.slug, last10]
    );

    const logRow = rows[0];
    if (!logRow) return false;

    const config = await getConfig(tenant.slug, logRow.reminder_type || 'agenda');
    if (!config?.confirmation_enabled) return false;
    if (!config.confirmation_message && !config.confirmation_image_url) return false;

    const normalizedMsg = String(messageText || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
    const triggerWords = String(config.confirmation_trigger || 'confirmo')
        .split(',')
        .map((w) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim())
        .filter(Boolean);
    if (!triggerWords.includes('confirmado')) triggerWords.push('confirmado');
    if (!triggerWords.includes('confirmo')) triggerWords.push('confirmo');

    const matches = triggerWords.some((w) => normalizedMsg === w || normalizedMsg.includes(w));
    if (!matches) return false;

    await dbManager.masterPool.query(
        'UPDATE appointment_reminder_logs SET confirmed_at = NOW() WHERE id = $1',
        [logRow.id]
    );

    const db = tenantPool || await dbManager.getPool(tenant.id, tenant.db_url || tenant.db_connection_string);
    const textBody = String(config.confirmation_message || '').trim();
    const imageUrl = String(config.confirmation_image_url || '').trim();

    await tenantContext.run({ tenant, db }, async () => {
        let sendRes = null;
        let usedImage = false;
        if (imageUrl) {
            sendRes = await whatsappFactory.sendMedia(phone, imageUrl, 'image', textBody);
            if (!sendRes || sendRes.success !== false) {
                usedImage = true;
            } else if (textBody) {
                console.warn(`⚠️ [ReminderConfirm] Falló envío con imagen (${sendRes.error}), enviando solo texto...`);
                sendRes = await whatsappFactory.sendText(phone, textBody);
            }
        } else if (textBody) {
            sendRes = await whatsappFactory.sendText(phone, textBody);
        }
        if (sendRes && sendRes.success === false) {
            console.warn(`⚠️ [ReminderConfirm] Error enviando 2do mensaje a ${phone}:`, sendRes.error);
            return;
        }
        const convPhone = normalizePhone(phone) || phone;
        try {
            const saved = await messageService.create({
                phone: convPhone,
                sender: 'agent',
                text: textBody || '📷 Imagen de confirmación',
                status: 'sent',
                whatsappId: sendRes?.messageId || null,
                timestamp: new Date().toISOString(),
                mediaType: usedImage ? 'image' : null,
                mediaUrl: usedImage ? imageUrl : null
            });
            await conversationService.updateLastMessage(convPhone, textBody || '📷 Imagen', true);
            if (global.io) {
                global.io.to(`tenant:${tenant.slug}:conversation:${convPhone}`).emit('new-message', {
                    id: saved.id,
                    phone: convPhone,
                    message: saved.text,
                    sender_type: 'agent',
                    sender_name: 'Sistema',
                    timestamp: saved.timestamp,
                    media_type: usedImage ? 'image' : null,
                    media_url: usedImage ? imageUrl : null
                });
            }
        } catch (logErr) {
            console.warn('⚠️ [ReminderConfirm] Error guardando 2do mensaje en conversación:', logErr.message);
        }
    });

    console.log(`✅ [ReminderConfirm] 2do mensaje enviado para ${tenant.slug} -> ${phone}`);
    return true;
}

module.exports = {
    ensureReminderTables,
    getTodayColombiaDateAndTime,
    getTomorrowColombiaDateStr,
    getTargetDateForType,
    normalizeReminderType,
    getConfig,
    upsertConfig,
    fetchAppointmentsForTenant,
    sendRemindersForTenant,
    handleIncomingConfirmation
};
