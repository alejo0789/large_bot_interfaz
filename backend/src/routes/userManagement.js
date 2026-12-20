/**
 * User Management Routes
 * Protected endpoints for admin panel: manage users by sede
 * Roles: SUPER_ADMIN (full access), SEDE_ADMIN (own sede only)
 */
const express = require('express');
const axios = require('axios');
const router = express.Router();
const authService = require('../services/authService');
const { asyncHandler, AppError } = require('../middleware/errorHandler');

const AI_AGENT_SERVICE_URL = (process.env.AI_AGENT_SERVICE_URL || 'http://127.0.0.1:8010').replace(/\/+$/, '');
const AI_AGENT_INTERNAL_KEY = (process.env.AI_AGENT_INTERNAL_KEY || '').trim();

function aiAgentHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (AI_AGENT_INTERNAL_KEY) headers['X-Internal-Key'] = AI_AGENT_INTERNAL_KEY;
    return headers;
}

// ─────────────────────────────────────────────
// MIDDLEWARE: require admin role + extract user
// ─────────────────────────────────────────────
const requireAdmin = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Token no proporcionado' });
    }
    const token = authHeader.substring(7);
    const decoded = authService.verifyToken(token);
    if (!decoded) {
        return res.status(401).json({ error: 'Token inválido o expirado' });
    }
    if (!['SUPER_ADMIN', 'SEDE_ADMIN'].includes(decoded.role)) {
        return res.status(403).json({ error: 'Sin permisos de administrador' });
    }
    req.adminUser = decoded; // { id, username, role, tenants }
    next();
};

// Apply to all routes in this router
router.use(requireAdmin);

// ─────────────────────────────────────────────
// GET /api/admin/users
// List users: if ?sede=slug filter by sede, else all (SUPER_ADMIN only)
// ─────────────────────────────────────────────
router.get('/users', asyncHandler(async (req, res) => {
    const { sede } = req.query;
    const { role, id } = req.adminUser;

    if (sede) {
        // Filter by sede
        const result = await authService.getUsersBySede(sede, role, id);
        if (!result.success) {
            throw new AppError(result.error, result.code || 400);
        }
        return res.json({ success: true, users: result.users, sede: result.sede });
    }

    // No sede filter: only SUPER_ADMIN can see all
    if (role !== 'SUPER_ADMIN') {
        // SEDE_ADMIN without ?sede: return users from their first assigned sede
        const tenants = req.adminUser.tenants || [];
        if (tenants.length === 0) {
            return res.json({ success: true, users: [], sede: null });
        }
        const result = await authService.getUsersBySede(tenants[0], role, id);
        if (!result.success) throw new AppError(result.error, result.code || 400);
        return res.json({ success: true, users: result.users, sede: result.sede });
    }

    const users = await authService.getAllUsersWithSedes();
    res.json({ success: true, users });
}));

// ─────────────────────────────────────────────
// GET /api/admin/tenants
// Get all tenants for dropdowns
// ─────────────────────────────────────────────
router.get('/tenants', asyncHandler(async (req, res) => {
    const tenants = await authService.getAllTenants();
    res.json({ success: true, tenants });
}));

// ─────────────────────────────────────────────
// POST /api/admin/users
// Create a user and assign to sede
// Body: { username, password, name, email?, role, sede }
// ─────────────────────────────────────────────
router.post('/users', asyncHandler(async (req, res) => {
    const { username, password, name, email, role, sede } = req.body;
    const { role: callerRole, id: callerId } = req.adminUser;

    if (!username || !password || !name || !sede) {
        throw new AppError('Faltan campos requeridos: username, password, name, sede', 400);
    }

    const result = await authService.createUserForSede(
        { username, password, name, email, role },
        sede,
        callerRole,
        callerId
    );

    if (!result.success) {
        throw new AppError(result.error, result.code || 400);
    }

    res.status(201).json({ success: true, user: result.user });
}));

// ─────────────────────────────────────────────
// PATCH /api/admin/users/:id/password
// Reset a user's password (SUPER_ADMIN or SEDE_ADMIN)
// Body: { password }
// ─────────────────────────────────────────────
router.patch('/users/:id/password', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { password } = req.body;
    const { role: callerRole, id: callerId } = req.adminUser;

    if (!password) {
        throw new AppError('La nueva contraseña es requerida', 400);
    }

    const result = await authService.resetUserPassword(userId, password, callerRole, callerId);
    if (!result.success) {
        throw new AppError(result.error, result.code || 400);
    }

    res.json({ success: true, message: 'Contraseña actualizada correctamente' });
}));

