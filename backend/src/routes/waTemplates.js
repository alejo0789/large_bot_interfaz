/**
 * WhatsApp Official Templates Routes
 * Requires: tenant with whatsapp_provider = 'official' and valid credentials
 *
 * GET  /api/wa-templates          - Fetch all templates from Meta
 * POST /api/wa-bulk-official       - Send bulk messages using an approved template
 */
const express = require('express');
const router = express.Router();
const fs = require('fs');
const { tenantContext } = require('../utils/tenantContext');
const { asyncHandler, AppError } = require('../middleware/errorHandler');
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const messageService = require('../services/messageService');
const conversationService = require('../services/conversationService');
const instagramService = require('../services/instagramService');

const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0';

const { normalizePhone } = require('../utils/phoneUtils');
const { upload, getUploadUrl, getUploadUrlFromFile } = require('../middleware/upload');

// Middleware to restore AsyncLocalStorage context lost during Multer stream processing
const restoreTenantContext = (req, res, next) => {
    const existing = tenantContext.getStore();
    if (!existing && req.tenant && req.db) {
        tenantContext.run({ tenant: req.tenant, db: req.db }, next);
    } else {
        next();
    }
};

// ─── Helper: get Official API config from tenant context ───────────────────────
function getOfficialConfig(req = null) {
    const ctx = tenantContext.getStore();
    const tenant = ctx?.tenant || (req && req.tenant);
    if (!tenant) throw new AppError('Sin contexto de tenant', 401);
    if (tenant.whatsapp_provider !== 'official') {
        throw new AppError('Esta sede no usa la API Oficial de WhatsApp', 400);
    }
    if (!tenant.wa_access_token || !tenant.wa_phone_number_id) {
        throw new AppError('Credenciales de API Oficial no configuradas. Ve a Admin → WhatsApp.', 400);
    }
    return {
        token: tenant.wa_access_token,
        phoneNumberId: tenant.wa_phone_number_id,
        wabaId: tenant.wa_business_account_id,
        tenantSlug: tenant.slug
    };
}

