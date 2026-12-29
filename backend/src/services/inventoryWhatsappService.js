/**
 * Inventory WhatsApp Command Service
 * Allows authorized phone numbers to move stock from Bodega -> Vitrina via WhatsApp.
 * Example: "movimiento bodega a vitrina ambrosia 60 3 aurora 5 banao 3"
 */
const axios = require('axios');
const { pool } = require('../config/database');
const { getPureDigits } = require('../utils/phoneUtils');
const whatsappFactory = require('./whatsappFactory');

const AI_AGENT_SERVICE_URL = (process.env.AI_AGENT_SERVICE_URL || 'http://127.0.0.1:8010').replace(/\/+$/, '');
const AI_AGENT_INTERNAL_KEY = (process.env.AI_AGENT_INTERNAL_KEY || '').trim();

function normalizeText(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost
            );
        }
    }
    return dp[m][n];
}

function tokenSimilarity(qTok, pTok) {
    if (qTok === pTok) return 1.0;
    if (pTok.startsWith(qTok) || qTok.startsWith(pTok)) return 0.92;
    const maxLen = Math.max(qTok.length, pTok.length);
    if (maxLen <= 2) return 0;
    const dist = levenshtein(qTok, pTok);
    const ratio = 1 - dist / maxLen;
    return ratio >= 0.65 ? ratio : 0;
}

function scoreProductMatch(queryRaw, productName) {
    const qNorm = normalizeText(queryRaw).replace(/\bm\b/g, 'mascarilla');
    const pNorm = normalizeText(productName);
    if (!qNorm || !pNorm) return 0;
    if (qNorm === pNorm) return 1.0;

    // Exact substring match (e.g., "aurora" in "aurora frutal")
    const qTokens = qNorm.split(' ').filter(Boolean);
    const pTokens = pNorm.split(' ').filter(Boolean);
    if (qTokens.length === 0 || pTokens.length === 0) return 0;

    let totalScore = 0;
    let matchedTokens = 0;

    for (const qt of qTokens) {
        let best = 0;
        for (const pt of pTokens) {
            const s = tokenSimilarity(qt, pt);
            if (s > best) best = s;
        }
        // Also check concatenated product name (e.g. "60ml" vs "60 ml")
        if (best < 0.8 && pNorm.replace(/\s+/g, '').includes(qt)) {
            best = 0.88;
        }
        if (best > 0) matchedTokens++;
        totalScore += best;
    }

    if (matchedTokens === 0) return 0;
    const avgQueryCoverage = totalScore / qTokens.length;
    // Slight preference for products with similar token count (so "aurora" prefers "AURORA FRUTAL" over "60 ML AURORA FRUTAL" unless "60" is in query)
    const lengthPenalty = Math.abs(pTokens.length - qTokens.length) * 0.03;

    // Size & presentation disambiguation:
    // - Explicit size (60, 200, 500, 1000 ml) strongly prefers matching size and penalizes other sizes.
    // - Without explicit size: prefer 1000 ml over 200/60 ml (unless "mascarilla" is requested, which defaults to 500).
    // - "mascarilla" in query prefers mascarilla products; without "mascarilla", penalize mascarilla products.
    const qCompact = qNorm.replace(/\s+/g, '');
    const pCompact = pNorm.replace(/\s+/g, '');

    const hasSize = (norm, compact, n) =>
        new RegExp(`\\b${n}(?:\\s*ml|\\s*g(?:r)?)?\\b`).test(norm) || compact.includes(`${n}ml`);

    const qSizes = {
        60: hasSize(qNorm, qCompact, 60),
        200: hasSize(qNorm, qCompact, 200),
        500: hasSize(qNorm, qCompact, 500),
        1000: hasSize(qNorm, qCompact, 1000) || /\b1\s*l(?:itro)?\b/.test(qNorm)
    };
    const pSizes = {
        60: hasSize(pNorm, pCompact, 60),
        200: hasSize(pNorm, pCompact, 200),
        500: hasSize(pNorm, pCompact, 500),
        1000: hasSize(pNorm, pCompact, 1000) || /\b1\s*l(?:itro)?\b/.test(pNorm)
    };

    const qHasAnySize = Object.values(qSizes).some(Boolean);
    const pHasAnySize = Object.values(pSizes).some(Boolean);
    const qHasMascarilla = /\bmascaril/.test(qNorm);
    const pIsMascarilla = /\bmascaril/.test(pNorm);

    let sizeBonus = 0;
    if (qHasAnySize) {
        const matchedExactSize = [60, 200, 500, 1000].some((sz) => qSizes[sz] && pSizes[sz]);
        if (matchedExactSize) {
            sizeBonus += 0.25;
        } else if (pHasAnySize) {
            sizeBonus -= 0.25;
        }
    } else if (!qHasMascarilla) {
        if (pSizes[1000]) sizeBonus += 0.20;
        if (pSizes[200] || pSizes[60]) sizeBonus -= 0.15;
    } else {
        if (pSizes[500]) sizeBonus += 0.10;
    }

    if (qHasMascarilla) {
        sizeBonus += pIsMascarilla ? 0.30 : -0.25;
    } else if (pIsMascarilla) {
        sizeBonus -= 0.25;
    }

    if (pNorm.startsWith(qNorm)) sizeBonus += 0.05;

    return Math.max(0, avgQueryCoverage - lengthPenalty + sizeBonus);
}