// ─────────────────────────────────────────────
// PATCH /api/admin/users/:id/status
// Toggle active/inactive
// Body: { isActive: true|false }
// ─────────────────────────────────────────────
router.patch('/users/:id/status', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { isActive } = req.body;
    const { role: callerRole, id: callerId } = req.adminUser;

    if (typeof isActive !== 'boolean') {
        throw new AppError('El campo isActive debe ser true o false', 400);
    }

    const result = await authService.updateUserStatus(userId, isActive, callerRole, callerId);
    if (!result.success) {
        throw new AppError(result.error, result.code || 400);
    }

    res.json({ success: true, message: isActive ? 'Usuario activado' : 'Usuario desactivado' });
}));

// ─────────────────────────────────────────────
// DELETE /api/admin/users/:id
// Hard delete a user
// ─────────────────────────────────────────────
router.delete('/users/:id', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { role: callerRole, id: callerId } = req.adminUser;

    const result = await authService.deleteUser(userId, callerRole, callerId);
    if (!result.success) {
        throw new AppError(result.error, result.code || 400);
    }

    res.json({ success: true, message: 'Usuario eliminado' });
}));

// ─────────────────────────────────────────────
// PUT /api/admin/users/:id/permissions
// Update module permissions for a user
// ─────────────────────────────────────────────
router.put('/users/:id/permissions', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { role: callerRole, id: callerId } = req.adminUser;
    const permissions = req.body?.permissions;

    if (!permissions || typeof permissions !== 'object') {
        throw new AppError('Se requiere el objeto permissions', 400);
    }

    const result = await authService.updateUserPermissions(userId, permissions, callerRole, callerId);
    if (!result.success) {
        throw new AppError(result.error, result.code || 400);
    }

    res.json({ success: true, user: result.user });
}));

// ─────────────────────────────────────────────
// POST /api/admin/tenants/test-connection
// Test a DB URL before creating the sede (SUPER_ADMIN only)
// Body: { dbUrl }
// ─────────────────────────────────────────────
router.post('/tenants/test-connection', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede gestionar sedes', 403);
    }
    const { dbUrl } = req.body;
    if (!dbUrl) throw new AppError('Se requiere la URL de la base de datos', 400);

    const { Pool } = require('pg');
    const testPool = new Pool({
        connectionString: dbUrl,
        ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1')
            ? false
            : { rejectUnauthorized: false },
        connectionTimeoutMillis: 5000,
        max: 1
    });

    try {
        const client = await testPool.connect();
        await client.query('SELECT 1');
        client.release();
        await testPool.end();
        res.json({ success: true, message: 'Conexión exitosa' });
    } catch (err) {
        await testPool.end().catch(() => { });
        res.status(400).json({ success: false, error: `No se pudo conectar: ${err.message}` });
    }
}));

// ─────────────────────────────────────────────
// POST /api/admin/tenants/evolution/create
// Create a new instance in Evolution API (SUPER_ADMIN only)
// Body: { instanceName }
// ─────────────────────────────────────────────
router.post('/tenants/evolution/create', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede realizar esta acción', 403);
    }
    const { instanceName } = req.body;
    if (!instanceName) throw new AppError('Se requiere el nombre de la instancia', 400);

    const evolutionService = require('../services/evolutionService');
    const result = await evolutionService.createInstance(instanceName);

    if (!result.success) {
        throw new AppError(result.error, 400);
    }

    res.json({ success: true, instance: result.instance });
}));

// ─────────────────────────────────────────────
// GET /api/admin/tenants/evolution/qr/:instanceName
// Get QR code for an instance (SUPER_ADMIN only)
// ─────────────────────────────────────────────
router.get('/tenants/evolution/qr/:instanceName', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede realizar esta acción', 403);
    }
    const { instanceName } = req.params;

    const evolutionService = require('../services/evolutionService');
    const result = await evolutionService.getQR(instanceName);

    if (!result.success) {
        throw new AppError(result.error, 400);
    }

    res.json(result);
}));

// ─────────────────────────────────────────────
// GET /api/admin/tenants/evolution/status/:instanceName
// Check if an Evolution instance is connected (SUPER_ADMIN only)
// Returns: { connected: boolean, state: string }
// ─────────────────────────────────────────────
router.get('/tenants/evolution/status/:instanceName', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede realizar esta acción', 403);
    }
    const { instanceName } = req.params;
    const evolutionService = require('../services/evolutionService');

    try {
        const url = `${evolutionService.baseUrl}/instance/connectionState/${instanceName}`;
        const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
        const response = await fetch(url, {
            headers: { 'apikey': evolutionService.globalApiKey }
        });
        const data = await response.json();

        // Evolution v2 returns: { instance: { state: "open" | "connecting" | "close" } }
        const state = data?.instance?.state || data?.state || data?.status || '';
        const connected = state === 'open' || state === 'CONNECTED' || state === 'connected';

        res.json({ success: true, connected, state });
    } catch (err) {
        res.json({ success: false, connected: false, state: 'unknown', error: err.message });
    }
}));