// ─── GET /api/wa-templates ────────────────────────────────────────────────────
// Fetch approved templates from Meta Graph API for this tenant's WABA
router.get('/', asyncHandler(async (req, res) => {
    const { token, phoneNumberId, wabaId } = getOfficialConfig(req);

    if (!wabaId) {
        throw new AppError('No se ha configurado el WhatsApp Business Account ID (WABA ID). Ve a Admin → WhatsApp para agregarlo.', 400);
    }

    // 1. Get Phone Info (optional but good for UI)
    const phoneInfoUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating,messaging_limit_tier&access_token=${token}`;
    const phoneRes = await fetch(phoneInfoUrl);
    const phoneData = await phoneRes.json();

    if (!phoneRes.ok) {
        console.error('[waTemplates] Phone info error:', phoneData);
        throw new AppError(`Error consultando número: ${phoneData?.error?.message || 'Token inválido'}`, 400);
    }

    // 3. Fetch templates from WABA
    const { status = '' } = req.query;
    let url = `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/message_templates?limit=100&access_token=${token}`;
    if (status) url += `&status=${status.toUpperCase()}`;

    const tplRes = await fetch(url);
    const tplData = await tplRes.json();

    if (!tplRes.ok) {
        throw new AppError(`Error obteniendo plantillas: ${tplData?.error?.message || 'Error desconocido'}`, 400);
    }

    // Get database connection and query local image URLs
    const ctx = tenantContext.getStore();
    const db = ctx?.db || req.db;
    let mediaMap = {};

    if (db) {
        try {
            await db.query(`
                CREATE TABLE IF NOT EXISTS official_templates_media (
                    template_name VARCHAR(255) PRIMARY KEY,
                    media_url TEXT NOT NULL,
                    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                );
            `);
            const { rows: mediaRows } = await db.query('SELECT template_name, media_url FROM official_templates_media');
            mediaRows.forEach(row => {
                mediaMap[row.template_name] = row.media_url;
            });
        } catch (dbErr) {
            console.error('Error fetching official templates media:', dbErr.message);
        }
    }

    const templatesWithMedia = (tplData.data || []).map(t => {
        return {
            ...t,
            headerImageUrl: mediaMap[t.name] || null
        };
    });

    res.json({
        success: true,
        templates: templatesWithMedia,
        paging: tplData.paging || null,
        wabaId,
        phoneInfo: {
            id: phoneData.id,
            displayPhone: phoneData.display_phone_number,
            verifiedName: phoneData.verified_name,
            qualityRating: phoneData.quality_rating
        }
    });
}));

// ─── POST /api/wa-bulk-official ───────────────────────────────────────────────
// Send a template message to a list of contacts
// Body: {
//   templateName: string,
//   templateLanguage: string (e.g. "es_CO"),
//   variables: { [varName]: string },   // static variables for all recipients
//   headerImageUrl?: string,            // if template has image header
//   recipients: [{ phone: string, name?: string }] | tagId | 'all'
//   tagId?: string                      // send to contacts with this tag
// }
// Shared selection for date preview and sending. Calendar days use Colombia time.
function dateRecipientQuery(startDate, endDate) {
    const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
        && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) {
        throw new AppError('Selecciona un rango de fechas válido: desde debe ser anterior o igual a hasta', 400);
    }
    const start = new Date(`${startDate}T00:00:00-05:00`);
    const endExclusive = new Date(Date.parse(`${endDate}T00:00:00-05:00`) + 86400000);
    return {
        sql: `SELECT phone, contact_name as name FROM conversations
              WHERE status = 'active' AND phone IS NOT NULL
                AND phone NOT LIKE '%@lid%'
                AND (phone ~ '^[A-Za-z]{2}[.][0-9]+$'
                  OR LENGTH(REGEXP_REPLACE(phone, '\\D', '', 'g')) BETWEEN 10 AND 13)
                AND last_message_timestamp >= $1
                AND last_message_timestamp < $2`,
        params: [start.toISOString(), endExclusive.toISOString()]
    };
}

router.get('/date-recipients-count', asyncHandler(async (req, res) => {
    getOfficialConfig(req);
    const query = dateRecipientQuery(req.query.startDate, req.query.endDate);
    const db = tenantContext.getStore()?.db || req.db;
    if (!db) throw new AppError('Sin conexión a base de datos del tenant', 500);
    const { rows } = await db.query(`SELECT COUNT(*) as total FROM (${query.sql}) recipients`, query.params);
    res.json({ total: Number(rows[0].total) });
}));

router.post('/bulk-send', asyncHandler(async (req, res) => {
    const { token, phoneNumberId, tenantSlug } = getOfficialConfig(req);
    const {
        templateName,
        templateLanguage,
        variables = {},
        headerImageUrl = null,
        recipients = [],
        tagId = null,
        selectionMode = 'manual',
        templateText = '',
        createCampaign = true,
        campaignName = null,
        recoveryAiEnabled = null,
        highlightConversations = false,
        highlightColor = '#7c3aed',
        startDate = null,
        endDate = null
    } = req.body;

    const finalHighlightColor = (highlightConversations && /^#[0-9a-fA-F]{6}$/.test(String(highlightColor || '')))
        ? String(highlightColor)
        : '#7c3aed';
    const shouldSetRecoveryAi = Boolean(createCampaign && typeof recoveryAiEnabled === 'boolean');
    const shouldHighlight = Boolean(createCampaign && highlightConversations);
    const finalCampaignLabel = (campaignName && String(campaignName).trim()) ? String(campaignName).trim() : templateName;

    if (!templateName || !templateLanguage) {
        throw new AppError('templateName y templateLanguage son requeridos', 400);
    }

    const dateQuery = selectionMode === 'date' ? dateRecipientQuery(startDate, endDate) : null;

    // Save/Update image URL locally for this template if provided
    if (headerImageUrl) {
        const ctx = tenantContext.getStore();
        const db = ctx?.db || req.db;
        if (db) {
            try {
                await db.query(`
                    CREATE TABLE IF NOT EXISTS official_templates_media (
                        template_name VARCHAR(255) PRIMARY KEY,
                        media_url TEXT NOT NULL,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                    );
                `);
                
                await db.query(`
                    INSERT INTO official_templates_media (template_name, media_url)
                    VALUES ($1, $2)
                    ON CONFLICT (template_name)
                    DO UPDATE SET media_url = EXCLUDED.media_url
                `, [templateName, headerImageUrl]);
                
                console.log(`✅ Stored/Updated image mapping for official template "${templateName}" to: ${headerImageUrl}`);
            } catch (dbErr) {
                console.error('Error updating template media URL in bulk-send:', dbErr.message);
            }
        }
    }

    // Resolve recipient list
    let contactList = [];

    if (dateQuery) {
        const db = tenantContext.getStore()?.db || req.db;
        if (!db) throw new AppError('Sin conexión a base de datos del tenant', 500);
        const { rows } = await db.query(`${dateQuery.sql} ORDER BY phone`, dateQuery.params);
        contactList = rows;
    } else if (selectionMode === 'tag' && tagId) {
        // Include Meta user IDs as well as phone numbers; neither is an Evolution LID.
        const ctx = tenantContext.getStore();
        const db = ctx?.db || req.db;
        if (!db) throw new AppError('Sin conexión a base de datos del tenant', 500);

        const { rows } = await db.query(`
            SELECT c.phone, c.contact_name as name
            FROM conversations c
            WHERE EXISTS (
                SELECT 1 FROM conversation_tags ct
                WHERE ct.conversation_phone = c.phone AND ct.tag_id = $1
              )
              AND c.phone IS NOT NULL
              AND c.phone NOT LIKE '%@lid%'
              AND (
                c.phone ~ '^[A-Za-z]{2}[.][0-9]+$'
                OR LENGTH(REGEXP_REPLACE(c.phone, '\\D', '', 'g')) BETWEEN 10 AND 13
              )
            ORDER BY
              CASE WHEN c.phone LIKE '+573%' OR c.phone LIKE '573%' THEN 0 ELSE 1 END,
              c.phone
        `, [tagId]);
        contactList = rows;
    } else if (selectionMode === 'all') {
        const ctx = tenantContext.getStore();
        const db = ctx?.db || req.db;
        if (!db) throw new AppError('Sin conexión a base de datos del tenant', 500);

        const { rows } = await db.query(`
            SELECT phone, contact_name as name FROM conversations
            WHERE phone IS NOT NULL
              AND status = 'active'
              AND phone NOT LIKE '%@lid%'
              AND (
                phone ~ '^[A-Za-z]{2}[.][0-9]+$'
                OR LENGTH(REGEXP_REPLACE(phone, '\\D', '', 'g')) BETWEEN 10 AND 13
              )
            ORDER BY
              CASE WHEN phone LIKE '+573%' OR phone LIKE '573%' THEN 0 ELSE 1 END,
              phone
        `);
        contactList = rows;
    } else {
        // Manual / import list
        contactList = Array.isArray(recipients)
            ? recipients.map(r => typeof r === 'string' ? { phone: r, name: '' } : { phone: r.phone, name: r.name || '' })
            : [];

        // Fill missing names from existing CRM conversations when available
        const missingNamePhones = contactList
            .filter(c => c.phone && !String(c.name || '').trim())
            .map(c => normalizePhone(String(c.phone)));
        if (missingNamePhones.length > 0) {
            const db = tenantContext.getStore()?.db || req.db;
            if (db) {
                try {
                    const { rows: nameRows } = await db.query(
                        `SELECT phone, contact_name FROM conversations WHERE phone = ANY($1::text[]) AND contact_name IS NOT NULL AND contact_name <> ''`,
                        [missingNamePhones]
                    );
                    const nameMap = new Map(nameRows.map(r => [r.phone, r.contact_name]));
                    contactList = contactList.map(c => {
                        if (String(c.name || '').trim()) return c;
                        const found = nameMap.get(normalizePhone(String(c.phone)));
                        return found ? { ...c, name: found } : c;
                    });
                } catch (lookupErr) {
                    console.warn('[waTemplates] Could not backfill contact names:', lookupErr.message);
                }
            }
        }
    }

    const formatFirstName = (fullName, fallback = '') => {
        const cleaned = String(fullName || '').trim();
        if (!cleaned || /^\+?\d+$/.test(cleaned) || /^usuario\s+\d+$/i.test(cleaned)) {
            return fallback;
        }
        const first = cleaned.split(/\s+/)[0];
        return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
    };

    const resolveTemplateVarValue = (key, rawValue, contactName) => {
        const val = String(rawValue ?? '');
        const full = String(contactName || '').trim();
        const validFull = (full && !/^\+?\d+$/.test(full) && !/^usuario\s+\d+$/i.test(full)) ? full : '';
        const first = formatFirstName(full, '');

        if (/\{\{primer_nombre\}\}/i.test(val)) {
            return val.replace(/\{\{primer_nombre\}\}/gi, first || 'Cliente');
        }
        if (/\{\{nombre_completo\}\}/i.test(val)) {
            return val.replace(/\{\{nombre_completo\}\}/gi, validFull || 'Cliente');
        }

        const isNameVar = ['nombre', 'name', 'contacto'].includes(String(key || '').toLowerCase());
        if (isNameVar && validFull) {
            return validFull;
        }
        return val;
    };

    if (contactList.length === 0) {
        throw new AppError('No hay destinatarios seleccionados', 400);
    }

    const apiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;

    // Build component list for template
    const buildComponents = (contact) => {
        const comps = [];

        // Header (image)
        if (headerImageUrl) {
            comps.push({
                type: 'header',
                parameters: [{ type: 'image', image: { link: headerImageUrl } }]
            });
        }

        // Body variables — support {{primer_nombre}}, {{nombre_completo}}, and legacy {{nombre}}
        const bodyParams = Object.entries(variables).map(([key, value]) => ({
            type: 'text',
            text: resolveTemplateVarValue(key, value, contact.name)
        }));

        if (bodyParams.length > 0) {
            comps.push({ type: 'body', parameters: bodyParams });
        }

        return comps;
    };

    // Socket.IO emitter helper
    const io = req.app?.get('io');
    const emitToConversation = (phoneNum, event, data) => {
        if (!io || !tenantSlug) return;
        const dbPhone = normalizePhone(phoneNum);
        const purePhone = phoneNum.replace(/\D/g, '');
        
        // Emit to specific conversation room (tenant-scoped)
        io.to(`tenant:${tenantSlug}:conversation:${purePhone}`).emit(event, data);
        
        // Emit to tenant-specific conversations list room
        io.to(`tenant:${tenantSlug}:conversations:list`).emit('conversation-updated', {
            phone: dbPhone,
            lastMessage: data.message,
            timestamp: data.timestamp || new Date().toISOString(),
            contact_name: data.contact_name,
            unread: 0,
            sender_type: 'agent'
        });
    };

    // Send in batches of 20 with 1s delay between batches to respect rate limits
    const BATCH_SIZE = 20;
    const DELAY_MS = 1000;
    let sent = 0, failed = 0;
    const errors = [];
    const successPhones = [];

    for (let i = 0; i < contactList.length; i += BATCH_SIZE) {
        const batch = contactList.slice(i, i + BATCH_SIZE);

        await Promise.all(batch.map(async (contact) => {
            const rawPhone = String(contact.phone || '').trim();
            if (rawPhone.startsWith('instagram_')) {
                try {
                    const instagramPhone = normalizePhone(rawPhone);
                    const varEntries = Object.entries(variables);
                    let textRepresentation = templateText || `📋 [Plantilla: ${templateName}]`;
                    for (const [key, value] of varEntries) {
                        const replacement = resolveTemplateVarValue(key, value, contact.name);
                        textRepresentation = textRepresentation.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), replacement || `{{${key}}}`);
                    }

                    const textResult = await instagramService.sendMessage(instagramPhone, textRepresentation);
                    let imageSent = false;
                    let imageMessageId = null;
                    if (headerImageUrl) {
                        try {
                            const imageResult = await instagramService.sendImage(instagramPhone, headerImageUrl);
                            imageSent = Boolean(imageResult.success);
                            imageMessageId = imageResult.messageId || null;
                        } catch (imageError) {
                            console.warn(`[WA Template → Instagram] Text sent; image skipped for ${instagramPhone}: ${imageError.message}`);
                        }
                    }

                    sent++;
                    successPhones.push({ phone: instagramPhone, name: contact.name || '' });
                    const contactName = contact.name || 'Contacto de Instagram';
                    await conversationService.upsert(instagramPhone, contactName, 'instagram');
                    const savedMsg = await messageService.create({
                        phone: instagramPhone,
                        sender: 'agent',
                        text: textRepresentation,
                        status: 'sent',
                        whatsappId: textResult.messageId || imageMessageId,
                        timestamp: new Date().toISOString(),
                        mediaType: imageSent ? 'image' : null,
                        mediaUrl: imageSent ? headerImageUrl : null
                    });
                    await conversationService.updateLastMessage(instagramPhone, textRepresentation, true);
                    const io = req.app?.get('io');
                    if (io && tenantSlug) {
                        io.to(`tenant:${tenantSlug}:conversations:list`).emit('conversation-updated', {
                            phone: instagramPhone,
                            lastMessage: textRepresentation,
                            timestamp: new Date().toISOString(),
                            contact_name: contactName,
                            unread: 0,
                            sender_type: 'agent'
                        });
                        io.to(`tenant:${tenantSlug}:conversation:${instagramPhone}`).emit('new-message', {
                            id: savedMsg.id,
                            phone: instagramPhone,
                            contact_name: contactName,
                            message: textRepresentation,
                            whatsapp_id: textResult.messageId || imageMessageId,
                            sender_type: 'agent',
                            sender_name: 'Sistema',
                            unread: 0,
                            timestamp: new Date().toISOString(),
                            media_type: imageSent ? 'image' : null,
                            media_url: imageSent ? headerImageUrl : null
                        });
                    }
                } catch (err) {
                    failed++;
                    errors.push({ phone: rawPhone, error: err.message });
                }
                return;
            }
            const isMetaUserId = /^[A-Za-z]{2}\.[0-9]+$/.test(rawPhone);
            const phoneDigits = rawPhone.replace(/\D/g, '');
            const isPhoneNumber = /^[+\d\s().-]+$/.test(rawPhone)
                && phoneDigits.length >= 10 && phoneDigits.length <= 13;
            if (!isMetaUserId && !isPhoneNumber) {
                failed++;
                errors.push({ phone: rawPhone, error: 'Identificador no válido para API Oficial (se omiten LIDs y números incompletos)' });
                return;
            }

            const phone = isMetaUserId ? rawPhone : normalizePhone(phoneDigits);
            if (!phone || phone.includes('@lid')) {
                failed++;
                errors.push({ phone: rawPhone, error: 'Formato de teléfono no válido' });
                return;
            }

            const body = {
                messaging_product: 'whatsapp',
                ...(isMetaUserId ? { recipient: phone } : { to: phone.replace(/\D/g, '') }),
                type: 'template',
                template: {
                    name: templateName,
                    language: { code: templateLanguage },
                    components: buildComponents(contact)
                }
            };

            try {
                const msgRes = await fetch(apiUrl, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(body)
                });
                const msgData = await msgRes.json();
                if (msgRes.ok && msgData.messages?.[0]?.id) {
                    sent++;
                    successPhones.push({ phone: normalizePhone(phone), name: contact.name || '' });
                    
                    const cleanPhone = normalizePhone(phone);
                    const whatsappId = msgData.messages[0].id;

                    // Reconstruct variables used in body message for local DB preview
                    const varEntries = Object.entries(variables);
                    let textRepresentation = templateText || `📋 [Plantilla: ${templateName}]`;
                    
                    if (templateText) {
                        varEntries.forEach(([k, v]) => {
                            const val = resolveTemplateVarValue(k, v, contact.name);
                            textRepresentation = textRepresentation.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), val || `{{${k}}}`);
                        });
                    } else if (varEntries.length > 0) {
                        const varList = varEntries.map(([k, v]) => {
                            const val = resolveTemplateVarValue(k, v, contact.name);
                            return `${k}: "${val}"`;
                        }).join(', ');
                        textRepresentation += `\nVariables: { ${varList} }`;
                    }

                    // 1. Ensure conversation exists to avoid foreign key issues
                    const contactName = contact.name || `Usuario ${cleanPhone.slice(-4)}`;
                    await conversationService.upsert(cleanPhone, contactName);

                    // 2. Save message locally
                    const savedMsg = await messageService.create({
                        phone: cleanPhone,
                        sender: 'agent',
                        text: textRepresentation,
                        status: 'sent',
                        whatsappId: whatsappId,
                        timestamp: new Date().toISOString(),
                        mediaType: headerImageUrl ? 'image' : null,
                        mediaUrl: headerImageUrl || null
                    });

                    // 3. Update last message inside conversation
                    await conversationService.updateLastMessage(cleanPhone, textRepresentation, true);

                    // 4. Emit to frontend
                    emitToConversation(cleanPhone, 'new-message', {
                        id: savedMsg.id,
                        phone: cleanPhone,
                        contact_name: contactName,
                        message: textRepresentation,
                        whatsapp_id: whatsappId,
                        sender_type: 'agent',
                        sender_name: 'Sistema',
                        unread: 0,
                        timestamp: new Date().toISOString(),
                        media_type: headerImageUrl ? 'image' : null,
                        media_url: headerImageUrl || null
                    });

                } else {
                    failed++;
                    errors.push({ phone, error: msgData?.error?.message || 'Error desconocido' });
                }
            } catch (err) {
                failed++;
                errors.push({ phone, error: err.message });
            }
        }));

        if (i + BATCH_SIZE < contactList.length) {
            await new Promise(r => setTimeout(r, DELAY_MS));
        }
    }

    console.log(`📊 [WA Bulk Official] Tenant: ${tenantSlug} | Template: ${templateName} | Sent: ${sent} | Failed: ${failed}`);

    // Log stats to DB + Create campaign for tracking
    const ctx = tenantContext.getStore();
    if (ctx && ctx.db) {
        try {
            await ctx.db.query(
                'INSERT INTO official_template_stats (template_name, sent_count, failed_count) VALUES ($1, $2, $3)',
                [templateName, sent, failed]
            );
        } catch (dbErr) {
            console.error('Error logging template stats:', dbErr.message);
        }

        // Create campaign tracking record if requested
        if (createCampaign) {
            try {
                await ctx.db.query(`
                    CREATE TABLE IF NOT EXISTS bulk_campaigns (
                        id SERIAL PRIMARY KEY,
                        template_name VARCHAR(255) NOT NULL,
                        campaign_name VARCHAR(255),
                        template_language VARCHAR(10),
                        sent_count INTEGER DEFAULT 0,
                        failed_count INTEGER DEFAULT 0,
                        sent_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
                        sent_by VARCHAR(100)
                    );
                    ALTER TABLE bulk_campaigns ADD COLUMN IF NOT EXISTS campaign_name VARCHAR(255);
                    ALTER TABLE bulk_campaigns ADD COLUMN IF NOT EXISTS recovery_ai_enabled BOOLEAN DEFAULT false;
                    ALTER TABLE bulk_campaigns ADD COLUMN IF NOT EXISTS highlight_conversations BOOLEAN DEFAULT false;
                    ALTER TABLE bulk_campaigns ADD COLUMN IF NOT EXISTS highlight_color VARCHAR(20);
                    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS highlight_color VARCHAR(20);
                    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS highlight_label VARCHAR(255);
                    CREATE TABLE IF NOT EXISTS bulk_campaign_recipients (
                        id SERIAL PRIMARY KEY,
                        campaign_id INTEGER REFERENCES bulk_campaigns(id) ON DELETE CASCADE,
                        phone VARCHAR(50) NOT NULL,
                        contact_name VARCHAR(255),
                        status VARCHAR(20) DEFAULT 'sent',
                        replied_at TIMESTAMP WITH TIME ZONE,
                        is_scheduled BOOLEAN DEFAULT false,
                        UNIQUE(campaign_id, phone)
                    );
                `);

                const finalCampaignName = campaignName && campaignName.trim() ? campaignName.trim() : templateName;

                const { rows: campRows } = await ctx.db.query(
                    `INSERT INTO bulk_campaigns (
                        template_name, campaign_name, template_language, sent_count, failed_count,
                        recovery_ai_enabled, highlight_conversations, highlight_color
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
                    [
                        templateName,
                        finalCampaignName,
                        templateLanguage,
                        sent,
                        failed,
                        Boolean(shouldSetRecoveryAi && recoveryAiEnabled),
                        shouldHighlight,
                        shouldHighlight ? finalHighlightColor : null
                    ]
                );
                const campaignId = campRows[0].id;

                // Batch insert recipients + apply recovery AI & conversation highlight
                if (successPhones.length > 0) {
                    const values = successPhones.map((_, i) => `($1, $${i*2+2}, $${i*2+3})`).join(', ');
                    const params = [campaignId];
                    successPhones.forEach(r => { params.push(r.phone); params.push(r.name); });
                    await ctx.db.query(
                        `INSERT INTO bulk_campaign_recipients (campaign_id, phone, contact_name) VALUES ${values} ON CONFLICT DO NOTHING`,
                        params
                    );

                    const phoneList = successPhones.map(r => r.phone);
                    const targetAiState = recoveryAiEnabled ? 'ai_active' : 'agent_active';
                    if (shouldSetRecoveryAi && shouldHighlight) {
                        await ctx.db.query(
                            `UPDATE conversations
                             SET ai_enabled = $1,
                                 conversation_state = $2,
                                 agent_id = CASE WHEN $1 = true THEN NULL ELSE agent_id END,
                                 taken_by_agent_at = CASE WHEN $1 = true THEN NULL ELSE taken_by_agent_at END,
                                 highlight_color = $3,
                                 highlight_label = $4,
                                 updated_at = NOW()
                             WHERE phone = ANY($5::text[])`,
                            [recoveryAiEnabled, targetAiState, finalHighlightColor, finalCampaignLabel, phoneList]
                        );
                    } else if (shouldSetRecoveryAi) {
                        await ctx.db.query(
                            `UPDATE conversations
                             SET ai_enabled = $1,
                                 conversation_state = $2,
                                 agent_id = CASE WHEN $1 = true THEN NULL ELSE agent_id END,
                                 taken_by_agent_at = CASE WHEN $1 = true THEN NULL ELSE taken_by_agent_at END,
                                 updated_at = NOW()
                             WHERE phone = ANY($3::text[])`,
                            [recoveryAiEnabled, targetAiState, phoneList]
                        );
                    } else if (shouldHighlight) {
                        await ctx.db.query(
                            `UPDATE conversations
                             SET highlight_color = $1,
                                 highlight_label = $2,
                                 updated_at = NOW()
                             WHERE phone = ANY($3::text[])`,
                            [finalHighlightColor, finalCampaignLabel, phoneList]
                        );
                    }

                    // Notify open sidebars in real time
                    const io = req.app?.get('io');
                    if (io && tenantSlug && (shouldSetRecoveryAi || shouldHighlight)) {
                        successPhones.forEach(r => {
                            io.to(`tenant:${tenantSlug}:conversations:list`).emit('conversation-updated', {
                                phone: r.phone,
                                ...(shouldSetRecoveryAi ? { ai_enabled: recoveryAiEnabled, conversation_state: targetAiState } : {}),
                                ...(shouldHighlight ? { highlight_color: finalHighlightColor, highlight_label: finalCampaignLabel } : {})
                            });
                        });
                    }
                }
                console.log(`📊 Campaign #${campaignId} created (${finalCampaignName}): ${successPhones.length} recipients tracked`);
            } catch (campErr) {
                console.error('Error creating campaign tracking:', campErr.message);
            }
        }
    }

    res.json({
        success: true,
        total: contactList.length,
        sent,
        failed,
        errors: errors.slice(0, 20) // Return first 20 errors max
    });
}));

