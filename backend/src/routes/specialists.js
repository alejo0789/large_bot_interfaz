/**
 * Specialists Routes
 * Manages per-sede specialists directory, Lizto staff sync, required documents,
 * and public token-based mobile upload form.
 */
const express = require('express');
const crypto = require('crypto');
const { pool, dbManager } = require('../config/database');
const { tenantContext } = require('../utils/tenantContext');
const tenantService = require('../services/tenantService');
const authService = require('../services/authService');
const { hasPermission } = require('../config/permissions');
const { upload, getUploadUrlFromFile } = require('../middleware/upload');
const liztoRouter = require('./lizto');

const protectedRouter = express.Router();
const publicRouter = express.Router();

const initializedTenants = new Set();
let masterTokensTableReady = false;

const DOC_FIELDS = [
    { name: 'photo', maxCount: 1 },
    { name: 'cv', maxCount: 1 },
    { name: 'diploma', maxCount: 1 },
    { name: 'id_card', maxCount: 1 }
];

const DOC_TYPE_TO_COLUMN = {
    photo: 'photo_url',
    cv: 'cv_url',
    diploma: 'diploma_url',
    id_card: 'id_card_url'
};

async function checkUserPermission(req, permKey) {
    if (req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'SEDE_ADMIN') return true;
    const userId = req.user?.id;
    if (!userId) return false;
    const freshUser = await authService.getAgentById(userId);
    return hasPermission(freshUser || req.user, permKey);
}

