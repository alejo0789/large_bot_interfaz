/**
 * Inventory Routes (Bodega vs Vitrina + Relevo de Turno)
 * Syncs total stock from Lizto API and tracks Bodega & Shift Handover counts per tenant.
 */
const express = require('express');
const { pool } = require('../config/database');
const { tenantContext } = require('../utils/tenantContext');
const authService = require('../services/authService');
const { hasPermission } = require('../config/permissions');
const { ensureWhatsappAuthTable } = require('../services/inventoryWhatsappService');
const liztoRouter = require('./lizto');

const router = express.Router();

const initializedTenants = new Set();

async function checkUserPermission(req, permKey) {
    if (req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'SEDE_ADMIN') return true;
    const userId = req.user?.id;
    if (!userId) return false;
    const freshUser = await authService.getAgentById(userId);
    return hasPermission(freshUser || req.user, permKey);
}

function getUserInfo(req) {
    const userId = req.user?.id !== undefined && req.user?.id !== null
        ? String(req.user.id)
        : (req.user?.username || 'system');
    const userName = req.user?.name || req.user?.full_name || req.user?.username || 'Usuario CRM';
    return { userId, userName };
}

async function ensureInventoryTables() {
    const ctx = tenantContext.getStore();
    const tenantSlug = ctx?.tenant?.slug || 'default';
    if (initializedTenants.has(tenantSlug)) return;

    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_bodega (
            product_id INTEGER PRIMARY KEY,
            product_name VARCHAR(255) NOT NULL,
            sku VARCHAR(120) DEFAULT '',
            bodega_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
            initialized BOOLEAN NOT NULL DEFAULT FALSE,
            updated_by_id VARCHAR(120),
            updated_by_name VARCHAR(255),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_movements (
            id SERIAL PRIMARY KEY,
            product_id INTEGER NOT NULL,
            product_name VARCHAR(255) NOT NULL,
            sku VARCHAR(120) DEFAULT '',
            movement_type VARCHAR(50) NOT NULL,
            quantity NUMERIC(12,2) NOT NULL,
            bodega_before NUMERIC(12,2) NOT NULL DEFAULT 0,
            bodega_after NUMERIC(12,2) NOT NULL DEFAULT 0,
            vitrina_after NUMERIC(12,2),
            lizto_total_at_time NUMERIC(12,2),
            note TEXT,
            user_id VARCHAR(120),
            user_name VARCHAR(255),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_shifts (
            id SERIAL PRIMARY KEY,
            lizto_location_id INTEGER,
            lizto_location_name VARCHAR(255),
            user_id VARCHAR(120) NOT NULL,
            user_name VARCHAR(255) NOT NULL,
            outgoing_user_name VARCHAR(255),
            incoming_user_id VARCHAR(120),
            incoming_user_name VARCHAR(255),
            acceptance_status VARCHAR(30) NOT NULL DEFAULT 'sin_asignar',
            accepted_by_id VARCHAR(120),
            accepted_by_name VARCHAR(255),
            accepted_at TIMESTAMPTZ,
            acceptance_note TEXT,
            total_products INTEGER NOT NULL DEFAULT 0,
            mismatched_products INTEGER NOT NULL DEFAULT 0,
            total_diff_units NUMERIC(12,2) NOT NULL DEFAULT 0,
            status VARCHAR(30) NOT NULL DEFAULT 'cuadrado',
            notes TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS incoming_user_id VARCHAR(120)`);
    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS incoming_user_name VARCHAR(255)`);
    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS acceptance_status VARCHAR(30) NOT NULL DEFAULT 'sin_asignar'`);
    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS accepted_by_id VARCHAR(120)`);
    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS accepted_by_name VARCHAR(255)`);
    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE inventory_shifts ADD COLUMN IF NOT EXISTS acceptance_note TEXT`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_shift_items (
            id SERIAL PRIMARY KEY,
            shift_id INTEGER NOT NULL REFERENCES inventory_shifts(id) ON DELETE CASCADE,
            product_id INTEGER NOT NULL,
            product_name VARCHAR(255) NOT NULL,
            sku VARCHAR(120) DEFAULT '',
            lizto_total NUMERIC(12,2) NOT NULL DEFAULT 0,
            bodega_crm NUMERIC(12,2) NOT NULL DEFAULT 0,
            vitrina_esperada NUMERIC(12,2) NOT NULL DEFAULT 0,
            vitrina_contada NUMERIC(12,2) NOT NULL DEFAULT 0,
            diferencia NUMERIC(12,2) NOT NULL DEFAULT 0,
            note TEXT
        )
    `);

    await pool.query(`ALTER TABLE inventory_shift_items ADD COLUMN IF NOT EXISTS note TEXT`);
    await pool.query(`ALTER TABLE inventory_shift_items ADD COLUMN IF NOT EXISTS incoming_note TEXT`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_consumptions (
            id SERIAL PRIMARY KEY,
            product_id INTEGER NOT NULL,
            product_name VARCHAR(255) NOT NULL,
            sku VARCHAR(120) DEFAULT '',
            quantity NUMERIC(12,2) NOT NULL,
            note TEXT,
            status VARCHAR(30) NOT NULL DEFAULT 'pendiente',
            user_id VARCHAR(120) NOT NULL,
            user_name VARCHAR(255) NOT NULL,
            approved_by_id VARCHAR(120),
            approved_by_name VARCHAR(255),
            approved_at TIMESTAMPTZ,
            approval_note TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await ensureWhatsappAuthTable();

    initializedTenants.add(tenantSlug);
}

function roundQty(val) {
    const n = Number(val || 0);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
}

// GET /api/inventory/users — List active users of the current sede for shift handover selector
router.get('/users', async (req, res) => {
    try {
        const ctx = tenantContext.getStore();
        const tenantSlug = ctx?.tenant?.slug || req.headers['x-sede-slug'];
        if (!tenantSlug) return res.json({ users: [] });

        const result = await authService.getUsersBySede(tenantSlug, 'SUPER_ADMIN', req.user?.id || null);
        const users = (result.users || [])
            .filter((u) => u.is_active !== false)
            .map((u) => ({
                id: u.id,
                username: u.username,
                name: u.name || u.username,
                role: u.role
            }));

        return res.json({ users });
    } catch (err) {
        console.error('❌ [Inventory] Error fetching sede users:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/inventory — Live Lizto stock merged with CRM Bodega
router.get('/', async (req, res) => {
    try {
        const canView = (await checkUserPermission(req, 'inventory_relevo')) || (await checkUserPermission(req, 'inventory_bodega'));
        if (!canView) {
            return res.status(403).json({ error: 'No tienes permiso para acceder al módulo de Inventario.' });
        }
        await ensureInventoryTables();

        const locationId = req.query.location_id ? Number(req.query.location_id) : null;
        const includeInactive = req.query.include_inactive === 'true';

        const liztoResult = await liztoRouter.fetchLiztoInventoryProducts(req, locationId, includeInactive);
        if (liztoResult.missingCredentials) {
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto en Reportes Lizto para sincronizar el inventario.',
                needs_credentials: true
            });
        }

        const liztoData = liztoResult.resp.data || {};
        const liztoItems = Array.isArray(liztoData.items) ? liztoData.items : [];

        const { rows: bodegaRows } = await pool.query(`
            SELECT product_id, product_name, sku, bodega_qty, initialized, updated_by_name, updated_at
            FROM inventory_bodega
        `);
        const bodegaMap = new Map(bodegaRows.map((r) => [Number(r.product_id), r]));

        const { rows: consRows } = await pool.query(`
            SELECT product_id, COALESCE(SUM(quantity), 0) AS pending_qty
            FROM inventory_consumptions
            WHERE status = 'pendiente'
            GROUP BY product_id
        `);
        const pendingConsMap = new Map(consRows.map((r) => [Number(r.product_id), roundQty(r.pending_qty)]));

        let initializedCount = 0;
        let totalLiztoUnits = 0;
        let totalBodegaUnits = 0;
        let totalVitrinaUnits = 0;
        let totalConsumoPendiente = 0;
        let negativeVitrinaCount = 0;

        const items = liztoItems.map((p) => {
            const pid = Number(p.product_id);
            const bRow = bodegaMap.get(pid);
            const totalLizto = roundQty(p.quantity);
            const bodegaQty = roundQty(bRow?.bodega_qty ?? 0);
            const consumoPendiente = roundQty(pendingConsMap.get(pid) ?? 0);
            const vitrinaEsperada = roundQty(totalLizto - bodegaQty - consumoPendiente);
            const isInitialized = Boolean(bRow?.initialized);

            if (isInitialized) initializedCount += 1;
            totalLiztoUnits = roundQty(totalLiztoUnits + totalLizto);
            totalBodegaUnits = roundQty(totalBodegaUnits + bodegaQty);
            totalVitrinaUnits = roundQty(totalVitrinaUnits + vitrinaEsperada);
            totalConsumoPendiente = roundQty(totalConsumoPendiente + consumoPendiente);
            if (vitrinaEsperada < 0) negativeVitrinaCount += 1;

            return {
                product_id: pid,
                name: p.name,
                sku: p.sku || '',
                bar_code: p.bar_code || '',
                stock_control: Boolean(p.stock_control),
                sale_price: Number(p.sale_price || 0),
                avg_unit_cost: Number(p.avg_unit_cost || 0),
                total_lizto: totalLizto,
                quantity_blocked: roundQty(p.quantity_blocked),
                quantity_available: roundQty(p.quantity_available),
                minimum_amount: roundQty(p.minimum_amount),
                bodega_qty: bodegaQty,
                consumo_pendiente: consumoPendiente,
                vitrina_esperada: vitrinaEsperada,
                initialized: isInitialized,
                updated_by_name: bRow?.updated_by_name || null,
                updated_at: bRow?.updated_at || null
            };
        });

        return res.json({
            location_id: liztoData.location_id || locationId,
            location_name: liztoData.location_name || '',
            summary: {
                total_products: items.length,
                initialized_products: initializedCount,
                total_lizto_units: totalLiztoUnits,
                total_bodega_units: totalBodegaUnits,
                total_vitrina_units: totalVitrinaUnits,
                total_consumo_pendiente: totalConsumoPendiente,
                negative_vitrina_count: negativeVitrinaCount
            },
            items
        });
    } catch (err) {
        if (err.response?.status === 401) {
            return res.status(422).json({
                error: 'La sesión de Lizto expiró o las credenciales son inválidas. Reconecta en Reportes Lizto.',
                needs_credentials: true
            });
        }
        console.error('❌ [Inventory] Error fetching inventory:', err.message);
        return res.status(502).json({ error: err.response?.data?.detail || err.message || 'Error consultando inventario' });
    }
});

// POST /api/inventory/initialize — Initial setup of Bodega + Vitrina validating against Lizto total
router.post('/initialize', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores o usuarios con permiso de Bodega pueden inicializar el inventario.' });
        }
        await ensureInventoryTables();
        const { userId, userName } = getUserInfo(req);
        const items = Array.isArray(req.body?.items) ? req.body.items : [];
        const allowMismatch = Boolean(req.body?.allow_mismatch);

        if (items.length === 0) {
            return res.status(400).json({ error: 'Debes enviar al menos un producto para inicializar.' });
        }

        const mismatches = [];
        for (const it of items) {
            const bodega = roundQty(it.bodega_qty);
            const vitrina = roundQty(it.vitrina_qty);
            const totalLizto = roundQty(it.total_lizto);
            if (bodega < 0 || vitrina < 0) {
                return res.status(400).json({
                    error: `Las cantidades de Bodega y Vitrina deben ser >= 0 (${it.product_name || it.product_id}).`
                });
            }
            const sum = roundQty(bodega + vitrina);
            if (Math.abs(sum - totalLizto) >= 0.01) {
                mismatches.push({
                    product_id: it.product_id,
                    product_name: it.product_name,
                    bodega_qty: bodega,
                    vitrina_qty: vitrina,
                    sum,
                    total_lizto: totalLizto,
                    diff: roundQty(sum - totalLizto)
                });
            }
        }

        if (mismatches.length > 0 && !allowMismatch) {
            return res.status(400).json({
                error: `Hay ${mismatches.length} producto(s) donde Bodega + Vitrina no coincide con el Total de Lizto.`,
                mismatches
            });
        }

        await pool.query('BEGIN');
        try {
            for (const it of items) {
                const pid = Number(it.product_id);
                const name = String(it.product_name || `Producto ${pid}`).slice(0, 255);
                const sku = String(it.sku || '').slice(0, 120);
                const bodega = roundQty(it.bodega_qty);
                const vitrina = roundQty(it.vitrina_qty);
                const totalLizto = roundQty(it.total_lizto);

                const prevRes = await pool.query(
                    'SELECT bodega_qty FROM inventory_bodega WHERE product_id = $1',
                    [pid]
                );
                const bodegaBefore = roundQty(prevRes.rows[0]?.bodega_qty ?? 0);

                await pool.query(`
                    INSERT INTO inventory_bodega (product_id, product_name, sku, bodega_qty, initialized, updated_by_id, updated_by_name, updated_at)
                    VALUES ($1, $2, $3, $4, TRUE, $5, $6, NOW())
                    ON CONFLICT (product_id) DO UPDATE SET
                        product_name = EXCLUDED.product_name,
                        sku = EXCLUDED.sku,
                        bodega_qty = EXCLUDED.bodega_qty,
                        initialized = TRUE,
                        updated_by_id = EXCLUDED.updated_by_id,
                        updated_by_name = EXCLUDED.updated_by_name,
                        updated_at = NOW()
                `, [pid, name, sku, bodega, userId, userName]);

                await pool.query(`
                    INSERT INTO inventory_movements
                    (product_id, product_name, sku, movement_type, quantity, bodega_before, bodega_after, vitrina_after, lizto_total_at_time, note, user_id, user_name)
                    VALUES ($1, $2, $3, 'inicializacion', $4, $5, $6, $7, $8, $9, $10, $11)
                `, [
                    pid,
                    name,
                    sku,
                    bodega,
                    bodegaBefore,
                    bodega,
                    vitrina,
                    totalLizto,
                    `Inicialización (Bodega: ${bodega}, Vitrina: ${vitrina}, Lizto: ${totalLizto})`,
                    userId,
                    userName
                ]);
            }
            await pool.query('COMMIT');
        } catch (txErr) {
            await pool.query('ROLLBACK');
            throw txErr;
        }

        return res.json({ ok: true, count: items.length });
    } catch (err) {
        console.error('❌ [Inventory] Error initializing:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/inventory/move — Register movement (Bodega -> Vitrina, Entrada a Bodega, Devolucion a Bodega, Ajuste)
router.post('/move', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores o usuarios con permiso de Bodega pueden mover o ajustar stock.' });
        }
        await ensureInventoryTables();
        const { userId, userName } = getUserInfo(req);

        const productId = Number(req.body?.product_id);
        const productName = String(req.body?.product_name || `Producto ${productId}`).slice(0, 255);
        const sku = String(req.body?.sku || '').slice(0, 120);
        const movementType = String(req.body?.movement_type || '').trim();
        const quantity = roundQty(req.body?.quantity);
        const totalLizto = req.body?.total_lizto !== undefined ? roundQty(req.body.total_lizto) : null;
        const note = String(req.body?.note || '').trim();

        const allowedTypes = new Set(['traspaso_vitrina', 'entrada_bodega', 'devolucion_bodega', 'ajuste_bodega']);
        if (!productId || !allowedTypes.has(movementType)) {
            return res.status(400).json({ error: 'Producto o tipo de movimiento inválido.' });
        }

        if (movementType !== 'ajuste_bodega' && quantity <= 0) {
            return res.status(400).json({ error: 'La cantidad debe ser mayor a 0.' });
        }
        if (movementType === 'ajuste_bodega' && quantity < 0) {
            return res.status(400).json({ error: 'El nuevo stock de bodega no puede ser negativo.' });
        }

        await pool.query('BEGIN');
        let bodegaBefore = 0;
        let bodegaAfter = 0;
        let vitrinaAfter = null;

        try {
            const { rows } = await pool.query(
                'SELECT bodega_qty FROM inventory_bodega WHERE product_id = $1 FOR UPDATE',
                [productId]
            );
            bodegaBefore = roundQty(rows[0]?.bodega_qty ?? 0);

            if (movementType === 'traspaso_vitrina') {
                if (quantity > bodegaBefore) {
                    await pool.query('ROLLBACK');
                    return res.status(400).json({
                        error: `No puedes pasar ${quantity} a vitrina porque solo hay ${bodegaBefore} en bodega.`
                    });
                }
                bodegaAfter = roundQty(bodegaBefore - quantity);
            } else if (movementType === 'entrada_bodega' || movementType === 'devolucion_bodega') {
                bodegaAfter = roundQty(bodegaBefore + quantity);
            } else if (movementType === 'ajuste_bodega') {
                bodegaAfter = quantity;
            }

            if (totalLizto !== null) {
                vitrinaAfter = roundQty(totalLizto - bodegaAfter);
            }

            await pool.query(`
                INSERT INTO inventory_bodega (product_id, product_name, sku, bodega_qty, initialized, updated_by_id, updated_by_name, updated_at)
                VALUES ($1, $2, $3, $4, TRUE, $5, $6, NOW())
                ON CONFLICT (product_id) DO UPDATE SET
                    product_name = EXCLUDED.product_name,
                    sku = EXCLUDED.sku,
                    bodega_qty = EXCLUDED.bodega_qty,
                    initialized = TRUE,
                    updated_by_id = EXCLUDED.updated_by_id,
                    updated_by_name = EXCLUDED.updated_by_name,
                    updated_at = NOW()
            `, [productId, productName, sku, bodegaAfter, userId, userName]);

            const { rows: movRows } = await pool.query(`
                INSERT INTO inventory_movements
                (product_id, product_name, sku, movement_type, quantity, bodega_before, bodega_after, vitrina_after, lizto_total_at_time, note, user_id, user_name)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                RETURNING *
            `, [productId, productName, sku, movementType, quantity, bodegaBefore, bodegaAfter, vitrinaAfter, totalLizto, note || null, userId, userName]);

            await pool.query('COMMIT');

            return res.json({
                ok: true,
                bodega_before: bodegaBefore,
                bodega_after: bodegaAfter,
                vitrina_after: vitrinaAfter,
                movement: movRows[0]
            });
        } catch (txErr) {
            await pool.query('ROLLBACK');
            throw txErr;
        }
    } catch (err) {
        console.error('❌ [Inventory] Error moving inventory:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/inventory/movements — Recent audit log
router.get('/movements', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores o usuarios con permiso de Bodega pueden ver movimientos de bodega.' });
        }
        await ensureInventoryTables();
        const limit = Math.min(Number(req.query.limit || 100), 500);
        const productId = req.query.product_id ? Number(req.query.product_id) : null;

        const { rows } = productId
            ? await pool.query(
                `SELECT * FROM inventory_movements WHERE product_id = $1 ORDER BY created_at DESC LIMIT $2`,
                [productId, limit]
            )
            : await pool.query(
                `SELECT * FROM inventory_movements ORDER BY created_at DESC LIMIT $1`,
                [limit]
            );

        return res.json({ items: rows });
    } catch (err) {
        console.error('❌ [Inventory] Error fetching movements:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/inventory/shifts — Submit a Vitrina shift handover count (Relevo de Turno)
router.post('/shifts', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_relevo'))) {
            return res.status(403).json({ error: 'No tienes permiso para registrar relevos de inventario.' });
        }
        await ensureInventoryTables();
        const { userId, userName } = getUserInfo(req);

        const locationId = req.body?.location_id ? Number(req.body.location_id) : null;
        const locationName = String(req.body?.location_name || '').slice(0, 255);
        const incomingUserId = req.body?.incoming_user_id ? String(req.body.incoming_user_id).trim().slice(0, 120) : null;
        const incomingUserName = String(req.body?.incoming_user_name || req.body?.outgoing_user_name || '').trim().slice(0, 255) || null;
        if (!incomingUserId && !incomingUserName) {
            return res.status(400).json({ error: 'Debes seleccionar la administradora siguiente (quien recibe el turno).' });
        }
        const acceptanceStatus = 'pendiente';
        const notes = String(req.body?.notes || '').trim() || null;
        const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];

        if (rawItems.length === 0) {
            return res.status(400).json({ error: 'Debes contar al menos un producto para registrar el relevo.' });
        }

        const { rows: consRows } = await pool.query(`
            SELECT product_id, COALESCE(SUM(quantity), 0) AS pending_qty
            FROM inventory_consumptions
            WHERE status = 'pendiente'
            GROUP BY product_id
        `);
        const pendingConsMap = new Map(consRows.map((r) => [Number(r.product_id), roundQty(r.pending_qty)]));

        let mismatchedCount = 0;
        let totalDiffUnits = 0;
        let hasPendingConsumption = false;
        const missingNoteProducts = [];

        const normalizedItems = rawItems.map((it) => {
            const pid = Number(it.product_id);
            const liztoTotal = roundQty(it.lizto_total);
            const bodegaCrm = roundQty(it.bodega_crm);
            const pendingCons = roundQty(pendingConsMap.get(pid) ?? 0);
            const vitrinaEsperada = roundQty(liztoTotal - bodegaCrm - pendingCons);
            const vitrinaContada = roundQty(it.vitrina_contada);
            const diferencia = roundQty(vitrinaContada - vitrinaEsperada);
            let itemNote = String(it.note || '').trim() || null;

            if (pendingCons > 0) {
                hasPendingConsumption = true;
                if (!itemNote) {
                    itemNote = `Pendiente autorización de consumo interno (-${pendingCons})`;
                }
            }

            if (Math.abs(diferencia) >= 0.01) {
                mismatchedCount += 1;
                totalDiffUnits = roundQty(totalDiffUnits + diferencia);
                if (!itemNote) {
                    missingNoteProducts.push(String(it.product_name || `ID ${it.product_id}`));
                }
            }

            return {
                product_id: Number(it.product_id),
                product_name: String(it.product_name || `Producto ${it.product_id}`).slice(0, 255),
                sku: String(it.sku || '').slice(0, 120),
                lizto_total: liztoTotal,
                bodega_crm: bodegaCrm,
                vitrina_esperada: vitrinaEsperada,
                vitrina_contada: vitrinaContada,
                diferencia,
                note: itemNote
            };
        });

        if (missingNoteProducts.length > 0) {
            return res.status(400).json({
                error: `La nota es obligatoria en los productos con descuadre: ${missingNoteProducts.slice(0, 5).join(', ')}${missingNoteProducts.length > 5 ? ` (+${missingNoteProducts.length - 5} más)` : ''}.`
            });
        }

        const status = mismatchedCount > 0 ? 'con_descuadre' : 'cuadrado';
        const finalShiftNotes = hasPendingConsumption
            ? [notes, 'Pendiente autorización de consumo interno'].filter(Boolean).join(' · ')
            : notes;

        await pool.query('BEGIN');
        try {
            const { rows: shiftRows } = await pool.query(`
                INSERT INTO inventory_shifts
                (lizto_location_id, lizto_location_name, user_id, user_name, outgoing_user_name, incoming_user_id, incoming_user_name, acceptance_status, total_products, mismatched_products, total_diff_units, status, notes)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                RETURNING *
            `, [
                locationId,
                locationName || null,
                userId,
                userName,
                incomingUserName,
                incomingUserId,
                incomingUserName,
                acceptanceStatus,
                normalizedItems.length,
                mismatchedCount,
                totalDiffUnits,
                status,
                finalShiftNotes
            ]);

            const shift = shiftRows[0];

            for (const item of normalizedItems) {
                await pool.query(`
                    INSERT INTO inventory_shift_items
                    (shift_id, product_id, product_name, sku, lizto_total, bodega_crm, vitrina_esperada, vitrina_contada, diferencia, note)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                `, [
                    shift.id,
                    item.product_id,
                    item.product_name,
                    item.sku,
                    item.lizto_total,
                    item.bodega_crm,
                    item.vitrina_esperada,
                    item.vitrina_contada,
                    item.diferencia,
                    item.note
                ]);
            }

            await pool.query('COMMIT');
            return res.json({ ok: true, shift, items: normalizedItems });
        } catch (txErr) {
            await pool.query('ROLLBACK');
            throw txErr;
        }
    } catch (err) {
        console.error('❌ [Inventory] Error saving shift count:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/inventory/shifts/pending-for-me — Shifts waiting for the logged-in user to confirm receipt
router.get('/shifts/pending-for-me', async (req, res) => {
    try {
        await ensureInventoryTables();
        const { userId, userName } = getUserInfo(req);
        const username = req.user?.username || '';
        const { rows } = await pool.query(`
            SELECT * FROM inventory_shifts
            WHERE acceptance_status = 'pendiente'
              AND (incoming_user_id = $1 OR LOWER(incoming_user_name) = LOWER($2) OR LOWER(incoming_user_name) = LOWER($3))
            ORDER BY created_at DESC
            LIMIT 10
        `, [userId, userName, username]);
        return res.json({ items: rows });
    } catch (err) {
        console.error('❌ [Inventory] Error fetching pending shifts:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/inventory/shifts/:id/accept — Confirm receipt of a shift handover
router.post('/shifts/:id/accept', async (req, res) => {
    try {
        await ensureInventoryTables();
        const shiftId = Number(req.params.id);
        if (!shiftId) return res.status(400).json({ error: 'ID de relevo inválido.' });

        const { userId, userName } = getUserInfo(req);
        const acceptanceNote = String(req.body?.acceptance_note || '').trim() || null;
        const acceptanceStatus = req.body?.with_observations ? 'recibido_con_observacion' : 'recibido';
        const rawItemNotes = req.body?.item_notes;

        const { rows } = await pool.query(`
            UPDATE inventory_shifts
            SET acceptance_status = $1,
                accepted_by_id = $2,
                accepted_by_name = $3,
                accepted_at = NOW(),
                acceptance_note = $4
            WHERE id = $5
            RETURNING *
        `, [acceptanceStatus, userId, userName, acceptanceNote, shiftId]);

        if (!rows[0]) return res.status(404).json({ error: 'Relevo no encontrado.' });

        if (rawItemNotes && typeof rawItemNotes === 'object') {
            const entries = Array.isArray(rawItemNotes)
                ? rawItemNotes.map((it) => [Number(it?.id), String(it?.note || '').trim()])
                : Object.entries(rawItemNotes).map(([k, v]) => [Number(k), String(v || '').trim()]);
            for (const [itemId, noteText] of entries) {
                if (itemId && noteText) {
                    await pool.query(
                        `UPDATE inventory_shift_items SET incoming_note = $1 WHERE id = $2 AND shift_id = $3`,
                        [noteText, itemId, shiftId]
                    );
                }
            }
        }

        const { rows: updatedItems } = await pool.query(
            `SELECT * FROM inventory_shift_items WHERE shift_id = $1 ORDER BY id ASC`,
            [shiftId]
        );
        return res.json({ ok: true, shift: rows[0], items: updatedItems });
    } catch (err) {
        console.error('❌ [Inventory] Error accepting shift:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/inventory/shifts — List shift handover history
router.get('/shifts', async (req, res) => {
    try {
        await ensureInventoryTables();
        const limit = Math.min(Number(req.query.limit || 50), 200);
        const { rows } = await pool.query(`
            SELECT s.*,
                EXISTS (
                    SELECT 1
                    FROM inventory_shift_items si
                    JOIN inventory_consumptions ic
                      ON ic.product_id = si.product_id
                     AND ic.status = 'pendiente'
                     AND ic.created_at <= s.created_at
                    WHERE si.shift_id = s.id
                ) AS pendiente_consumo_interno
            FROM inventory_shifts s
            ORDER BY s.created_at DESC
            LIMIT $1
        `, [limit]);
        return res.json({ items: rows });
    } catch (err) {
        console.error('❌ [Inventory] Error listing shifts:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/inventory/shifts/:id — Get full detail of a shift handover
router.get('/shifts/:id', async (req, res) => {
    try {
        await ensureInventoryTables();
        const shiftId = Number(req.params.id);
        if (!shiftId) return res.status(400).json({ error: 'ID de relevo inválido.' });

        const { rows: shiftRows } = await pool.query('SELECT * FROM inventory_shifts WHERE id = $1', [shiftId]);
        if (!shiftRows[0]) return res.status(404).json({ error: 'Relevo no encontrado.' });

        const { rows: itemRows } = await pool.query(`
            SELECT * FROM inventory_shift_items
            WHERE shift_id = $1
            ORDER BY ABS(diferencia) DESC, product_name ASC
        `, [shiftId]);

        return res.json({ shift: shiftRows[0], items: itemRows });
    } catch (err) {
        console.error('❌ [Inventory] Error fetching shift detail:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// CONSUMO INTERNO (pendiente -> aprobado y descontado en Lizto)
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/inventory/consumptions — List internal consumptions
router.get('/consumptions', async (req, res) => {
    try {
        const canView = (await checkUserPermission(req, 'inventory_relevo')) || (await checkUserPermission(req, 'inventory_bodega'));
        if (!canView) return res.status(403).json({ error: 'Sin permiso para ver consumos internos.' });
        await ensureInventoryTables();

        const { rows } = await pool.query(`
            SELECT * FROM inventory_consumptions
            ORDER BY CASE WHEN status = 'pendiente' THEN 0 ELSE 1 END, created_at DESC
            LIMIT 200
        `);
        return res.json({ items: rows });
    } catch (err) {
        console.error('❌ [Inventory] Error listing consumptions:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/inventory/consumptions — Register internal consumption(s) (does NOT deduct from Lizto yet)
router.post('/consumptions', async (req, res) => {
    try {
        const canRegister = (await checkUserPermission(req, 'inventory_relevo')) || (await checkUserPermission(req, 'inventory_bodega'));
        if (!canRegister) return res.status(403).json({ error: 'Sin permiso para registrar consumo interno.' });
        await ensureInventoryTables();

        const { userId, userName } = getUserInfo(req);
        const rawItems = Array.isArray(req.body?.items)
            ? req.body.items
            : (req.body?.product_id ? [req.body] : []);

        if (rawItems.length === 0) {
            return res.status(400).json({ error: 'Debes seleccionar al menos un producto.' });
        }

        const inserted = [];
        await pool.query('BEGIN');
        try {
            for (const it of rawItems) {
                const pid = Number(it.product_id);
                const qty = roundQty(it.quantity);
                const name = String(it.product_name || `Producto ${pid}`).slice(0, 255);
                const sku = String(it.sku || '').slice(0, 120);
                const note = String(it.note || '').trim() || 'Uso interno';

                if (!pid || qty <= 0) {
                    await pool.query('ROLLBACK');
                    return res.status(400).json({ error: `Cantidad inválida para ${name}.` });
                }

                const { rows } = await pool.query(`
                    INSERT INTO inventory_consumptions
                    (product_id, product_name, sku, quantity, note, status, user_id, user_name)
                    VALUES ($1, $2, $3, $4, $5, 'pendiente', $6, $7)
                    RETURNING *
                `, [pid, name, sku, qty, note, userId, userName]);
                inserted.push(rows[0]);
            }
            await pool.query('COMMIT');
        } catch (txErr) {
            await pool.query('ROLLBACK');
            throw txErr;
        }

        return res.json({ ok: true, items: inserted });
    } catch (err) {
        console.error('❌ [Inventory] Error creating consumptions:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/inventory/consumptions/:id/approve — Admin approves & deducts stock in Lizto (Uso Interno, code 201)
router.post('/consumptions/:id/approve', async (req, res) => {
    const id = Number(req.params.id);
    let claimed = false;
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores o usuarios con permiso de Bodega pueden descontar de Lizto.' });
        }
        await ensureInventoryTables();

        if (!id) return res.status(400).json({ error: 'ID inválido.' });

        // Atomic claim: only ONE concurrent request can transition 'pendiente' -> 'procesando'
        const { rows: claimedRows } = await pool.query(
            `UPDATE inventory_consumptions
             SET status = 'procesando'
             WHERE id = $1 AND status = 'pendiente'
             RETURNING *`,
            [id]
        );
        const cons = claimedRows[0];
        if (!cons) {
            const { rows: existingRows } = await pool.query(
                'SELECT status FROM inventory_consumptions WHERE id = $1',
                [id]
            );
            if (!existingRows[0]) {
                return res.status(404).json({ error: 'Consumo interno no encontrado.' });
            }
            return res.status(409).json({
                error: `Este consumo ya está en estado '${existingRows[0].status}'.`
            });
        }
        claimed = true;

        const { userId, userName } = getUserInfo(req);
        const approvalNote = String(req.body?.approval_note || '').trim() || null;
        const annotations = [
            `Uso interno CRM (#${cons.id})`,
            `Solicitó: ${cons.user_name}`,
            cons.note ? `Nota: ${cons.note}` : null,
            approvalNote ? `Aprobó (${userName}): ${approvalNote}` : null
        ].filter(Boolean).join(' | ');

        const liztoResp = await liztoRouter.subtrackLiztoProductStock(req, {
            product_id: Number(cons.product_id),
            quantity: Number(cons.quantity),
            annotations,
            code_movement_type: 201,
            location_id: req.body?.location_id ? Number(req.body.location_id) : null
        });

        if (liztoResp.missingCredentials) {
            await pool.query(
                `UPDATE inventory_consumptions SET status = 'pendiente' WHERE id = $1 AND status = 'procesando'`,
                [id]
            );
            claimed = false;
            return res.status(422).json({
                error: 'Primero conecta tu cuenta de Lizto en Reportes Lizto para descontar stock.',
                needs_credentials: true
            });
        }

        const { rows: updated } = await pool.query(`
            UPDATE inventory_consumptions
            SET status = 'descontado',
                approved_by_id = $1,
                approved_by_name = $2,
                approved_at = NOW(),
                approval_note = $3
            WHERE id = $4 AND status = 'procesando'
            RETURNING *
        `, [userId, userName, approvalNote, id]);

        claimed = false;
        return res.json({ ok: true, item: updated[0], lizto: liztoResp.resp?.data });
    } catch (err) {
        if (claimed && id) {
            await pool.query(
                `UPDATE inventory_consumptions SET status = 'pendiente' WHERE id = $1 AND status = 'procesando'`,
                [id]
            ).catch(() => {});
        }
        if (err.response?.status === 401) {
            return res.status(422).json({ error: 'Sesión de Lizto expirada. Reconecta en Reportes Lizto.', needs_credentials: true });
        }
        console.error('❌ [Inventory] Error approving consumption:', err.response?.data || err.message);
        return res.status(502).json({ error: err.response?.data?.detail || err.message || 'Error descontando en Lizto' });
    }
});