// ─────────────────────────────────────────────
// POST /api/admin/tenants
// Create a new sede/tenant (SUPER_ADMIN only)
// Body: { name, slug, dbUrl, evolutionInstance?, evolutionApiKey?, n8nWebhookUrl? }
// ─────────────────────────────────────────────
router.post('/tenants', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede crear sedes', 403);
    }

    const { name, slug, dbUrl, whatsappProvider, waPhoneNumberId, waAccessToken, waVerifyToken, evolutionInstance, evolutionApiKey, n8nWebhookUrl } = req.body;
    if (!name || !slug || !dbUrl) {
        throw new AppError('Faltan campos requeridos: name, slug, dbUrl', 400);
    }

    // Validate slug format
    if (!/^[a-z0-9-]+$/.test(slug)) {
        throw new AppError('El slug solo puede contener letras minúsculas, números y guiones', 400);
    }

    const masterPool = require('../config/database').dbManager.masterPool;

    // Check slug uniqueness
    const { rows: existing } = await masterPool.query(
        'SELECT id FROM tenants WHERE slug = $1', [slug]
    );
    if (existing.length > 0) {
        throw new AppError(`Ya existe una sede con el slug "${slug}"`, 409);
    }

    // --- 1. PROVISIONING TENANT DATABASE ---
    const fs = require('fs');
    const path = require('path');
    const { Pool } = require('pg');

    try {
        const schemaPath = path.join(__dirname, '../../schema.sql');
        const schemaSql = fs.readFileSync(schemaPath, 'utf8');

        const tempPool = new Pool({
            connectionString: dbUrl,
            ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false }
        });

        console.log(`📡 Initializing schema for new tenant at: ${dbUrl}`);
        await tempPool.query(schemaSql);
        console.log(`✅ Base schema applied for ${slug}`);

        // --- SAFETY NET: Ensure ALL columns exist (handles partial/old schemas) ---
        const alignmentSql = `
            -- conversations: ensure all columns
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_message_from_me BOOLEAN DEFAULT FALSE;
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS lead_intent VARCHAR(255);
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS lead_time VARCHAR(255);
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS metadata JSONB;
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT FALSE;
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS unread_count INTEGER DEFAULT 0;
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS conversation_state VARCHAR(50) DEFAULT 'ai_active';
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS taken_by_agent_at TIMESTAMP WITH TIME ZONE;
            ALTER TABLE conversations ADD COLUMN IF NOT EXISTS channel VARCHAR(50) DEFAULT 'whatsapp_evolution';

            -- messages: ensure all columns
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS agent_id VARCHAR(50);
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS agent_name VARCHAR(100);
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_name VARCHAR(255);
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS reactions JSONB DEFAULT '[]';
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(255);
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_text TEXT;
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_sender VARCHAR(255);
            ALTER TABLE messages ADD COLUMN IF NOT EXISTS temp_id VARCHAR(255);

            -- conversation_tags: ensure all columns
            ALTER TABLE conversation_tags ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
            ALTER TABLE conversation_tags ADD COLUMN IF NOT EXISTS assigned_by VARCHAR(255);

            -- official template stats
            CREATE TABLE IF NOT EXISTS official_template_stats (
                id SERIAL PRIMARY KEY,
                template_name VARCHAR(255),
                sent_count INT DEFAULT 0,
                failed_count INT DEFAULT 0,
                sent_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );

            -- indexes
            CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_phone);
            CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp);
            CREATE INDEX IF NOT EXISTS idx_conversations_last_msg ON conversations(last_message_timestamp);
        `;
        await tempPool.query(alignmentSql);
        console.log(`✅ Column alignment verified for ${slug}`);

        await tempPool.end();
        console.log(`✅ Schema initialized successfully for ${slug}`);
    } catch (err) {
        console.error('❌ Tenant Database Provisioning Failed:', err);
        throw new AppError(`No se pudo inicializar la base de datos de la sede: ${err.message}`, 500);
    }

    // --- 2. RECORD IN MASTER DB ---
    const { rows } = await masterPool.query(
        `INSERT INTO tenants (name, slug, db_url, whatsapp_provider, wa_phone_number_id, wa_access_token, wa_verify_token, wa_business_account_id, evolution_instance, evolution_api_key, n8n_webhook_url, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true)
         RETURNING id, name, slug, whatsapp_provider, evolution_instance, is_active, created_at`,
        [name, slug, dbUrl, whatsappProvider || 'evolution', waPhoneNumberId || null, waAccessToken || null, waVerifyToken || null, null, evolutionInstance || null, evolutionApiKey || null, n8nWebhookUrl || null]
    );

    res.status(201).json({ success: true, tenant: rows[0] });
}));