async function ensureMasterTokensTable() {
    if (masterTokensTableReady) return;
    await dbManager.masterPool.query(`
        CREATE TABLE IF NOT EXISTS specialist_upload_tokens (
            token VARCHAR(64) PRIMARY KEY,
            tenant_slug VARCHAR(120) NOT NULL,
            tenant_name VARCHAR(255),
            specialist_id INTEGER NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    masterTokensTableReady = true;
}

async function ensureSpecialistsTable(targetPool = pool, targetSlug = null) {
    const ctx = tenantContext.getStore();
    const tenantSlug = targetSlug || ctx?.tenant?.slug || 'default';
    if (initializedTenants.has(tenantSlug)) return;

    await targetPool.query(`
        CREATE TABLE IF NOT EXISTS specialists (
            id SERIAL PRIMARY KEY,
            lizto_staff_id INTEGER UNIQUE,
            name VARCHAR(255) NOT NULL,
            phone VARCHAR(50),
            email VARCHAR(255),
            document_number VARCHAR(80),
            specialty VARCHAR(255),
            hire_date DATE,
            photo_url TEXT,
            cv_url TEXT,
            diploma_url TEXT,
            id_card_url TEXT,
            notes TEXT,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            upload_token VARCHAR(64) UNIQUE,
            token_active BOOLEAN NOT NULL DEFAULT TRUE,
            last_self_update_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    initializedTenants.add(tenantSlug);
}

function generateUploadToken() {
    return crypto.randomBytes(20).toString('hex');
}

async function registerMasterToken(token, tenantSlug, tenantName, specialistId, isActive = true) {
    await ensureMasterTokensTable();
    await dbManager.masterPool.query(
        `INSERT INTO specialist_upload_tokens (token, tenant_slug, tenant_name, specialist_id, is_active, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (token) DO UPDATE SET
            tenant_slug = EXCLUDED.tenant_slug,
            tenant_name = EXCLUDED.tenant_name,
            specialist_id = EXCLUDED.specialist_id,
            is_active = EXCLUDED.is_active,
            updated_at = NOW()`,
        [token, String(tenantSlug), tenantName ? String(tenantName) : null, Number(specialistId), Boolean(isActive)]
    );
}

async function ensureSpecialistHasToken(row, tenantSlug, tenantName) {
    if (row.upload_token) {
        await registerMasterToken(row.upload_token, tenantSlug, tenantName, row.id, row.token_active !== false);
        return row;
    }
    const token = generateUploadToken();
    const { rows } = await pool.query(
        `UPDATE specialists
         SET upload_token = $1, token_active = TRUE, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [token, row.id]
    );
    const updated = rows[0] || { ...row, upload_token: token, token_active: true };
    await registerMasterToken(token, tenantSlug, tenantName, row.id, true);
    return updated;
}

function handleUploadFields(req, res, next) {
    upload.fields(DOC_FIELDS)(req, res, (err) => {
        if (err) {
            return res.status(400).json({ error: err.message || 'Error al subir archivo(s)' });
        }
        next();
    });
}

function extractUploadedDocUrls(files) {
    const updates = {};
    if (!files || typeof files !== 'object') return updates;
    for (const [field, col] of Object.entries(DOC_TYPE_TO_COLUMN)) {
        const fileArr = files[field];
        if (Array.isArray(fileArr) && fileArr[0]) {
            const url = getUploadUrlFromFile(fileArr[0]);
            if (url) updates[col] = url;
        }
    }
    return updates;
}

// =============================================
// PROTECTED CRM ROUTES (/api/specialists)
// =============================================

protectedRouter.use(async (req, res, next) => {
    try {
        const allowed = await checkUserPermission(req, 'specialists');
        if (!allowed) {
            return res.status(403).json({ error: 'No tienes permiso para acceder al módulo de Especialistas.' });
        }
        next();
    } catch (err) {
        next(err);
    }
});

// GET /api/specialists
protectedRouter.get('/', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        const tenantSlug = req.tenant?.slug || 'default';
        const tenantName = req.tenant?.name || tenantSlug;

        const { rows } = await pool.query(
            `SELECT * FROM specialists ORDER BY is_active DESC, name ASC`
        );

        const enriched = [];
        for (const r of rows) {
            if (!r.upload_token) {
                enriched.push(await ensureSpecialistHasToken(r, tenantSlug, tenantName));
            } else {
                enriched.push(r);
            }
        }

        res.json({ specialists: enriched });
    } catch (err) {
        console.error('Error listing specialists:', err);
        res.status(500).json({ error: 'Error al listar especialistas' });
    }
});

// POST /api/specialists/sync-lizto
protectedRouter.post('/sync-lizto', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        const tenantSlug = req.tenant?.slug || 'default';
        const tenantName = req.tenant?.name || tenantSlug;
        const locationId = req.body?.location_id ? Number(req.body.location_id) : null;

        const result = await liztoRouter.fetchLiztoStaff(req, locationId, true);
        if (result.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto en Reportes Lizto para sincronizar especialistas.',
                needs_credentials: true
            });
        }

        const items = Array.isArray(result.resp?.data?.items)
            ? result.resp.data.items
            : (Array.isArray(result.resp?.data) ? result.resp.data : []);

        let synced = 0;
        for (const item of items) {
            const staffId = Number(item.id);
            if (!staffId) continue;

            const name = String(
                item.full_name ||
                item.name ||
                [item.first_name, item.last_name].filter(Boolean).join(' ') ||
                `Especialista #${staffId}`
            ).trim();
            const phone = item.cellphone || item.phone || item.mobile || null;
            const email = item.email || null;
            const specialty = item.specialty || item.profession || item.role_name || item.title || null;
            const photoUrl = item.avatar || item.photo_url || item.photo || item.image_url || null;
            const token = generateUploadToken();

            const { rows } = await pool.query(
                `INSERT INTO specialists (
                    lizto_staff_id, name, phone, email, specialty, photo_url, upload_token, token_active, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW())
                ON CONFLICT (lizto_staff_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    phone = COALESCE(NULLIF(specialists.phone, ''), EXCLUDED.phone),
                    email = COALESCE(NULLIF(specialists.email, ''), EXCLUDED.email),
                    specialty = COALESCE(NULLIF(specialists.specialty, ''), EXCLUDED.specialty),
                    photo_url = COALESCE(NULLIF(specialists.photo_url, ''), EXCLUDED.photo_url),
                    updated_at = NOW()
                RETURNING *`,
                [staffId, name, phone, email, specialty, photoUrl, token]
            );

            if (rows[0]) {
                await ensureSpecialistHasToken(rows[0], tenantSlug, tenantName);
                synced++;
            }
        }

        const { rows: allRows } = await pool.query(
            `SELECT * FROM specialists ORDER BY is_active DESC, name ASC`
        );

        res.json({
            synced,
            total: items.length,
            specialists: allRows
        });
    } catch (err) {
        console.error('Error syncing Lizto staff:', err);
        const status = err.response?.status || 500;
        const msg = err.response?.data?.detail || err.response?.data?.error || err.message || 'Error sincronizando con Lizto';
        res.status(status >= 400 && status < 600 ? status : 500).json({ error: msg });
    }
});