/**
 * Parses a command like:
 *   "movimiento bodega a vitrina ambrosia 60 3 aurora 5 banao 3"
 * or multi-line:
 *   "movimiento bodega a vitrina\nambrosia 60 3\naurora 5\nbanao 3"
 */
function parseMovementCommand(rawText) {
    const text = String(rawText || '').trim();
    const norm = normalizeText(text);

    const prefixGroups = [
        {
            direction: 'vitrina_to_bodega',
            prefixes: [
                'movimiento de vitrina a bodega',
                'movimiento vitrina a bodega',
                'movimiento vitrina bodega',
                'devolucion de vitrina a bodega',
                'devolucion vitrina a bodega',
                'vitrina a bodega',
                'vitrina bodega'
            ]
        },
        {
            direction: 'bodega_to_vitrina',
            prefixes: [
                'movimiento de bodega a vitrina',
                'movimiento bodega a vitrina',
                'movimiento bodega vitrina',
                'bodega a vitrina',
                'bodega vitrina'
            ]
        }
    ];

    let matchedPrefix = null;
    let direction = null;
    for (const grp of prefixGroups) {
        for (const p of grp.prefixes) {
            if (norm.startsWith(p)) {
                matchedPrefix = p;
                direction = grp.direction;
                break;
            }
        }
        if (matchedPrefix) break;
    }
    if (!matchedPrefix) return null;

    // Parse line-by-line so a line starting with "60 ml ..." doesn't merge with the previous line's quantity.
    const rawLines = text.split(/\r?\n/).map((l) => normalizeText(l)).filter(Boolean);
    if (rawLines.length === 0) return { direction, entries: [] };

    // Strip the matched prefix from the beginning of the first line.
    rawLines[0] = rawLines[0].slice(matchedPrefix.length).trim();
    const lines = rawLines.filter(Boolean);
    if (lines.length === 0) return { direction, entries: [] };

    const entries = [];
    for (const line of lines) {
        const tokens = line.split(/\s+/).filter(Boolean);
        let currentWords = [];

        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            const isNum = /^\d+(?:[.,]\d+)?$/.test(tok);
            const nextTok = tokens[i + 1];
            const nextIsWord = nextTok !== undefined && !/^\d+(?:[.,]\d+)?$/.test(nextTok);
            const nextStartsMl = nextTok !== undefined && /^\d+$/.test(nextTok) && /^ml$/i.test(tokens[i + 2] || '');
            const isLast = i === tokens.length - 1;

            if (isNum && currentWords.length > 0 && (isLast || nextIsWord || nextStartsMl)) {
                const qty = Number(tok.replace(',', '.'));
                entries.push({ query: currentWords.join(' '), quantity: qty });
                currentWords = [];
            } else {
                currentWords.push(tok);
            }
        }

        if (currentWords.length > 0) {
            entries.push({ query: currentWords.join(' '), quantity: null });
        }
    }

    return { direction, entries };
}