// ─────────────────────────────────────────────
// POST /api/admin/tenants/evolution/setup
// Create instance + configure webhook in ONE step (SUPER_ADMIN only)
// Body: { instanceName, webhookBaseUrl }
// ─────────────────────────────────────────────
router.post('/tenants/evolution/setup', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede realizar esta acción', 403);
    }
    const { instanceName, webhookBaseUrl } = req.body;
    if (!instanceName) throw new AppError('Se requiere instanceName', 400);

    const evolutionService = require('../services/evolutionService');

    // Step 1: Create instance (ignore "already exists" errors)
    const createResult = await evolutionService.createInstance(instanceName);
    if (!createResult.success) {
        const errStr = (createResult.error || '').toLowerCase();
        if (!errStr.includes('already exists') && !errStr.includes('ya existe') && !errStr.includes('conflict')) {
            throw new AppError(`Error al crear instancia: ${createResult.error}`, 400);
        }
        console.log(`ℹ️ Instance ${instanceName} already exists, continuing with webhook setup...`);
    }

    // Step 2: Configure webhook
    const webhookUrl = `${webhookBaseUrl}/evolution`;
    const whResult = await evolutionService.setWebhook(instanceName, webhookUrl);

    // Step 3: Get QR
    const qrResult = await evolutionService.getQR(instanceName);

    res.json({
        success: true,
        instanceCreated: createResult.success,
        webhookConfigured: whResult.success,
        webhookUrl,
        qr: qrResult.qr || null,
        warnings: [
            !whResult.success ? `Webhook no pudo configurarse: ${whResult.error}` : null
        ].filter(Boolean)
    });
}));

// ─────────────────────────────────────────────
// POST /api/admin/tenants/evolution/set-webhook
// Configure webhook for an existing instance
// Body: { instanceName, webhookBaseUrl }
// ─────────────────────────────────────────────
router.post('/tenants/evolution/set-webhook', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede realizar esta acción', 403);
    }
    const { instanceName, webhookBaseUrl } = req.body;
    if (!instanceName || !webhookBaseUrl) throw new AppError('Se requiere instanceName y webhookBaseUrl', 400);

    const evolutionService = require('../services/evolutionService');
    const webhookUrl = `${webhookBaseUrl}/evolution`;
    const result = await evolutionService.setWebhook(instanceName, webhookUrl);

    if (!result.success) throw new AppError(`Error configurando webhook: ${result.error}`, 400);
    res.json({ success: true, webhookUrl });
}));