// POST /api/specialists
protectedRouter.post('/', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        const tenantSlug = req.tenant?.slug || 'default';
        const tenantName = req.tenant?.name || tenantSlug;

        const {
            name,
            phone = null,
            email = null,
            document_number = null,
            specialty = null,
            hire_date = null,
            notes = null,
            is_active = true
        } = req.body || {};

        if (!name || !String(name).trim()) {
            return res.status(400).json({ error: 'El nombre de la especialista es obligatorio.' });
        }

        const token = generateUploadToken();
        const { rows } = await pool.query(
            `INSERT INTO specialists (
                name, phone, email, document_number, specialty, hire_date, notes, is_active, upload_token, token_active
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)
            RETURNING *`,
            [
                String(name).trim(),
                phone ? String(phone).trim() : null,
                email ? String(email).trim() : null,
                document_number ? String(document_number).trim() : null,
                specialty ? String(specialty).trim() : null,
                hire_date || null,
                notes ? String(notes).trim() : null,
                Boolean(is_active),
                token
            ]
        );

        await registerMasterToken(token, tenantSlug, tenantName, rows[0].id, true);
        res.status(201).json({ specialist: rows[0] });
    } catch (err) {
        console.error('Error creating specialist:', err);
        res.status(500).json({ error: 'Error al crear especialista' });
    }
});

// PUT /api/specialists/:id
protectedRouter.put('/:id', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        const id = Number(req.params.id);
        const tenantSlug = req.tenant?.slug || 'default';
        const tenantName = req.tenant?.name || tenantSlug;

        const {
            name,
            phone,
            email,
            document_number,
            specialty,
            hire_date,
            notes,
            is_active,
            token_active
        } = req.body || {};

        if (!name || !String(name).trim()) {
            return res.status(400).json({ error: 'El nombre de la especialista es obligatorio.' });
        }

        const { rows } = await pool.query(
            `UPDATE specialists
             SET name = $1,
                 phone = $2,
                 email = $3,
                 document_number = $4,
                 specialty = $5,
                 hire_date = $6,
                 notes = $7,
                 is_active = COALESCE($8, is_active),
                 token_active = COALESCE($9, token_active),
                 updated_at = NOW()
             WHERE id = $10
             RETURNING *`,
            [
                String(name).trim(),
                phone ? String(phone).trim() : null,
                email ? String(email).trim() : null,
                document_number ? String(document_number).trim() : null,
                specialty ? String(specialty).trim() : null,
                hire_date || null,
                notes ? String(notes).trim() : null,
                typeof is_active === 'boolean' ? is_active : null,
                typeof token_active === 'boolean' ? token_active : null,
                id
            ]
        );

        if (!rows[0]) {
            return res.status(404).json({ error: 'Especialista no encontrada' });
        }

        if (rows[0].upload_token) {
            await registerMasterToken(
                rows[0].upload_token,
                tenantSlug,
                tenantName,
                rows[0].id,
                rows[0].token_active !== false
            );
        }

        res.json({ specialist: rows[0] });
    } catch (err) {
        console.error('Error updating specialist:', err);
        res.status(500).json({ error: 'Error al actualizar especialista' });
    }
});

// POST /api/specialists/:id/documents
protectedRouter.post('/:id/documents', handleUploadFields, async (req, res) => {
    try {
        await ensureSpecialistsTable();
        const id = Number(req.params.id);
        const docUpdates = extractUploadedDocUrls(req.files);

        if (Object.keys(docUpdates).length === 0) {
            return res.status(400).json({ error: 'No se recibió ningún documento para subir.' });
        }

        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [col, url] of Object.entries(docUpdates)) {
            setClauses.push(`${col} = $${idx++}`);
            values.push(url);
        }
        setClauses.push(`updated_at = NOW()`);
        values.push(id);

        const { rows } = await pool.query(
            `UPDATE specialists SET ${setClauses.join(', ')} WHERE id = $${idx} RETURNING *`,
            values
        );

        if (!rows[0]) {
            return res.status(404).json({ error: 'Especialista no encontrada' });
        }

        res.json({ specialist: rows[0] });
    } catch (err) {
        console.error('Error uploading specialist documents:', err);
        res.status(500).json({ error: 'Error al subir documentos' });
    }
});

