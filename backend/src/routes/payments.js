/**
 * Payments Module — Backend Routes
 * Base: /api/payments
 *
 * Endpoints:
 *   POST   /register        ← llamado por n8n al recibir email bancario
 *   POST   /verify          ← llamado por n8n después de procesar imagen del comprobante
 *   GET    /                ← lista paginada con filtros (dashboard admin)
 *   GET    /stats           ← KPIs del dashboard
 *   PATCH  /:id/status      ← verificación/rechazo manual por agente
 */
const express = require('express');
const router = express.Router();
const { tenantContext } = require('../utils/tenantContext');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getDb() {
    const ctx = tenantContext.getStore();
    if (!ctx?.db) throw new Error('No tenant DB in context');
    return ctx.db;
}

function normalizePhone(phone) {
    if (!phone) return null;
    const digits = String(phone).replace(/\D/g, '');
    if (!digits) return null;
    // Add Colombia country code if 10-digit local number
    if (digits.length === 10 && digits.startsWith('3')) return '57' + digits;
    return digits;
}

// ─── POST /register ──────────────────────────────────────────────────────────
/**
 * Called by n8n when a bank notification email arrives.
 * Body: { reference, amount, bank, payer_name, payer_account, payment_date, email_subject, raw_email }
 */
router.post('/register', async (req, res) => {
    try {
        const db = getDb();
        const {
            reference,
            amount,
            bank,
            payer_name,
            payer_account,
            payment_date,
            email_subject,
            raw_email,
            direction,
            transaction_type
        } = req.body;

        const normalizedDirection = direction === 'outgoing' || transaction_type === 'expense'
            ? 'outgoing'
            : 'incoming';

        if (!amount && !reference) {
            return res.status(400).json({ error: 'Se requiere al menos amount o reference' });
        }

        // Try to insert; on duplicate (same reference + date) return existing record
        const result = await db.query(
            `INSERT INTO payments
                (reference, amount, bank, payer_name, payer_account, payment_date, email_subject, raw_email, direction, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
             ON CONFLICT (reference, payment_date) WHERE reference IS NOT NULL DO UPDATE
                SET updated_at = NOW(), status = CASE WHEN payments.status = 'pending' THEN 'pending' ELSE payments.status END
             RETURNING *`,
            [reference || null, amount || null, bank || null, payer_name || null,
             payer_account || null, payment_date || null, email_subject || null, raw_email || null,
             normalizedDirection]
        );

        const payment = result.rows[0];
        const isDuplicate = payment.updated_at > payment.created_at;

        console.log(`💰 [Payments] Registered: id=${payment.id} ref=${reference} amount=${amount} bank=${bank} duplicate=${isDuplicate}`);

        res.status(isDuplicate ? 200 : 201).json({
            success: true,
            duplicate: isDuplicate,
            payment
        });

    } catch (error) {
        console.error('❌ [Payments] register error:', error);
        res.status(500).json({ error: error.message });
    }
});

// ─── POST /verify ─────────────────────────────────────────────────────────────
/**
 * Called by n8n after OCR-processing a payment image sent by a client.
 * n8n extracts reference + amount from the image, then calls this endpoint.
 * Body: { reference, amount, conversation_phone }
 */