// ─────────────────────────────────────────────
// POST /api/admin/tenants/:slug/sync-conversations
// Import historical conversations from Evolution into tenant DB
// Body: none required (uses tenant slug → instance from master DB)
// ─────────────────────────────────────────────
router.post('/tenants/:slug/sync-conversations', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede sincronizar sedes', 403);
    }

    const { slug } = req.params;
    const masterPool = require('../config/database').dbManager.masterPool;

    // Get tenant from master DB
    const { rows: tenantRows } = await masterPool.query(
        'SELECT * FROM tenants WHERE slug = $1 AND is_active = true', [slug]
    );
    if (tenantRows.length === 0) throw new AppError('Sede no encontrada o inactiva', 404);
    const tenant = tenantRows[0];

    if (!tenant.evolution_instance) {
        throw new AppError('La sede no tiene una instancia de Evolution configurada', 400);
    }

    // Get tenant's DB pool
    const { Pool } = require('pg');
    const { normalizePhone } = require('../utils/phoneUtils');
    const evolutionService = require('../services/evolutionService');
    const { tenantContext } = require('../utils/tenantContext');

    const tenantPool = new Pool({
        connectionString: tenant.db_url,
        ssl: tenant.db_url.includes('localhost') || tenant.db_url.includes('127.0.0.1')
            ? false : { rejectUnauthorized: false },
        max: 5
    });

    try {
        // 1. Fetch chats from Evolution
        const { success, chats, error } = await evolutionService.fetchChats(tenant.evolution_instance);

        if (!success) {
            throw new AppError(`No se pudieron obtener chats de Evolution: ${error}`, 500);
        }

        let imported = 0;
        let skipped = 0;
        let errors = 0;

        // 2. Import each chat into tenant DB (only individual chats, not groups in a first pass)
        await tenantContext.run({ tenant, db: tenantPool }, async () => {
            for (const chat of chats) {
                try {
                    // Extract phone from JID (e.g. "573152345678@s.whatsapp.net")
                    const jid = chat.id || chat.remoteJid || '';
                    if (!jid || jid.includes('@g.us') || jid.includes('@broadcast')) {
                        skipped++;
                        continue; // Skip groups and broadcast lists for now
                    }

                    let resolvedJid = jid;
                    const isLid = jid.includes('@lid') || (jid.split('@')[0].length > 13 && !jid.includes('@g.us') && !jid.includes('-'));
                    if (isLid) {
                        try {
                            const resolved = await evolutionService.checkNumber(jid);
                            if (resolved && resolved.exists && resolved.jid) {
                                resolvedJid = resolved.jid;
                            }
                        } catch (resolveErr) {
                            console.error('❌ Error resolving LID during sync:', resolveErr.message);
                        }
                    }

                    const phone = normalizePhone(resolvedJid);
                    if (!phone || phone.length < 7) { skipped++; continue; }

                    const contactName = chat.name || chat.pushName || `Usuario ${phone.slice(-4)}`;
                    const lastMsg = chat.lastMessage?.message?.conversation ||
                        chat.lastMessage?.message?.extendedTextMessage?.text ||
                        (chat.lastMessage?.message?.imageMessage ? '📷 Imagen' : null) ||
                        (chat.lastMessage?.message?.audioMessage ? '🎤 Audio' : null) ||
                        (chat.lastMessage?.message?.videoMessage ? '🎥 Video' : null) ||
                        null;

                    const lastMsgTs = chat.lastMessage?.messageTimestamp
                        ? new Date(chat.lastMessage.messageTimestamp * 1000).toISOString()
                        : null;

                    const unread = typeof chat.unreadCount === 'number' ? Math.max(0, chat.unreadCount) : 0;

                    // Upsert conversation in tenant DB (don't overwrite existing ai_enabled setting)
                    await tenantPool.query(`
                        INSERT INTO conversations 
                            (phone, contact_name, last_message_text, last_message_timestamp, unread_count, ai_enabled, conversation_state, status, created_at, updated_at)
                        VALUES 
                            ($1, $2, $3, $4, $5, false, 'agent_active', 'active', NOW(), NOW())
                        ON CONFLICT (phone) DO UPDATE SET
                            contact_name = CASE 
                                WHEN conversations.contact_name IS NULL OR conversations.contact_name = '' 
                                     OR conversations.contact_name LIKE 'Usuario %'
                                THEN EXCLUDED.contact_name
                                ELSE conversations.contact_name
                            END,
                            last_message_text = COALESCE(EXCLUDED.last_message_text, conversations.last_message_text),
                            last_message_timestamp = COALESCE(EXCLUDED.last_message_timestamp, conversations.last_message_timestamp),
                            updated_at = NOW()
                    `, [phone, contactName, lastMsg, lastMsgTs, unread]);

                    imported++;
                } catch (chatErr) {
                    console.error(`❌ Error importing chat ${chat.id}:`, chatErr.message);
                    errors++;
                }
            }
        });

        await tenantPool.end();

        console.log(`✅ Sync complete for [${slug}]: ${imported} imported, ${skipped} skipped, ${errors} errors`);

        res.json({
            success: true,
            total: chats.length,
            imported,
            skipped,
            errors
        });
    } catch (err) {
        await tenantPool.end().catch(() => { });
        throw err;
    }
}));

// ─────────────────────────────────────────────
// PATCH /api/admin/tenants/:id/status
// Activate / deactivate a sede (SUPER_ADMIN only)
// ─────────────────────────────────────────────
router.patch('/tenants/:id/status', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede modificar sedes', 403);
    }
    const { isActive } = req.body;
    if (typeof isActive !== 'boolean') throw new AppError('isActive debe ser true o false', 400);

    const masterPool = require('../config/database').dbManager.masterPool;
    const { rows } = await masterPool.query(
        'UPDATE tenants SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id, name, is_active',
        [isActive, req.params.id]
    );
    if (rows.length === 0) throw new AppError('Sede no encontrada', 404);
    res.json({ success: true, tenant: rows[0] });
}));

// ─────────────────────────────────────────────
// GET /api/admin/tenants/:slug
// Get full config for a single tenant (SUPER_ADMIN only)
// ─────────────────────────────────────────────
router.get('/tenants/:slug', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede ver configuración de sedes', 403);
    }
    const masterPool = require('../config/database').dbManager.masterPool;
    const { rows } = await masterPool.query(
        `SELECT id, name, slug, is_active, whatsapp_provider,
                wa_phone_number_id, wa_verify_token, wa_business_account_id,
                evolution_instance, evolution_api_key, n8n_webhook_url, payment_verify_webhook,
                -- NOTE: access token is sensitive — return masked version only
                CASE WHEN wa_access_token IS NOT NULL THEN '••••••••' ELSE NULL END AS wa_access_token_masked,
                (wa_access_token IS NOT NULL) AS has_access_token,
                created_at, updated_at
         FROM tenants WHERE slug = $1`,
        [req.params.slug]
    );
    if (rows.length === 0) throw new AppError('Sede no encontrada', 404);
    res.json({ success: true, tenant: rows[0] });
}));