async function ensureWhatsappAuthTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_whatsapp_auth (
            id SERIAL PRIMARY KEY,
            phone VARCHAR(30) NOT NULL UNIQUE,
            user_id VARCHAR(120) NOT NULL,
            user_name VARCHAR(255) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
}

function phoneMatches(storedPhone, incomingPhone) {
    const a = getPureDigits(storedPhone);
    const b = getPureDigits(incomingPhone);
    if (!a || !b) return false;
    if (a === b) return true;
    // Handle 10-digit CO local vs 57+10-digit
    return a.slice(-10) === b.slice(-10) && Math.min(a.length, b.length) >= 10;
}

async function ensureWhatsappPendingTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_whatsapp_pending (
            phone VARCHAR(30) PRIMARY KEY,
            user_id VARCHAR(120) NOT NULL,
            user_name VARCHAR(255) NOT NULL,
            items JSONB NOT NULL,
            action_type VARCHAR(40) NOT NULL DEFAULT 'bodega_to_vitrina',
            meta JSONB,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`ALTER TABLE inventory_whatsapp_pending ADD COLUMN IF NOT EXISTS action_type VARCHAR(40) NOT NULL DEFAULT 'bodega_to_vitrina'`);
    await pool.query(`ALTER TABLE inventory_whatsapp_pending ADD COLUMN IF NOT EXISTS meta JSONB`);
}

function isBodegaIngressTrigger(rawText) {
    const norm = normalizeText(rawText);
    return [
        'ingresar a bodega',
        'ingreso a bodega',
        'ingresar bodega',
        'ingreso bodega'
    ].includes(norm);
}

function resolveMediaFetchUrl(mediaUrl) {
    const s = String(mediaUrl || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s) || s.startsWith('data:')) return s;
    const base = (process.env.INTERNAL_BACKEND_URL || `http://127.0.0.1:${process.env.PORT || 4000}`).replace(/\/+$/, '');
    return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
}