router.post('/verify', async (req, res) => {
    try {
        const db = getDb();
        const {
            reference,
            amount,
            conversation_phone
        } = req.body;

        if (!amount) {
            return res.status(400).json({ error: 'Se requiere el monto (amount) del comprobante para verificar' });
        }

        const phone = normalizePhone(conversation_phone);
        const amtNum = parseFloat(amount);

        // Match by EXACT amount only (last 24 hours)
        const query = `
            SELECT * FROM payments
            WHERE status IN ('pending', 'verified')
              AND amount = $1
              AND payment_date >= NOW() - INTERVAL '24 hours'
            ORDER BY payment_date DESC
        `;
        const params = [amtNum];

        // NEW: Check if this exact receipt reference has already been verified
        if (reference && String(reference).trim().length >= 4) {
            const cleanRef = String(reference).trim();
            const refQuery = `
                SELECT * FROM payments 
                WHERE status = 'verified' 
                  AND notes ILIKE $1
                ORDER BY verified_at DESC 
                LIMIT 1
            `;
            const refRows = await db.query(refQuery, [`%Ref cliente: ${cleanRef}%`]);
            if (refRows.rows.length > 0) {
                console.log(`🔍 [Payments] Found ALREADY VERIFIED by exact receipt reference: ${cleanRef}`);
                return res.json({
                    matched: true,
                    multipleMatches: false,
                    alreadyVerified: true,
                    usedReference: true,
                    payment: refRows.rows[0]
                });
            }
        }

        const { rows } = await db.query(query, params);

        if (rows.length === 0) {
            console.log(`⚠️ [Payments] No match found by amount=${amount} in last 24 hours`);
            return res.json({ matched: false, message: 'No se encontró una notificación de transferencia bancaria por ese valor en las últimas 24 horas' });
        }

        const pendingRows = rows.filter(r => r.status === 'pending');
        const verifiedRows = rows.filter(r => r.status === 'verified');

        // Case 1: All matching payments are already verified
        if (pendingRows.length === 0 && verifiedRows.length > 0) {
            const payment = verifiedRows[0];
            console.log(`🔍 [Payments] Found match but already verified: id=${payment.id}`);
            return res.json({
                matched: true,
                multipleMatches: false,
                alreadyVerified: true,
                payment
            });
        }

        // Case 2: Exactly ONE pending payment
        if (pendingRows.length === 1) {
            const payment = pendingRows[0];
            console.log(`🔍 [Payments] Found single pending match: id=${payment.id}`);

            // Save receipt reference into notes to block future duplicate attempts
            if (reference && String(reference).trim().length >= 4) {
                const cleanRef = String(reference).trim();
                const refNote = `Ref cliente: ${cleanRef}`;
                const existingNotes = payment.notes || '';
                // Only append if not already stored
                if (!existingNotes.includes(refNote)) {
                    const updatedNotes = existingNotes ? `${existingNotes} | ${refNote}` : refNote;
                    await db.query(
                        `UPDATE payments SET notes = $1, updated_at = NOW() WHERE id = $2`,
                        [updatedNotes, payment.id]
                    );
                    payment.notes = updatedNotes;
                    console.log(`📝 [Payments] Saved receipt reference to payment id=${payment.id}: ${refNote}`);
                }
            }

            return res.json({
                matched: true,
                multipleMatches: false,
                alreadyVerified: false,
                payment
            });
        }

        // Case 3: MULTIPLE pending payments
        console.log(`🔍 [Payments] Found multiple pending matches (${pendingRows.length}) for amount=${amount} in last 24 hours`);
        
        res.json({
            matched: true,
            multipleMatches: true,
            payments: pendingRows, // Only send the pending ones so user can pick
            payment: null, // Force user to select one
            alreadyVerified: false
        });

    } catch (error) {
        console.error('❌ [Payments] verify error:', error);
        res.status(500).json({ error: error.message });
    }
});

// ─── GET / (list with filters) ────────────────────────────────────────────────
/**
 * Query params: status, bank, direction, startDate, endDate, page, limit
 */