// ─────────────────────────────────────────────
// PATCH /api/admin/tenants/:slug/whatsapp
// Update WhatsApp provider config for a tenant (SUPER_ADMIN only)
// Body: { whatsapp_provider, wa_phone_number_id?, wa_access_token?, wa_verify_token?,
//         wa_business_account_id?, evolution_instance?, evolution_api_key?, n8n_webhook_url? }
// ─────────────────────────────────────────────
router.patch('/tenants/:slug/whatsapp', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede modificar la configuración de WhatsApp', 403);
    }

    const { slug } = req.params;
    const {
        whatsapp_provider,
        wa_phone_number_id,
        wa_access_token,      // If sent as '••••••••' (masked placeholder), skip update
        wa_verify_token,
        wa_business_account_id,
        evolution_instance,
        evolution_api_key,
        n8n_webhook_url,
        payment_verify_webhook
    } = req.body;

    if (!whatsapp_provider || !['evolution', 'official'].includes(whatsapp_provider)) {
        throw new AppError('whatsapp_provider debe ser "evolution" o "official"', 400);
    }

    if (whatsapp_provider === 'official') {
        if (!wa_phone_number_id) {
            throw new AppError('wa_phone_number_id es requerido para la API Oficial', 400);
        }
        if (!wa_verify_token) {
            throw new AppError('wa_verify_token es requerido para la API Oficial', 400);
        }
    }

    const masterPool = require('../config/database').dbManager.masterPool;

    // Check tenant exists
    const { rows: existing } = await masterPool.query(
        'SELECT id FROM tenants WHERE slug = $1', [slug]
    );
    if (existing.length === 0) throw new AppError('Sede no encontrada', 404);

    // Build dynamic SET clause — skip access_token if it is the masked placeholder
    const isMaskedToken = wa_access_token === '••••••••' || wa_access_token === '•'.repeat(8);
    
    let query, params;

    if (isMaskedToken || wa_access_token === undefined || wa_access_token === null || wa_access_token === '') {
        // Don't update the token (keep existing)
        query = `
            UPDATE tenants SET
                whatsapp_provider  = $1,
                wa_phone_number_id = $2,
                wa_verify_token    = $3,
                wa_business_account_id = $4,
                evolution_instance = $5,
                evolution_api_key  = $6,
                n8n_webhook_url    = $7,
                payment_verify_webhook = $8,
                updated_at         = NOW()
            WHERE slug = $9
            RETURNING id, name, slug, whatsapp_provider, wa_phone_number_id,
                      wa_verify_token, wa_business_account_id, evolution_instance, is_active,
                      (wa_access_token IS NOT NULL) as has_access_token
        `;
        params = [
            whatsapp_provider,
            wa_phone_number_id || null,
            wa_verify_token || null,
            wa_business_account_id || null,
            evolution_instance || null,
            evolution_api_key || null,
            n8n_webhook_url || null,
            payment_verify_webhook || null,
            slug
        ];
    } else {
        // Update including the new access token
        query = `
            UPDATE tenants SET
                whatsapp_provider  = $1,
                wa_phone_number_id = $2,
                wa_access_token    = $3,
                wa_verify_token    = $4,
                wa_business_account_id = $5,
                evolution_instance = $6,
                evolution_api_key  = $7,
                n8n_webhook_url    = $8,
                payment_verify_webhook = $9,
                updated_at         = NOW()
            WHERE slug = $10
            RETURNING id, name, slug, whatsapp_provider, wa_phone_number_id,
                      wa_verify_token, wa_business_account_id, evolution_instance, is_active,
                      (wa_access_token IS NOT NULL) as has_access_token
        `;
        params = [
            whatsapp_provider,
            wa_phone_number_id || null,
            wa_access_token,
            wa_verify_token || null,
            wa_business_account_id || null,
            evolution_instance || null,
            evolution_api_key || null,
            n8n_webhook_url || null,
            payment_verify_webhook || null,
            slug
        ];
    }

    const { rows } = await masterPool.query(query, params);
    if (rows.length === 0) throw new AppError('Sede no encontrada', 404);

    console.log(`✅ WhatsApp config updated for tenant [${slug}]: provider=${whatsapp_provider}`);
    res.json({
        success: true,
        message: `Proveedor de WhatsApp actualizado a "${whatsapp_provider}" para ${slug}`,
        tenant: rows[0]
    });
}));