async function executeBodegaIngressItems(items, actor, dbPhone, meta = {}) {
    const liztoRouter = require('../routes/lizto');
    const tenantSlug = String(meta?.tenantSlug || 'cali');
    const remisionLabel = meta?.remision_number ? `Remisión ${meta.remision_number}` : 'Remisión WhatsApp';
    const added = [];
    const errors = [];

    for (const item of items) {
        const pid = Number(item.product_id);
        const qty = Math.round(Number(item.quantity) * 100) / 100;
        const prodName = item.product_name;

        try {
            const liztoRes = await liztoRouter.addLiztoProductStock(
                { user: { id: actor.user_id || 'wa_bot' }, tenant: { slug: tenantSlug } },
                {
                    product_id: pid,
                    quantity: qty,
                    code_movement_type: 108,
                    annotations: `${remisionLabel} · ${actor.user_name} (${dbPhone})`
                }
            );
            if (liztoRes?.missingCredentials) {
                errors.push(`• *${prodName}*: falta conectar Lizto en la sede (${tenantSlug})`);
                continue;
            }
        } catch (liztoErr) {
            const detail = liztoErr.response?.data?.detail || liztoErr.response?.data?.error || liztoErr.message;
            errors.push(`• *${prodName}*: error en Lizto (${detail})`);
            continue;
        }

        await pool.query('BEGIN');
        try {
            const { rows: curRows } = await pool.query(
                `SELECT bodega_qty, product_name, sku FROM inventory_bodega WHERE product_id = $1 FOR UPDATE`,
                [pid]
            );
            const finalName = curRows[0]?.product_name || prodName;
            const sku = curRows[0]?.sku || item.sku || '';
            const bodegaBefore = Math.round(Number(curRows[0]?.bodega_qty ?? 0) * 100) / 100;
            const bodegaAfter = Math.round((bodegaBefore + qty) * 100) / 100;

            if (curRows.length > 0) {
                await pool.query(
                    `UPDATE inventory_bodega
                     SET bodega_qty = $1, updated_by_id = $2, updated_by_name = $3, updated_at = NOW()
                     WHERE product_id = $4`,
                    [bodegaAfter, actor.user_id, actor.user_name, pid]
                );
            } else {
                await pool.query(
                    `INSERT INTO inventory_bodega (product_id, product_name, sku, bodega_qty, updated_by_id, updated_by_name)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [pid, finalName, sku, bodegaAfter, actor.user_id, actor.user_name]
                );
            }

            await pool.query(
                `INSERT INTO inventory_movements
                 (product_id, product_name, sku, movement_type, quantity, bodega_before, bodega_after, note, user_id, user_name)
                 VALUES ($1, $2, $3, 'ingreso_bodega', $4, $5, $6, $7, $8, $9)`,
                [
                    pid,
                    finalName,
                    sku,
                    qty,
                    bodegaBefore,
                    bodegaAfter,
                    `${remisionLabel} por WhatsApp (${dbPhone})`,
                    actor.user_id,
                    actor.user_name
                ]
            );

            await pool.query('COMMIT');
            added.push(`• *${finalName}*: +${qty} (Bodega: ${bodegaBefore} → ${bodegaAfter})`);
        } catch (txErr) {
            await pool.query('ROLLBACK');
            errors.push(`• *${prodName}*: subió a Lizto pero falló en Bodega CRM (${txErr.message})`);
        }
    }

    return { moved: added, errors };
}

const CONFIRM_WORDS = new Set(['confirmar', 'confirmo', 'si', 'ok', 'dale', 'listo', 'aceptar']);
const CANCEL_WORDS = new Set(['cancelar', 'cancelo', 'no', 'anular']);

async function executeMovementItems(items, actor, dbPhone, actionType = 'bodega_to_vitrina') {
    const moved = [];
    const errors = [];
    const isReturnToBodega = actionType === 'vitrina_to_bodega';

    for (const item of items) {
        const pid = Number(item.product_id);
        const qty = Math.round(Number(item.quantity) * 100) / 100;

        await pool.query('BEGIN');
        try {
            const { rows: curRows } = await pool.query(
                `SELECT bodega_qty, product_name, sku FROM inventory_bodega WHERE product_id = $1 FOR UPDATE`,
                [pid]
            );
            const prodName = curRows[0]?.product_name || item.product_name;
            const sku = curRows[0]?.sku || item.sku || '';
            const bodegaBefore = Math.round(Number(curRows[0]?.bodega_qty ?? 0) * 100) / 100;
            if (!isReturnToBodega && qty > bodegaBefore) {
                await pool.query('ROLLBACK');
                errors.push(`• *${prodName}*: stock insuficiente en bodega (hay ${bodegaBefore}, pediste ${qty})`);
                continue;
            }
            const bodegaAfter = isReturnToBodega
                ? Math.round((bodegaBefore + qty) * 100) / 100
                : Math.round((bodegaBefore - qty) * 100) / 100;

            await pool.query(
                `UPDATE inventory_bodega
                 SET bodega_qty = $1, updated_by_id = $2, updated_by_name = $3, updated_at = NOW()
                 WHERE product_id = $4`,
                [bodegaAfter, actor.user_id, actor.user_name, pid]
            );

            await pool.query(
                `INSERT INTO inventory_movements
                 (product_id, product_name, sku, movement_type, quantity, bodega_before, bodega_after, note, user_id, user_name)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [
                    pid,
                    prodName,
                    sku,
                    isReturnToBodega ? 'devolucion_bodega' : 'traspaso_vitrina',
                    qty,
                    bodegaBefore,
                    bodegaAfter,
                    isReturnToBodega ? `Devolución Vitrina → Bodega por WhatsApp (${dbPhone})` : `Movimiento por WhatsApp (${dbPhone})`,
                    actor.user_id,
                    actor.user_name
                ]
            );

            await pool.query('COMMIT');
            moved.push(`• *${prodName}*: ${isReturnToBodega ? '+' : '-'}${qty} (Bodega: ${bodegaBefore} → ${bodegaAfter})`);
        } catch (txErr) {
            await pool.query('ROLLBACK');
            errors.push(`• *${item.product_name}*: error interno (${txErr.message})`);
        }
    }

    return { moved, errors };
}

async function tryHandleMovementCommand({ dbPhone, messageText, mediaUrl = null, mediaType = null, tenantSlug = 'cali' }) {
    const normReply = normalizeText(messageText);
    const isConfirm = CONFIRM_WORDS.has(normReply);
    const isCancel = CANCEL_WORDS.has(normReply);

    if (isConfirm || isCancel) {
        try {
            await ensureWhatsappPendingTable();
            await pool.query(`DELETE FROM inventory_whatsapp_pending WHERE expires_at <= NOW()`).catch(() => {});
            const { rows: pendingRows } = await pool.query(
                `SELECT * FROM inventory_whatsapp_pending WHERE expires_at > NOW()`
            );
            const pending = pendingRows.find((r) => phoneMatches(r.phone, dbPhone));
            if (!pending) return { handled: false };

            await pool.query(`DELETE FROM inventory_whatsapp_pending WHERE phone = $1`, [pending.phone]);

            if (isCancel) {
                console.log(`❌ [InventoryWA] Operación cancelada por ${pending.user_name} (${dbPhone})`);
                await whatsappFactory.sendText(
                    dbPhone,
                    '❌ *Operación cancelada.* No se realizaron cambios en inventario.'
                );
                return { handled: true, cancelled: true };
            }

            if (pending.action_type === 'awaiting_remision') {
                await whatsappFactory.sendText(
                    dbPhone,
                    '❌ *Ingreso a Bodega cancelado.* Cuando quieras iniciar de nuevo escribe *ingresar a bodega*.'
                );
                return { handled: true, cancelled: true };
            }

            const items = Array.isArray(pending.items) ? pending.items : [];
            const isIngress = pending.action_type === 'ingresar_bodega';
            const isReturn = pending.action_type === 'vitrina_to_bodega';
            console.log(`✅ [InventoryWA] Confirmando ${pending.action_type} de ${pending.user_name} (${dbPhone}): ${items.length} ítems`);
            const { moved, errors } = isIngress
                ? await executeBodegaIngressItems(items, pending, dbPhone, pending.meta || {})
                : await executeMovementItems(items, pending, dbPhone, pending.action_type || 'bodega_to_vitrina');

            const lines = [];
            if (moved.length > 0) {
                const header = isIngress
                    ? `✅ *Ingreso a Bodega + Lizto confirmado* (${pending.user_name}):`
                    : isReturn
                        ? `✅ *Movimiento Vitrina → Bodega confirmado* (${pending.user_name}):`
                        : `✅ *Movimiento Bodega → Vitrina confirmado* (${pending.user_name}):`;
                lines.push(`${header}\n${moved.join('\n')}`);
            }
            if (errors.length > 0) {
                lines.push(`⚠️ *No se pudieron procesar:*\n${errors.join('\n')}`);
            }

            await whatsappFactory.sendText(dbPhone, lines.join('\n\n'));
            return { handled: true, confirmed: true, movedCount: moved.length, errorCount: errors.length };
        } catch (err) {
            console.error('❌ [InventoryWA] Error confirming movement:', err.message);
            return { handled: false };
        }
    }

    // 1. Trigger "ingresar a bodega" -> ask authorized user to send the remisión (image or PDF)
    if (isBodegaIngressTrigger(messageText)) {
        try {
            await ensureWhatsappAuthTable();
            const { rows: authRows } = await pool.query(
                `SELECT * FROM inventory_whatsapp_auth WHERE is_active = TRUE`
            );
            const authorized = authRows.find((r) => phoneMatches(r.phone, dbPhone));
            if (!authorized) {
                console.log(`ℹ️ [InventoryWA] Ingreso a bodega ignorado: teléfono ${dbPhone} no autorizado`);
                return { handled: false };
            }

            await ensureWhatsappPendingTable();
            await pool.query(
                `INSERT INTO inventory_whatsapp_pending (phone, user_id, user_name, items, action_type, meta, expires_at)
                 VALUES ($1, $2, $3, '[]'::jsonb, 'awaiting_remision', $4::jsonb, NOW() + INTERVAL '15 minutes')
                 ON CONFLICT (phone) DO UPDATE SET
                    user_id = EXCLUDED.user_id,
                    user_name = EXCLUDED.user_name,
                    items = '[]'::jsonb,
                    action_type = 'awaiting_remision',
                    meta = EXCLUDED.meta,
                    expires_at = EXCLUDED.expires_at,
                    created_at = NOW()`,
                [dbPhone, authorized.user_id, authorized.user_name, JSON.stringify({ tenantSlug })]
            );

            await whatsappFactory.sendText(
                dbPhone,
                `📦 *Ingreso a Bodega* (${authorized.user_name})\nPor favor envía la *hoja de remisión* (imagen o PDF).`
            );
            return { handled: true, awaitingRemision: true };
        } catch (err) {
            console.error('❌ [InventoryWA] Error starting bodega ingress:', err.message);
            return { handled: false };
        }
    }

    // 2. If user has pending 'awaiting_remision' and sends an image or PDF, extract products & ask confirmation
    if (mediaUrl && (mediaType === 'image' || mediaType === 'document' || /\.pdf(\?|$)/i.test(String(mediaUrl)))) {
        try {
            await ensureWhatsappPendingTable();
            await pool.query(`DELETE FROM inventory_whatsapp_pending WHERE expires_at <= NOW()`).catch(() => {});
            const { rows: pendingRows } = await pool.query(
                `SELECT * FROM inventory_whatsapp_pending WHERE expires_at > NOW() AND action_type = 'awaiting_remision'`
            );
            const awaiting = pendingRows.find((r) => phoneMatches(r.phone, dbPhone));
            if (awaiting) {
                const { rows: products } = await pool.query(
                    `SELECT product_id, product_name, sku, bodega_qty FROM inventory_bodega`
                );

                const headers = {};
                if (AI_AGENT_INTERNAL_KEY) headers['X-Internal-Key'] = AI_AGENT_INTERNAL_KEY;
                const fetchUrl = resolveMediaFetchUrl(mediaUrl);

                const aiResp = await axios.post(
                    `${AI_AGENT_SERVICE_URL}/internal/analyze-remision`,
                    {
                        media_url: fetchUrl,
                        products_catalog: products.map((p) => ({
                            product_id: Number(p.product_id),
                            product_name: p.product_name,
                            sku: p.sku || ''
                        }))
                    },
                    { headers, timeout: 60000 }
                );
                const remision = aiResp.data?.remision || {};
                const rawItems = Array.isArray(remision.items) ? remision.items : [];

                if (!remision.is_remision || rawItems.length === 0) {
                    await whatsappFactory.sendText(
                        dbPhone,
                        '⚠️ No pude identificar productos ni cantidades en ese archivo. Por favor envía una imagen o PDF más claro de la *hoja de remisión*, o escribe *CANCELAR*.'
                    );
                    return { handled: true };
                }

                const byId = new Map(products.map((p) => [Number(p.product_id), p]));
                const validItems = [];
                const previewLines = [];
                const errors = [];

                for (const it of rawItems) {
                    const qty = Math.round(Number(it.quantity || 0) * 100) / 100;
                    if (!qty || qty <= 0) continue;

                    let matchedProd = it.matched_product_id ? byId.get(Number(it.matched_product_id)) : null;
                    if (!matchedProd) {
                        let bestScore = 0;
                        for (const p of products) {
                            const sc = scoreProductMatch(it.raw_name, p.product_name);
                            if (sc > bestScore) {
                                bestScore = sc;
                                matchedProd = p;
                            }
                        }
                        if (!matchedProd || bestScore < 0.55) {
                            matchedProd = null;
                        }
                    }

                    if (!matchedProd) {
                        errors.push(`• *${it.raw_name}* (+${qty}): no encontrado en catálogo Lizto`);
                        continue;
                    }

                    const pid = Number(matchedProd.product_id);
                    const bodegaBefore = Math.round(Number(matchedProd.bodega_qty ?? 0) * 100) / 100;
                    const bodegaAfter = Math.round((bodegaBefore + qty) * 100) / 100;
                    validItems.push({
                        product_id: pid,
                        product_name: matchedProd.product_name,
                        sku: matchedProd.sku || '',
                        quantity: qty,
                        bodega_before: bodegaBefore
                    });
                    previewLines.push(`• *${matchedProd.product_name}*: +${qty} (Bodega: ${bodegaBefore} → ${bodegaAfter})`);
                }

                const lines = [];
                if (validItems.length > 0) {
                    const remMeta = {
                        ...(awaiting.meta || {}),
                        tenantSlug: awaiting.meta?.tenantSlug || tenantSlug,
                        remision_number: remision.remision_number || ''
                    };
                    await pool.query(
                        `UPDATE inventory_whatsapp_pending
                         SET items = $1::jsonb,
                             action_type = 'ingresar_bodega',
                             meta = $2::jsonb,
                             expires_at = NOW() + INTERVAL '10 minutes'
                         WHERE phone = $3`,
                        [JSON.stringify(validItems), JSON.stringify(remMeta), awaiting.phone]
                    );
                    const remTag = remision.remision_number ? ` · ${remision.remision_number}` : '';
                    lines.push(`📋 *Resumen Ingreso a Bodega + Lizto* (${awaiting.user_name}${remTag}):\n${previewLines.join('\n')}`);
                }
                if (errors.length > 0) {
                    lines.push(`⚠️ *No se pudieron asociar:*\n${errors.join('\n')}`);
                }
                if (validItems.length > 0) {
                    const promptText = lines.join('\n\n');
                    if (promptText.length <= 1000 && typeof whatsappFactory.sendButtons === 'function') {
                        await whatsappFactory.sendButtons(dbPhone, promptText, [
                            { id: 'inv_confirm', title: '✅ Confirmar' },
                            { id: 'inv_cancel', title: '❌ Cancelar' }
                        ]);
                    } else {
                        lines.push('Responde *CONFIRMAR* (o *SI*) para ingresar a Lizto y Bodega, o *CANCELAR* para descartar.');
                        await whatsappFactory.sendText(dbPhone, lines.join('\n\n'));
                    }
                } else {
                    await whatsappFactory.sendText(dbPhone, lines.join('\n\n'));
                }
                return { handled: true, pending: validItems.length > 0, pendingCount: validItems.length };
            }
        } catch (err) {
            console.error('❌ [InventoryWA] Error analyzing remision media:', err.message);
            await whatsappFactory.sendText(
                dbPhone,
                '❌ Ocurrió un error leyendo la hoja de remisión. Intenta enviarla de nuevo o responde *CANCELAR*.'
            ).catch(() => {});
            return { handled: true };
        }
    }

    const parsed = parseMovementCommand(messageText);
    if (parsed === null) return { handled: false };
    const { direction, entries } = parsed;
    const isReturnToBodega = direction === 'vitrina_to_bodega';

    try {
        await ensureWhatsappAuthTable();
        const { rows: authRows } = await pool.query(
            `SELECT * FROM inventory_whatsapp_auth WHERE is_active = TRUE`
        );
        const authorized = authRows.find((r) => phoneMatches(r.phone, dbPhone));
        if (!authorized) {
            console.log(`ℹ️ [InventoryWA] Comando ignorado: teléfono ${dbPhone} no autorizado`);
            return { handled: false }; // Ignore for non-authorized phones (normal customers)
        }
        console.log(`📦 [InventoryWA] Preparando resumen (${direction}) de ${authorized.user_name} (${dbPhone}): ${entries.length} ítems`);

        if (entries.length === 0) {
            const example = isReturnToBodega
                ? '*vitrina a bodega ambrosia 60 3 aurora 5 banano 3*'
                : '*movimiento bodega a vitrina ambrosia 60 3 aurora 5 banano 3*';
            await whatsappFactory.sendText(
                dbPhone,
                `⚠️ Indica los productos y cantidades. Ejemplo:\n${example}`
            );
            return { handled: true };
        }

        const { rows: products } = await pool.query(
            `SELECT product_id, product_name, sku, bodega_qty FROM inventory_bodega`
        );

        const validItems = [];
        const previewLines = [];
        const errors = [];

        for (const entry of entries) {
            if (!entry.quantity || entry.quantity <= 0) {
                errors.push(`• *${entry.query}*: falta cantidad válida`);
                continue;
            }

            let bestProd = null;
            let bestScore = 0;
            for (const p of products) {
                const sc = scoreProductMatch(entry.query, p.product_name);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestProd = p;
                }
            }

            if (!bestProd || bestScore < 0.6) {
                errors.push(`• *${entry.query}* (${entry.quantity}): producto no encontrado`);
                continue;
            }

            const pid = Number(bestProd.product_id);
            const qty = Math.round(entry.quantity * 100) / 100;
            const bodegaBefore = Math.round(Number(bestProd.bodega_qty ?? 0) * 100) / 100;

            if (!isReturnToBodega && qty > bodegaBefore) {
                errors.push(`• *${bestProd.product_name}*: stock insuficiente en bodega (hay ${bodegaBefore}, pediste ${qty})`);
                continue;
            }

            const bodegaAfter = isReturnToBodega
                ? Math.round((bodegaBefore + qty) * 100) / 100
                : Math.round((bodegaBefore - qty) * 100) / 100;
            validItems.push({
                product_id: pid,
                product_name: bestProd.product_name,
                sku: bestProd.sku || '',
                quantity: qty,
                bodega_before: bodegaBefore
            });
            previewLines.push(`• *${bestProd.product_name}*: ${isReturnToBodega ? '+' : '-'}${qty} (Bodega: ${bodegaBefore} → ${bodegaAfter})`);
        }

        const lines = [];
        if (validItems.length > 0) {
            await ensureWhatsappPendingTable();
            await pool.query(
                `INSERT INTO inventory_whatsapp_pending (phone, user_id, user_name, items, action_type, meta, expires_at)
                 VALUES ($1, $2, $3, $4::jsonb, $5, NULL, NOW() + INTERVAL '10 minutes')
                 ON CONFLICT (phone) DO UPDATE SET
                    user_id = EXCLUDED.user_id,
                    user_name = EXCLUDED.user_name,
                    items = EXCLUDED.items,
                    action_type = EXCLUDED.action_type,
                    meta = NULL,
                    expires_at = EXCLUDED.expires_at,
                    created_at = NOW()`,
                [dbPhone, authorized.user_id, authorized.user_name, JSON.stringify(validItems), direction]
            );
            const dirLabel = isReturnToBodega ? 'Vitrina → Bodega' : 'Bodega → Vitrina';
            lines.push(`📋 *Resumen de movimiento ${dirLabel}* (${authorized.user_name}):\n${previewLines.join('\n')}`);
        }
        if (errors.length > 0) {
            lines.push(`⚠️ *No se pudieron procesar:*\n${errors.join('\n')}`);
        }
        if (validItems.length > 0) {
            const promptText = lines.join('\n\n');
            if (promptText.length <= 1000 && typeof whatsappFactory.sendButtons === 'function') {
                await whatsappFactory.sendButtons(dbPhone, promptText, [
                    { id: 'inv_confirm', title: '✅ Confirmar' },
                    { id: 'inv_cancel', title: '❌ Cancelar' }
                ]);
            } else {
                lines.push('Responde *CONFIRMAR* (o *SI*) para aplicar el movimiento, o *CANCELAR* para descartarlo.');
                await whatsappFactory.sendText(dbPhone, lines.join('\n\n'));
            }
        } else {
            await whatsappFactory.sendText(dbPhone, lines.join('\n\n'));
        }
        return { handled: true, pending: validItems.length > 0, pendingCount: validItems.length, errorCount: errors.length };
    } catch (err) {
        console.error('❌ [InventoryWA] Error handling movement command:', err.message);
        return { handled: false };
    }
}

module.exports = {
    ensureWhatsappAuthTable,
    parseMovementCommand,
    scoreProductMatch,
    tryHandleMovementCommand
};