router.get('/', async (req, res) => {
    try {
        const db = getDb();
        const {
            status,
            bank,
            direction,
            startDate,
            endDate,
            page = 1,
            limit = 20
        } = req.query;

        const conditions = [];
        const params = [];

        if (status) {
            params.push(status);
            conditions.push(`status = $${params.length}`);
        }
        if (bank) {
            params.push(`%${bank}%`);
            conditions.push(`bank ILIKE $${params.length}`);
        }
        if (direction === 'incoming' || direction === 'outgoing') {
            params.push(direction);
            conditions.push(`COALESCE(direction, 'incoming') = $${params.length}`);
        }
        if (startDate) {
            params.push(startDate);
            conditions.push(`(payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date >= $${params.length}`);
        }
        if (endDate) {
            params.push(endDate);
            conditions.push(`(payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date <= $${params.length}`);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const offset = (parseInt(page) - 1) * parseInt(limit);

        params.push(parseInt(limit));
        params.push(offset);

        const [dataRes, countRes] = await Promise.all([
            db.query(
                `SELECT p.*,
                        c.contact_name
                 FROM payments p
                 LEFT JOIN conversations c ON c.phone = p.conversation_phone
                 ${where}
                 ORDER BY p.created_at DESC
                 LIMIT $${params.length - 1} OFFSET $${params.length}`,
                params
            ),
            db.query(
                `SELECT COUNT(*) FROM payments ${where}`,
                params.slice(0, params.length - 2)
            )
        ]);

        res.json({
            payments: dataRes.rows,
            total: parseInt(countRes.rows[0].count),
            page: parseInt(page),
            limit: parseInt(limit)
        });

    } catch (error) {
        console.error('❌ [Payments] list error:', error);
        res.status(500).json({ error: error.message });
    }
});

// ─── GET /stats ───────────────────────────────────────────────────────────────
router.get('/stats', async (req, res) => {
    try {
        const db = getDb();
        const { startDate, endDate } = req.query;

        let dateFilter = "(payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date";
        const params = [];
        if (startDate && endDate) {
            dateFilter = "(payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date >= $1 AND (payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date <= $2";
            params.push(startDate, endDate);
        } else if (startDate) {
            dateFilter = "(payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date = $1";
            params.push(startDate);
        }

        const { rows } = await db.query(
            `SELECT
                COUNT(*)                                        AS total,
                COUNT(*) FILTER (WHERE status = 'pending')     AS pending,
                COUNT(*) FILTER (WHERE status = 'verified')    AS verified,
                COUNT(*) FILTER (WHERE status = 'rejected')    AS rejected,
                COUNT(*) FILTER (WHERE status = 'duplicate')   AS duplicate,
                COALESCE(SUM(amount), 0)                       AS total_amount,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'incoming' OR direction IS NULL), 0) AS incoming_amount,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'outgoing'), 0) AS outgoing_amount,
                COALESCE(SUM(amount) FILTER (WHERE (direction = 'incoming' OR direction IS NULL) AND status = 'verified'), 0) AS verified_incoming_amount,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'outgoing' AND status = 'verified'), 0) AS verified_outgoing_amount,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'incoming' OR direction IS NULL), 0) -
                    COALESCE(SUM(amount) FILTER (WHERE direction = 'outgoing'), 0) AS balance,
                COUNT(*) FILTER (WHERE direction = 'incoming' OR direction IS NULL) AS incoming_count,
                COUNT(*) FILTER (WHERE direction = 'outgoing') AS outgoing_count,
                COUNT(*) FILTER (WHERE (direction = 'incoming' OR direction IS NULL) AND amount = 20000) AS count_20k
             FROM payments
             WHERE ${dateFilter}`,
            params
        );

        const { rows: byBank } = await db.query(
            `SELECT bank, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount
             FROM payments
             WHERE ${dateFilter} AND bank IS NOT NULL
             GROUP BY bank
             ORDER BY amount DESC`,
            params
        );

        const { rows: timeline } = await db.query(
            `SELECT
                date_trunc('day', payment_date AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota') AS day,
                COUNT(*)                        AS count,
                COALESCE(SUM(amount), 0)        AS amount
             FROM payments
             WHERE ${dateFilter}
             GROUP BY day
             ORDER BY day ASC`,
            params
        );

        res.json({
            summary: rows[0],
            byBank,
            timeline
        });

    } catch (error) {
        console.error('❌ [Payments] stats error:', error);
        res.status(500).json({ error: error.message });
    }
});

// ─── PATCH /:id/status ────────────────────────────────────────────────────────
/**
 * Manual verification/rejection by agent.
 * Body: { status: 'verified' | 'rejected' | 'duplicate', notes?, verified_by? }
 */
router.patch('/:id/status', async (req, res) => {
    try {
        const db = getDb();
        const { id } = req.params;
        const { status, notes, verified_by } = req.body;

        const allowed = ['verified', 'rejected', 'duplicate', 'pending'];
        if (!allowed.includes(status)) {
            return res.status(400).json({ error: `Estado inválido. Valores permitidos: ${allowed.join(', ')}` });
        }

        const result = await db.query(
            `UPDATE payments
             SET status = $1::varchar,
                 notes = COALESCE($2, notes),
                 verified_by = COALESCE($3, verified_by),
                 verified_at = CASE WHEN $1::varchar = 'verified' THEN NOW() ELSE verified_at END,
                 updated_at = NOW()
             WHERE id = $4::integer
             RETURNING *`,
            [status, notes || null, verified_by || null, parseInt(id, 10)]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Pago no encontrado' });
        }

        console.log(`✏️ [Payments] Status updated: id=${id} → ${status}`);
        res.json({ success: true, payment: result.rows[0] });

        } catch (error) {
            console.error('❌ [Payments] patch status error:', error);
            res.status(500).json({ error: error.message });
        }
});

// ─── POST /trigger-verify ─────────────────────────────────────────────────────
/**
 * Triggers the n8n webhook verification flow for a specific image message.
 * Reads the configured webhook from the tenant settings, calls n8n, and returns the verification result.
 * Body: { messageId }
 */
router.post('/trigger-verify', async (req, res) => {
    try {
        const db = getDb();
        const { messageId } = req.body;

        if (!messageId) {
            return res.status(400).json({ error: 'Se requiere messageId' });
        }

        // 1. Fetch message details from tenant database
        const msgRes = await db.query(
            `SELECT conversation_phone, media_url, media_type
             FROM messages
             WHERE id::text = $1 OR whatsapp_id = $1
             LIMIT 1`,
            [messageId]
        );

        if (msgRes.rows.length === 0) {
            return res.status(404).json({ error: 'Mensaje no encontrado' });
        }

        const message = msgRes.rows[0];
        if (message.media_type !== 'image' || !message.media_url) {
            return res.status(400).json({ error: 'El mensaje debe ser una imagen para verificar el pago' });
        }

        // 2. Fetch the webhook URL from tenant settings (now from master DB via req.tenant)
        const webhookUrl = req.tenant?.payment_verify_webhook;

        if (!webhookUrl) {
            const fs = require('fs');
            const path = require('path');
            const axios = require('axios');
            const { config } = require('../config/app');

            const aiServiceUrl = (process.env.AI_AGENT_SERVICE_URL || 'http://127.0.0.1:8010').replace(/\/+$/, '');
            let mediaUrlForAi = String(message.media_url);
            const uploadsMatch = mediaUrlForAi.match(/\/uploads\/(.+)$/i);
            if (uploadsMatch) {
                const relPath = decodeURIComponent(uploadsMatch[1].split('?')[0]);
                const fullPath = path.join(config.uploadDir, relPath);
                if (fs.existsSync(fullPath)) {
                    const ext = path.extname(fullPath).toLowerCase();
                    const mimeMap = {
                        '.jpg': 'image/jpeg',
                        '.jpeg': 'image/jpeg',
                        '.png': 'image/png',
                        '.webp': 'image/webp',
                        '.gif': 'image/gif'
                    };
                    const mime = mimeMap[ext] || 'image/jpeg';
                    const b64 = fs.readFileSync(fullPath).toString('base64');
                    mediaUrlForAi = `data:${mime};base64,${b64}`;
                }
            }

            const headers = { 'Content-Type': 'application/json' };
            if (process.env.AI_AGENT_INTERNAL_KEY) {
                headers['X-Internal-Key'] = process.env.AI_AGENT_INTERNAL_KEY;
            }

            const aiResp = await axios.post(
                `${aiServiceUrl}/internal/analyze-payment-image`,
                { media_url: mediaUrlForAi },
                { headers, timeout: 45000 }
            );

            const ocr = aiResp.data?.ocr || {};
            if (!ocr.amount) {
                return res.status(400).json({
                    error: 'No se pudo detectar un valor de transferencia en esta imagen.'
                });
            }

            return res.json({
                success: true,
                n8nResult: { ocr }
            });
        }
        const tenantSlug = req.tenant?.slug || 'unknown';

        console.log(`📤 [Payments] Triggering n8n verification: msg=${messageId} url=${webhookUrl}`);

        // 3. Post payload to n8n webhook
        const fetch = (await import('node-fetch')).default;
        const response = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                imageUrl: message.media_url,
                conversation_phone: message.conversation_phone,
                phone: message.conversation_phone,
                tenantSlug: tenantSlug,
                messageId: messageId
            })
        });

        if (!response.ok) {
            const errText = await response.text();
            throw new Error(`n8n webhook error: ${response.status} - ${errText}`);
        }

        const n8nResult = await response.json().catch(() => ({}));
        console.log(`📥 [Payments] n8n verification response:`, n8nResult);

        res.json({
            success: true,
            n8nResult
        });

    } catch (error) {
        console.error('❌ [Payments] trigger-verify error:', error);
        res.status(500).json({ error: error.message });
    }
});