// ─────────────────────────────────────────────
// POST /api/admin/cleanup-media
// Trigger cleanup of files older than 30 days (SUPER_ADMIN only)
// ─────────────────────────────────────────────
router.post('/cleanup-media', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede ejecutar la limpieza de volumen', 403);
    }

    const fs = require('fs');
    const path = require('path');
    const { config } = require('../config/app');
    const { dbManager } = require('../config/database');

    // Extract options from body or use defaults
    const { daysToKeep = 30, types = ['image', 'audio', 'video', 'document'] } = req.body;
    
    if (isNaN(daysToKeep) || daysToKeep < 0) {
        throw new AppError('Días debe ser un número válido', 400);
    }

    const THRESHOLD_MS = parseInt(daysToKeep) * 24 * 60 * 60 * 1000;
    const NOW = Date.now();
    const TARGET_DIR = config.uploadDir;
    if (!fs.existsSync(TARGET_DIR)) {
        return res.status(404).json({ success: false, error: 'Directorio de uploads no encontrado' });
    }

    // Preserve local uploads referenced by Meta template headers. These files
    // are stored in tenant folders and tracked in each tenant database.
    const protectedTemplateFiles = new Set();
    const { rows: tenants } = await dbManager.masterPool.query(
        "SELECT id, db_url FROM tenants WHERE db_url IS NOT NULL AND btrim(db_url) <> ''"
    );
    for (const tenant of tenants) {
        const tenantDb = await dbManager.getPool(String(tenant.id), tenant.db_url);
        let mediaRows;
        try {
            const result = await tenantDb.query('SELECT media_url FROM official_templates_media WHERE media_url IS NOT NULL');
            mediaRows = result.rows;
        } catch (error) {
            // The table is created on demand; its absence means no local
            // template media is registered. Other DB errors stop cleanup.
            if (error.code === '42P01') continue;
            throw new AppError('No se pudieron verificar las imágenes de plantillas de una sede; se canceló la limpieza por seguridad.', 503);
        }

        for (const row of mediaRows) {
            if (typeof row.media_url !== 'string') continue;
            let pathname;
            try {
                pathname = new URL(row.media_url, 'https://local.invalid').pathname;
            } catch (_) {
                continue;
            }
            const uploadsMarker = '/uploads/';
            const markerIndex = pathname.indexOf(uploadsMarker);
            if (markerIndex < 0) continue;
            let relativePath;
            try {
                relativePath = decodeURIComponent(pathname.slice(markerIndex + uploadsMarker.length));
            } catch (_) {
                continue;
            }
            const filePath = path.resolve(TARGET_DIR, relativePath);
            const relativeToRoot = path.relative(TARGET_DIR, filePath);
            if (!relativeToRoot || relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) continue;
            protectedTemplateFiles.add(filePath);
        }
    }

    // Helper to map type to extensions
    const extMapping = {
        'image': ['.jpg', '.jpeg', '.png', '.gif', '.webp'],
        'audio': ['.mp3', '.ogg', '.wav', '.opus', '.m4a'],
        'video': ['.mp4', '.avi', '.mov', '.webm'],
        'document': ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.txt', '.csv']
    };

    // Build list of allowed extensions to delete based on selected types
    let allowedExts = [];
    types.forEach(t => {
        if (extMapping[t]) {
            allowedExts = allowedExts.concat(extMapping[t]);
        }
    });

    let deletedFilesCount = 0;
    let deletedBytesCount = 0;
    let scannedFilesCount = 0;
    let protectedTemplateFilesCount = 0;

    function cleanupDir(dirPath) {
        const items = fs.readdirSync(dirPath);

        // Directorios protegidos que no deben ser eliminados por la limpieza (plantillas, IA, etc)
        const protectedDirs = ['bulk', 'ai_knowledge', 'templates'];

        items.forEach(item => {
            const fullPath = path.join(dirPath, item);
            const stats = fs.statSync(fullPath);

            if (stats.isDirectory()) {
                if (protectedDirs.includes(item.toLowerCase())) {
                    return; // Skip protected directories completely
                }

                cleanupDir(fullPath);
                try {
                    if (fs.readdirSync(fullPath).length === 0) {
                        fs.rmdirSync(fullPath);
                    }
                } catch (err) { }
            } else {
                scannedFilesCount++;
                const ageMs = NOW - stats.mtimeMs;
                
                if (ageMs > THRESHOLD_MS) {
                    if (protectedTemplateFiles.has(path.resolve(fullPath))) {
                        protectedTemplateFilesCount++;
                        return;
                    }
                    const ext = path.extname(item).toLowerCase();
                    // Si seleccionaron tipos y la extensión no coincide con los elegidos, la omitimos
                    // Si allowedExts está vacío (no pasaron nada o pasaron un tipo raro), borramos todo (legacy fallback)
                    const shouldDelete = allowedExts.length === 0 || allowedExts.includes(ext);

                    if (shouldDelete) {
                        try {
                            const fileSize = stats.size;
                            fs.unlinkSync(fullPath);
                            deletedFilesCount++;
                            deletedBytesCount += fileSize;
                        } catch (err) {
                            console.error(`❌ Failed to delete ${fullPath}:`, err.message);
                        }
                    }
                }
            }
        });
    }

    try {
        cleanupDir(TARGET_DIR);
        const totalMB = (deletedBytesCount / (1024 * 1024)).toFixed(2);
        
        res.json({
            success: true,
            message: 'Limpieza completada exitosamente',
            stats: {
                scannedFiles: scannedFilesCount,
                deletedFiles: deletedFilesCount,
                recoveredMB: totalMB,
                protectedTemplateFiles: protectedTemplateFilesCount
            }
        });
    } catch (err) {
        throw new AppError(`Error durante la limpieza: ${err.message}`, 500);
    }
}));