// DELETE /api/specialists/:id/documents/:docType
protectedRouter.delete('/:id/documents/:docType', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        const id = Number(req.params.id);
        const col = DOC_TYPE_TO_COLUMN[req.params.docType];
        if (!col) {
            return res.status(400).json({ error: 'Tipo de documento inválido.' });
        }

        const { rows } = await pool.query(
            `UPDATE specialists SET ${col} = NULL, updated_at = NOW() WHERE id = $1 RETURNING *`,
            [id]
        );
        if (!rows[0]) {
            return res.status(404).json({ error: 'Especialista no encontrada' });
        }

        res.json({ specialist: rows[0] });
    } catch (err) {
        console.error('Error removing specialist document:', err);
        res.status(500).json({ error: 'Error al eliminar documento' });
    }
});

// POST /api/specialists/:id/regenerate-token
protectedRouter.post('/:id/regenerate-token', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        await ensureMasterTokensTable();
        const id = Number(req.params.id);
        const tenantSlug = req.tenant?.slug || 'default';
        const tenantName = req.tenant?.name || tenantSlug;

        const existing = await pool.query(`SELECT upload_token FROM specialists WHERE id = $1`, [id]);
        if (!existing.rows[0]) {
            return res.status(404).json({ error: 'Especialista no encontrada' });
        }

        const oldToken = existing.rows[0].upload_token;
        const newToken = generateUploadToken();

        const { rows } = await pool.query(
            `UPDATE specialists SET upload_token = $1, token_active = TRUE, updated_at = NOW() WHERE id = $2 RETURNING *`,
            [newToken, id]
        );

        if (oldToken) {
            await dbManager.masterPool.query(`DELETE FROM specialist_upload_tokens WHERE token = $1`, [oldToken]);
        }
        await registerMasterToken(newToken, tenantSlug, tenantName, id, true);

        res.json({ specialist: rows[0] });
    } catch (err) {
        console.error('Error regenerating token:', err);
        res.status(500).json({ error: 'Error al regenerar el enlace' });
    }
});

// DELETE /api/specialists/:id
protectedRouter.delete('/:id', async (req, res) => {
    try {
        await ensureSpecialistsTable();
        await ensureMasterTokensTable();
        const id = Number(req.params.id);

        const { rows } = await pool.query(`DELETE FROM specialists WHERE id = $1 RETURNING upload_token`, [id]);
        if (!rows[0]) {
            return res.status(404).json({ error: 'Especialista no encontrada' });
        }
        if (rows[0].upload_token) {
            await dbManager.masterPool.query(`DELETE FROM specialist_upload_tokens WHERE token = $1`, [rows[0].upload_token]);
        }

        res.json({ deleted: true });
    } catch (err) {
        console.error('Error deleting specialist:', err);
        res.status(500).json({ error: 'Error al eliminar especialista' });
    }
});

// =============================================
// PUBLIC MOBILE FORM ROUTES (/api/public/specialists)
// =============================================

async function resolveTokenContext(req, res, next) {
    try {
        const token = String(req.params.token || '').trim();
        if (!token) {
            return res.status(400).json({ error: 'Token requerido' });
        }

        await ensureMasterTokensTable();
        const { rows } = await dbManager.masterPool.query(
            `SELECT token, tenant_slug, tenant_name, specialist_id, is_active
             FROM specialist_upload_tokens
             WHERE token = $1
             LIMIT 1`,
            [token]
        );

        const entry = rows[0];
        if (!entry || !entry.is_active) {
            return res.status(404).json({
                error: 'Este enlace no es válido o fue desactivado. Pide un nuevo enlace a tu sede.'
            });
        }

        const tenant = await tenantService.getTenantBySlugOrInstance(entry.tenant_slug);
        if (!tenant) {
            return res.status(404).json({ error: 'Sede no encontrada o inactiva.' });
        }

        const tenantPool = await dbManager.getPool(tenant.id, tenant.db_url);
        await ensureSpecialistsTable(tenantPool, tenant.slug);

        req.specialistContext = {
            token,
            tenant,
            tenantPool,
            specialistId: entry.specialist_id
        };

        return tenantContext.run({ tenant, db: tenantPool }, () => next());
    } catch (err) {
        console.error('Error resolving specialist token:', err);
        return res.status(500).json({ error: 'Error interno al validar el enlace.' });
    }
}