// ─── Payment Allocations (for linking bank transfers to Lizto deposits) ──────

const allocationsTablesReady = new Set();
async function ensureAllocationsTable(db) {
    const ctx = tenantContext.getStore();
    const slug = ctx?.tenant?.slug || 'default';
    if (allocationsTablesReady.has(slug)) return;
    await db.query(`
        CREATE TABLE IF NOT EXISTS payment_allocations (
            id SERIAL PRIMARY KEY,
            payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
            allocated_amount NUMERIC(12,2) NOT NULL,
            customer_name VARCHAR(255),
            customer_phone VARCHAR(80),
            lizto_transaction_id VARCHAR(120),
            created_by VARCHAR(120),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await db.query('ALTER TABLE payments ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ');
    await db.query('ALTER TABLE payments ADD COLUMN IF NOT EXISTS reconciled_lizto_doc VARCHAR(120)');
    allocationsTablesReady.add(slug);
}

function getColombiaStartIso(offsetDays = 0) {
    const coDate = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    if (!offsetDays) return `${coDate}T00:00:00-05:00`;
    const [y, m, d] = coDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
    return `${dt.toISOString().slice(0, 10)}T00:00:00-05:00`;
}

// GET /api/payments/available-for-deposit?amount=20000&include_yesterday=false&search=...
router.get('/available-for-deposit', async (req, res) => {
    try {
        const db = getDb();
        await ensureAllocationsTable(db);

        const reqAmount = Math.max(1, Number(req.query.amount || 20000));
        const includeYesterday = String(req.query.include_yesterday || '').toLowerCase() === 'true';
        const sinceIso = getColombiaStartIso(includeYesterday ? -1 : 0);
        const search = String(req.query.search || '').trim();

        const params = [reqAmount, sinceIso];
        let searchClause = '';
        if (search) {
            params.push(`%${search}%`);
            searchClause = `AND (COALESCE(p.payer_name, '') ILIKE $3 OR COALESCE(p.reference, '') ILIKE $3 OR COALESCE(p.email_subject, '') ILIKE $3)`;
        }

        const { rows } = await db.query(
            `WITH alloc AS (
                SELECT
                    payment_id,
                    COALESCE(SUM(allocated_amount), 0)::numeric AS allocated_total,
                    JSON_AGG(
                        JSON_BUILD_OBJECT(
                            'id', id,
                            'amount', allocated_amount,
                            'customer_name', customer_name,
                            'created_at', created_at
                        ) ORDER BY created_at ASC
                    ) AS allocations
                FROM payment_allocations
                GROUP BY payment_id
            )
            SELECT
                p.id,
                p.reference,
                p.amount::numeric AS amount,
                p.bank,
                p.payer_name,
                COALESCE(p.payment_date, p.created_at) AS payment_at,
                COALESCE(a.allocated_total, 0)::numeric AS allocated_total,
                (p.amount - COALESCE(a.allocated_total, 0))::numeric AS remaining_amount,
                COALESCE(a.allocations, '[]'::json) AS allocations
            FROM payments p
            LEFT JOIN alloc a ON a.payment_id = p.id
            WHERE COALESCE(p.direction, 'incoming') = 'incoming'
              AND p.reconciled_at IS NULL
              AND COALESCE(p.payment_date, p.created_at) >= $2::timestamptz
              AND (p.amount - COALESCE(a.allocated_total, 0)) >= $1
              AND (
                  ABS((p.amount - COALESCE(a.allocated_total, 0)) - $1) < 1
                  OR (
                      MOD(ROUND(p.amount)::bigint, ROUND($1)::bigint) = 0
                      AND p.amount <= ($1 * 4)
                  )
              )
              ${searchClause}
            ORDER BY
                CASE WHEN ABS((p.amount - COALESCE(a.allocated_total, 0)) - $1) < 1 THEN 0 ELSE 1 END ASC,
                CASE WHEN ABS(p.amount - $1) < 1 THEN 0 ELSE 1 END ASC,
                COALESCE(p.payment_date, p.created_at) DESC
            LIMIT 40`,
            params
        );

        res.json({
            requested_amount: reqAmount,
            items: rows.map((r) => ({
                id: r.id,
                reference: r.reference || '',
                amount: Number(r.amount || 0),
                bank: r.bank || 'Bancolombia',
                payer_name: r.payer_name || 'Sin nombre',
                payment_at: r.payment_at,
                allocated_total: Number(r.allocated_total || 0),
                remaining_amount: Number(r.remaining_amount || 0),
                allocations: Array.isArray(r.allocations) ? r.allocations : []
            }))
        });
    } catch (error) {
        console.error('❌ [Payments] available-for-deposit error:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/payments/:id/allocate
router.post('/:id/allocate', async (req, res) => {
    try {
        const db = getDb();
        await ensureAllocationsTable(db);

        const paymentId = Number(req.params.id);
        const amount = Number(req.body?.amount || 0);
        if (!paymentId || amount <= 0) {
            return res.status(400).json({ error: 'ID de pago y monto válidos son requeridos.' });
        }

        const { rows } = await db.query(
            `SELECT p.id, p.amount::numeric AS amount,
                    COALESCE((SELECT SUM(allocated_amount) FROM payment_allocations WHERE payment_id = p.id), 0)::numeric AS allocated_total
             FROM payments p
             WHERE p.id = $1`,
            [paymentId]
        );
        if (!rows[0]) {
            return res.status(404).json({ error: 'Pago bancario no encontrado.' });
        }
        const remaining = Number(rows[0].amount) - Number(rows[0].allocated_total);
        if (remaining + 0.01 < amount) {
            return res.status(409).json({
                error: `Este pago solo tiene $${remaining.toLocaleString('es-CO')} disponible para asociar.`
            });
        }

        const { rows: inserted } = await db.query(
            `INSERT INTO payment_allocations (
                payment_id, allocated_amount, customer_name, customer_phone, lizto_transaction_id, created_by
            ) VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *`,
            [
                paymentId,
                amount,
                req.body?.customer_name ? String(req.body.customer_name).slice(0, 255) : null,
                req.body?.customer_phone ? String(req.body.customer_phone).slice(0, 80) : null,
                req.body?.lizto_transaction_id ? String(req.body.lizto_transaction_id).slice(0, 120) : null,
                req.user?.username || 'crm'
            ]
        );

        res.json({
            ok: true,
            allocation: inserted[0],
            remaining_amount: Math.max(0, remaining - amount)
        });
    } catch (error) {
        console.error('❌ [Payments] allocate error:', error);
        res.status(500).json({ error: error.message });
    }
});

module.exports = router;