// POST /api/inventory/consumptions/:id/reject — Admin rejects pending consumption
router.post('/consumptions/:id/reject', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores o usuarios con permiso de Bodega pueden rechazar.' });
        }
        await ensureInventoryTables();

        const id = Number(req.params.id);
        if (!id) return res.status(400).json({ error: 'ID inválido.' });

        const { userId, userName } = getUserInfo(req);
        const approvalNote = String(req.body?.approval_note || '').trim() || 'Rechazado';

        const { rows } = await pool.query(`
            UPDATE inventory_consumptions
            SET status = 'rechazado',
                approved_by_id = $1,
                approved_by_name = $2,
                approved_at = NOW(),
                approval_note = $3
            WHERE id = $4 AND status = 'pendiente'
            RETURNING *
        `, [userId, userName, approvalNote, id]);

        if (!rows[0]) return res.status(404).json({ error: 'Consumo pendiente no encontrado.' });
        return res.json({ ok: true, item: rows[0] });
    } catch (err) {
        console.error('❌ [Inventory] Error rejecting consumption:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// WHATSAPP AUTHORIZED PHONES FOR BODEGA -> VITRINA COMMANDS
// ─────────────────────────────────────────────────────────────────────────────

router.get('/whatsapp-auth', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores pueden ver esta configuración.' });
        }
        await ensureInventoryTables();
        const { rows } = await pool.query(`SELECT * FROM inventory_whatsapp_auth ORDER BY created_at DESC`);
        return res.json({ items: rows });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

router.post('/whatsapp-auth', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores pueden modificar esta configuración.' });
        }
        await ensureInventoryTables();
        const rawPhone = String(req.body?.phone || '').replace(/\D/g, '');
        const userId = String(req.body?.user_id || '').trim();
        const userName = String(req.body?.user_name || '').trim();

        if (rawPhone.length < 10 || !userId || !userName) {
            return res.status(400).json({ error: 'Debes seleccionar un usuario e ingresar un teléfono válido (mínimo 10 dígitos).' });
        }

        const normalizedPhone = rawPhone.length === 10 ? `+57${rawPhone}` : `+${rawPhone}`;
        const { rows } = await pool.query(`
            INSERT INTO inventory_whatsapp_auth (phone, user_id, user_name, is_active)
            VALUES ($1, $2, $3, TRUE)
            ON CONFLICT (phone) DO UPDATE SET
                user_id = EXCLUDED.user_id,
                user_name = EXCLUDED.user_name,
                is_active = TRUE
            RETURNING *
        `, [normalizedPhone, userId, userName]);

        return res.json({ ok: true, item: rows[0] });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

router.delete('/whatsapp-auth/:id', async (req, res) => {
    try {
        if (!(await checkUserPermission(req, 'inventory_bodega'))) {
            return res.status(403).json({ error: 'Solo administradores pueden eliminar autorizados.' });
        }
        await ensureInventoryTables();
        const id = Number(req.params.id);
        await pool.query(`DELETE FROM inventory_whatsapp_auth WHERE id = $1`, [id]);
        return res.json({ ok: true });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

module.exports = router;