function serializePublicSpecialist(row, tenantName) {
    return {
        id: row.id,
        sede_name: tenantName,
        name: row.name,
        phone: row.phone || '',
        email: row.email || '',
        document_number: row.document_number || '',
        specialty: row.specialty || '',
        hire_date: row.hire_date ? String(row.hire_date).slice(0, 10) : '',
        photo_url: row.photo_url || null,
        cv_url: row.cv_url || null,
        diploma_url: row.diploma_url || null,
        id_card_url: row.id_card_url || null,
        last_self_update_at: row.last_self_update_at || null
    };
}

// GET /api/public/specialists/form/:token
publicRouter.get('/form/:token', resolveTokenContext, async (req, res) => {
    try {
        const { tenantPool, specialistId, tenant } = req.specialistContext;
        const { rows } = await tenantPool.query(
            `SELECT * FROM specialists WHERE id = $1 AND token_active = TRUE LIMIT 1`,
            [specialistId]
        );
        if (!rows[0]) {
            return res.status(404).json({ error: 'Este enlace ya no se encuentra activo.' });
        }
        res.json({ specialist: serializePublicSpecialist(rows[0], tenant.name) });
    } catch (err) {
        console.error('Error loading public specialist form:', err);
        res.status(500).json({ error: 'Error cargando tu formulario.' });
    }
});

// POST /api/public/specialists/form/:token
publicRouter.post('/form/:token', resolveTokenContext, handleUploadFields, async (req, res) => {
    try {
        const { tenantPool, specialistId, tenant } = req.specialistContext;
        const docUpdates = extractUploadedDocUrls(req.files);

        const {
            name,
            phone,
            email,
            document_number,
            specialty,
            hire_date
        } = req.body || {};

        const setClauses = ['last_self_update_at = NOW()', 'updated_at = NOW()'];
        const values = [];
        let idx = 1;

        if (name && String(name).trim()) {
            setClauses.push(`name = $${idx++}`);
            values.push(String(name).trim());
        }
        if (phone !== undefined) {
            setClauses.push(`phone = $${idx++}`);
            values.push(phone ? String(phone).trim() : null);
        }
        if (email !== undefined) {
            setClauses.push(`email = $${idx++}`);
            values.push(email ? String(email).trim() : null);
        }
        if (document_number !== undefined) {
            setClauses.push(`document_number = $${idx++}`);
            values.push(document_number ? String(document_number).trim() : null);
        }
        if (specialty !== undefined) {
            setClauses.push(`specialty = $${idx++}`);
            values.push(specialty ? String(specialty).trim() : null);
        }
        if (hire_date !== undefined && hire_date !== '') {
            setClauses.push(`hire_date = $${idx++}`);
            values.push(hire_date);
        }

        for (const [col, url] of Object.entries(docUpdates)) {
            setClauses.push(`${col} = $${idx++}`);
            values.push(url);
        }

        values.push(specialistId);

        const { rows } = await tenantPool.query(
            `UPDATE specialists
             SET ${setClauses.join(', ')}
             WHERE id = $${idx} AND token_active = TRUE
             RETURNING *`,
            values
        );

        if (!rows[0]) {
            return res.status(404).json({ error: 'Especialista no encontrada o enlace desactivado.' });
        }

        res.json({
            message: 'Información y documentos guardados correctamente.',
            specialist: serializePublicSpecialist(rows[0], tenant.name)
        });
    } catch (err) {
        console.error('Error saving public specialist form:', err);
        res.status(500).json({ error: 'Error al guardar tu información.' });
    }
});

module.exports = {
    protectedRouter,
    publicRouter
};