// ─── GET /api/wa-templates/stats ─────────────────────────────────────────────
// Get template send statistics for the current month
router.get('/stats', asyncHandler(async (req, res) => {
    const ctx = tenantContext.getStore();
    if (!ctx || !ctx.db) throw new AppError('Sin conexión a base de datos del tenant', 500);

    const { rows } = await ctx.db.query(`
        SELECT COALESCE(SUM(sent_count), 0) as total_sent
        FROM official_template_stats
        WHERE DATE_TRUNC('month', sent_at) = DATE_TRUNC('month', CURRENT_DATE)
    `);

    res.json({
        success: true,
        currentMonthSent: parseInt(rows[0]?.total_sent || 0, 10)
    });
}));

// ─── POST /api/wa-templates/create ────────────────────────────────────────────
// Create a new template in Meta WABA
router.post('/create', upload.single('header_image'), restoreTenantContext, asyncHandler(async (req, res) => {
    const { token, wabaId } = getOfficialConfig(req);
    let { name, category, language = 'es', components } = req.body;

    if (!name || !category || !components) {
        throw new AppError('name, category y components son requeridos', 400);
    }

    if (typeof components === 'string') {
        try {
            components = JSON.parse(components);
        } catch (e) {
            throw new AppError('components debe ser un JSON array válido', 400);
        }
    }

    if (!Array.isArray(components)) {
        throw new AppError('components debe ser un array', 400);
    }

    // Handle uploaded header image
    if (req.file) {
        try {
            // 1. Get App ID from token
            const debugRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/debug_token?input_token=${token}&access_token=${token}`);
            const debugData = await debugRes.json();
            const appId = debugData.data?.app_id;
            
            if (!appId) {
                throw new Error('No se pudo obtener el App ID del token: ' + JSON.stringify(debugData));
            }

            // 2. Create Upload Session
            const sessionRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${appId}/uploads?file_length=${req.file.size}&file_type=${req.file.mimetype}&access_token=${token}`, {
                method: 'POST'
            });
            const sessionData = await sessionRes.json();
            const uploadId = sessionData.id;
            
            if (!uploadId) {
                throw new Error('Fallo al crear sesión de subida: ' + JSON.stringify(sessionData));
            }

            // 3. Upload File Binary
            const fileBuffer = fs.readFileSync(req.file.path);
            const uploadRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${uploadId}`, {
                method: 'POST',
                headers: {
                    'Authorization': `OAuth ${token}`
                },
                body: fileBuffer
            });
            const uploadData = await uploadRes.json();
            const headerHandle = uploadData.h;

            if (!headerHandle) {
                throw new Error('Fallo al subir el archivo: ' + JSON.stringify(uploadData));
            }

            components.unshift({
                type: 'HEADER',
                format: 'IMAGE',
                example: {
                    header_handle: [headerHandle]
                }
            });
        } catch (uploadErr) {
            console.error('[waTemplates] Meta Upload Error:', uploadErr);
            throw new AppError('Error al procesar la imagen en Meta: ' + uploadErr.message, 400);
        }
    }

    if (!wabaId) {
        throw new AppError('No se ha configurado el WhatsApp Business Account ID (WABA ID). Ve a Admin → WhatsApp.', 400);
    }

    // Clean name (lowercase, alphanumeric, underscores only)
    const cleanName = name.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');

    const apiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/message_templates`;

    const body = {
        name: cleanName,
        category: category.toUpperCase(),
        language,
        components
    };

    const response = await fetch(apiUrl, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });

    const data = await response.json();

    if (!response.ok) {
        console.error('[waTemplates] Template creation error:', data);
        throw new AppError(`Error creando plantilla: ${data?.error?.message || 'Error desconocido'}`, 400);
    }

    // If template was created successfully and we uploaded a header image, store it locally
    if (req.file) {
        const ctx = tenantContext.getStore();
        const db = ctx?.db || req.db;
        if (db) {
            try {
                await db.query(`
                    CREATE TABLE IF NOT EXISTS official_templates_media (
                        template_name VARCHAR(255) PRIMARY KEY,
                        media_url TEXT NOT NULL,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                    );
                `);
                
                const fileUrl = getUploadUrlFromFile(req.file) || getUploadUrl(req.file.filename, req);
                
                await db.query(`
                    INSERT INTO official_templates_media (template_name, media_url)
                    VALUES ($1, $2)
                    ON CONFLICT (template_name)
                    DO UPDATE SET media_url = EXCLUDED.media_url
                `, [cleanName, fileUrl]);
                
                console.log(`✅ Stored image mapping for official template "${cleanName}": ${fileUrl}`);
            } catch (dbErr) {
                console.error('Error storing template image mapping in DB:', dbErr.message);
            }
        }
    }

    res.json({
        success: true,
        template: data
    });
}));