// ─────────────────────────────────────────────
// AI AGENT CONFIG & METRICS (SUPER_ADMIN only)
// ─────────────────────────────────────────────
router.get('/tenants/:slug/ai-config', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede consultar la configuración de IA', 403);
    }
    const { slug } = req.params;
    const { dbManager } = require('../config/database');
    const { rows: tRows } = await dbManager.masterPool.query(
        'SELECT slug, name, n8n_webhook_url FROM tenants WHERE slug = $1 LIMIT 1',
        [slug]
    );
    if (tRows.length === 0) throw new AppError('Sede no encontrada', 404);

    let configData = null;
    let statsData = null;
    let serviceOnline = true;
    let serviceError = null;

    try {
        const [cfgRes, statsRes] = await Promise.allSettled([
            axios.get(`${AI_AGENT_SERVICE_URL}/api/configs/${encodeURIComponent(slug)}`, {
                headers: aiAgentHeaders(),
                timeout: 10000
            }),
            axios.get(`${AI_AGENT_SERVICE_URL}/api/stats/${encodeURIComponent(slug)}`, {
                headers: aiAgentHeaders(),
                timeout: 10000
            })
        ]);

        if (cfgRes.status === 'fulfilled') {
            configData = cfgRes.value.data?.config || null;
        } else if (cfgRes.reason?.response?.status !== 404) {
            serviceOnline = false;
            serviceError = cfgRes.reason?.message || 'Error conectando con AI Agent Service';
        }

        if (statsRes.status === 'fulfilled') {
            statsData = statsRes.value.data?.stats || null;
        }
    } catch (err) {
        serviceOnline = false;
        serviceError = err.message;
    }

    res.json({
        success: true,
        service_online: serviceOnline,
        service_error: serviceError,
        suggested_webhook_url: `${AI_AGENT_SERVICE_URL}/webhook/${slug}`,
        current_webhook_url: tRows[0].n8n_webhook_url || '',
        config: configData || {
            tenant_slug: slug,
            enabled: true,
            provider: 'openai',
            chat_model: 'gpt-4.1',
            fallback_model: 'gemini-2.5-flash',
            vision_model: 'gpt-4.1-mini',
            audio_model: 'gemini-2.5-flash',
            temperature: 0.35,
            max_output_tokens: 500,
            system_prompt: '',
            recovery_mode: false,
            recovery_prompt: '',
            monthly_budget_usd: null,
            tools_enabled: {
                promotions: true,
                services: true,
                sede_info: true,
                lizto_availability: false,
                lizto_booking: false
            },
            followup_enabled: false,
            max_followups: 2,
            followup_rules: {}
        },
        stats: statsData || {
            tenant_slug: slug,
            messages_today: 0,
            messages_month: 0,
            tokens_in_month: 0,
            tokens_out_month: 0,
            total_tokens_month: 0,
            spent_month_usd: 0,
            monthly_budget_usd: null,
            budget_used_pct: null,
            avg_latency_ms: 0,
            errors_month: 0
        }
    });
}));

router.put('/tenants/:slug/ai-config', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede editar la configuración de IA', 403);
    }
    const { slug } = req.params;
    try {
        const resp = await axios.put(
            `${AI_AGENT_SERVICE_URL}/api/configs/${encodeURIComponent(slug)}`,
            req.body || {},
            { headers: aiAgentHeaders(), timeout: 15000 }
        );
        res.json({ success: true, config: resp.data?.config });
    } catch (err) {
        const detail = err.response?.data?.detail || err.message;
        throw new AppError(`No se pudo guardar en AI Agent Service: ${detail}`, 502);
    }
}));

router.post('/tenants/:slug/ai-webhook', asyncHandler(async (req, res) => {
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        throw new AppError('Solo SUPER_ADMIN puede conectar el webhook de IA', 403);
    }
    const { slug } = req.params;
    const { dbManager } = require('../config/database');
    const webhookUrl = `${AI_AGENT_SERVICE_URL}/webhook/${slug}`;
    const { rows } = await dbManager.masterPool.query(
        'UPDATE tenants SET n8n_webhook_url = $1, updated_at = NOW() WHERE slug = $2 RETURNING slug, n8n_webhook_url',
        [webhookUrl, slug]
    );
    if (rows.length === 0) throw new AppError('Sede no encontrada', 404);
    res.json({ success: true, webhook_url: rows[0].n8n_webhook_url });
}));

module.exports = router;