// ─── DELETE /api/wa-templates/:name ───────────────────────────────────────────
// Delete a template from Meta WABA
router.delete('/:name', asyncHandler(async (req, res) => {
    const { token, wabaId } = getOfficialConfig(req);
    const { name } = req.params;

    if (!wabaId) {
        throw new AppError('No se ha configurado el WhatsApp Business Account ID (WABA ID). Ve a Admin → WhatsApp.', 400);
    }

    const apiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/message_templates?name=${name}`;

    const response = await fetch(apiUrl, {
        method: 'DELETE',
        headers: {
            'Authorization': `Bearer ${token}`
        }
    });

    const data = await response.json();

    if (!response.ok) {
        console.error('[waTemplates] Template deletion error:', data);
        throw new AppError(`Error eliminando plantilla: ${data?.error?.message || 'Error desconocido'}`, 400);
    }

    // Optional: cleanup local DB mappings
    const ctx = tenantContext.getStore();
    if (ctx && ctx.db) {
        try {
            await ctx.db.query('DELETE FROM official_templates_media WHERE template_name = $1', [name]);
        } catch (e) {
            console.error('Error cleaning template media mapping:', e.message);
        }
    }

    res.json({
        success: true,
        message: 'Plantilla eliminada correctamente'
    });
}));

// ─── GET /api/wa-templates/campaigns ─────────────────────────────────────────
// List all bulk campaigns with reply statistics
router.get('/campaigns', asyncHandler(async (req, res) => {
    const ctx = tenantContext.getStore();
    if (!ctx || !ctx.db) throw new AppError('Sin conexión a DB', 500);

    // Ensure tables exist
    await ctx.db.query(`
        CREATE TABLE IF NOT EXISTS bulk_campaigns (
            id SERIAL PRIMARY KEY,
            template_name VARCHAR(255) NOT NULL,
            campaign_name VARCHAR(255),
            template_language VARCHAR(10),
            sent_count INTEGER DEFAULT 0,
            failed_count INTEGER DEFAULT 0,
            sent_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            sent_by VARCHAR(100)
        );
        ALTER TABLE bulk_campaigns ADD COLUMN IF NOT EXISTS campaign_name VARCHAR(255);
        CREATE TABLE IF NOT EXISTS bulk_campaign_recipients (
            id SERIAL PRIMARY KEY,
            campaign_id INTEGER REFERENCES bulk_campaigns(id) ON DELETE CASCADE,
            phone VARCHAR(50) NOT NULL,
            contact_name VARCHAR(255),
            status VARCHAR(20) DEFAULT 'sent',
            replied_at TIMESTAMP WITH TIME ZONE,
            is_scheduled BOOLEAN DEFAULT false,
            UNIQUE(campaign_id, phone)
        );
    `);

    const { rows } = await ctx.db.query(`
        SELECT 
            bc.id,
            bc.template_name,
            COALESCE(NULLIF(TRIM(bc.campaign_name), ''), bc.template_name) as campaign_name,
            bc.sent_count,
            bc.failed_count,
            bc.sent_at,
            COUNT(bcr.id) as total_recipients,
            COUNT(CASE WHEN bcr.status = 'replied' THEN 1 END) as replied_count,
            COUNT(CASE WHEN bcr.status = 'sent' THEN 1 END) as no_reply_count,
            COUNT(CASE WHEN bcr.is_scheduled THEN 1 END) as scheduled_count
        FROM bulk_campaigns bc
        LEFT JOIN bulk_campaign_recipients bcr ON bcr.campaign_id = bc.id
        GROUP BY bc.id, bc.template_name, bc.campaign_name, bc.sent_count, bc.failed_count, bc.sent_at
        ORDER BY bc.sent_at DESC
        LIMIT 50
    `);

    res.json({ success: true, campaigns: rows });
}));

// ─── GET /api/wa-templates/campaigns/:id ─────────────────────────────────────
// Get campaign detail with recipients grouped by status and follow-up tracking
router.get('/campaigns/:id', asyncHandler(async (req, res) => {
    const ctx = tenantContext.getStore();
    if (!ctx || !ctx.db) throw new AppError('Sin conexión a DB', 500);
    const { id } = req.params;

    // Get campaign info
    const { rows: campRows } = await ctx.db.query('SELECT * FROM bulk_campaigns WHERE id = $1', [id]);
    if (campRows.length === 0) throw new AppError('Campaña no encontrada', 404);
    const campaign = campRows[0];

    // Get recipients with conversation data for follow-up tracking
    const { rows: recipients } = await ctx.db.query(`
        SELECT 
            bcr.phone,
            bcr.contact_name,
            bcr.status,
            bcr.replied_at,
            bcr.is_scheduled,
            c.last_message_text,
            c.last_message_timestamp,
            c.last_message_from_me,
            CASE 
                WHEN bcr.status = 'sent' THEN 'no_reply'
                WHEN bcr.status = 'replied' AND c.last_message_from_me = true THEN 'follow_up'
                WHEN bcr.status = 'replied' THEN 'active'
                ELSE 'no_reply'
            END as tracking_status,
            (SELECT MAX(timestamp) FROM messages m WHERE m.conversation_phone = bcr.phone AND m.sender = 'user') as last_user_msg_time,
            (SELECT MAX(timestamp) FROM messages m WHERE m.conversation_phone = bcr.phone AND m.sender != 'user') as last_agent_msg_time
        FROM bulk_campaign_recipients bcr
        LEFT JOIN conversations c ON c.phone = bcr.phone
        WHERE bcr.campaign_id = $1
        ORDER BY 
            CASE 
                WHEN bcr.status = 'sent' THEN 0
                WHEN bcr.status = 'replied' AND c.last_message_from_me = true THEN 1
                ELSE 2
            END,
            bcr.replied_at DESC NULLS LAST
    `, [id]);

    res.json({ success: true, campaign, recipients });
}));

// ─── DELETE /api/wa-templates/campaigns/:id ──────────────────────────────────
// Delete a bulk campaign and its tracking records
router.delete('/campaigns/:id', asyncHandler(async (req, res) => {
    const ctx = tenantContext.getStore();
    if (!ctx || !ctx.db) throw new AppError('Sin conexión a DB', 500);

    const { id } = req.params;

    const result = await ctx.db.query(`DELETE FROM bulk_campaigns WHERE id = $1 RETURNING id`, [id]);

    if (result.rowCount === 0) {
        throw new AppError('Campaña no encontrada', 404);
    }

    res.json({ success: true, message: 'Campaña eliminada correctamente' });
}));

module.exports = router;
