import React, { useState, useEffect, useMemo } from 'react';
import {
    Package, RefreshCw, ArrowRightLeft, PlusCircle, ClipboardCheck,
    History, AlertTriangle, CheckCircle2, Search, SlidersHorizontal,
    Eye, X
} from 'lucide-react';
import apiFetch from '../../utils/api';
import { hasPermission } from '../../utils/permissions';

const MOVEMENT_LABELS = {
    inicializacion: { label: 'Inicialización', bg: '#eff6ff', color: '#1d4ed8' },
    traspaso_vitrina: { label: 'Bodega → Vitrina', bg: '#ecfdf5', color: '#047857' },
    entrada_bodega: { label: 'Entrada a Bodega', bg: '#f0fdf4', color: '#15803d' },
    devolucion_bodega: { label: 'Vitrina → Bodega', bg: '#fefce8', color: '#a16207' },
    ajuste_bodega: { label: 'Ajuste Bodega', bg: '#f3f4f6', color: '#374151' }
};

    const formatDate = (iso) => {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleString('es-CO', {
            dateStyle: 'short',
            timeStyle: 'short'
        });
    } catch {
        return iso;
    }
};

const handleGridKeyDown = (e, rowIdx, colIdx, isNumeric = true) => {
    const { key } = e;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(key)) return;

    const table = e.currentTarget.closest('table');
    if (!table) return;

    let nextRow = rowIdx;
    let nextCol = colIdx;

    if (key === 'ArrowDown' || key === 'Enter') {
        nextRow = rowIdx + 1;
    } else if (key === 'ArrowUp') {
        nextRow = rowIdx - 1;
    } else if (key === 'ArrowRight') {
        const atEnd = e.currentTarget.selectionStart === e.currentTarget.value.length &&
            e.currentTarget.selectionEnd === e.currentTarget.value.length;
        if (!isNumeric && !atEnd && e.currentTarget.selectionStart !== e.currentTarget.selectionEnd) return;
        if (!isNumeric && !atEnd) return;
        nextCol = colIdx + 1;
    } else if (key === 'ArrowLeft') {
        const atStart = e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0;
        if (!isNumeric && !atStart) return;
        nextCol = colIdx - 1;
    }

    const target = table.querySelector(`[data-grid-row="${nextRow}"][data-grid-col="${nextCol}"]`);
    if (target) {
        e.preventDefault();
        target.focus();
        target.select?.();
    }
};

const InventoryDashboard = ({ isMobile, user, onPendingUpdated }) => {
    const canManageBodega = hasPermission(user, 'inventory_bodega');
    const [subTab, setSubTab] = useState(canManageBodega ? 'overview' : 'relevo'); // overview | relevo | init | movements
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [needsCredentials, setNeedsCredentials] = useState(false);

    const [locationName, setLocationName] = useState('');
    const [locationId, setLocationId] = useState(null);
    const [summary, setSummary] = useState(null);
    const [items, setItems] = useState([]);

    const [search, setSearch] = useState('');
    const [filterMode, setFilterMode] = useState('with_stock'); // all | with_stock | uninitialized | negative

    // Move modal
    const [moveModal, setMoveModal] = useState(null); // { item, movement_type }
    const [moveQty, setMoveQty] = useState('1');
    const [moveNote, setMoveNote] = useState('');
    const [moveSaving, setMoveSaving] = useState(false);
    const [moveError, setMoveError] = useState('');

    // Initialize state: product_id -> { bodega, vitrina }
    const [initInputs, setInitInputs] = useState({});
    const [initSaving, setInitSaving] = useState(false);
    const [initMsg, setInitMsg] = useState(null);
    const [pasteOpen, setPasteOpen] = useState(false);
    const [pasteText, setPasteText] = useState('');

    // Relevo state
    const [shiftCounts, setShiftCounts] = useState({}); // product_id -> string
    const [shiftItemNotes, setShiftItemNotes] = useState({}); // product_id -> string
    const [shiftIncomingUserId, setShiftIncomingUserId] = useState('');
    const [pendingForMe, setPendingForMe] = useState([]);
    const [acceptingId, setAcceptingId] = useState(null);
    const [acceptNote, setAcceptNote] = useState('');
    const [incomingItemNotes, setIncomingItemNotes] = useState({});
    const [shiftNotes, setShiftNotes] = useState('');
    const [shiftOnlyWithStock, setShiftOnlyWithStock] = useState(true);
    const [shiftSaving, setShiftSaving] = useState(false);
    const [shiftResult, setShiftResult] = useState(null);
    const [shiftsHistory, setShiftsHistory] = useState([]);
    const [latestShift, setLatestShift] = useState(null);
    const [selectedShiftDetail, setSelectedShiftDetail] = useState(null);
    const [sedeUsers, setSedeUsers] = useState([]);

    // Movements history
    const [movements, setMovements] = useState([]);
    const [movementsLoading, setMovementsLoading] = useState(false);

    // Consumo interno state
    const [consumptions, setConsumptions] = useState([]);
    const [consProductId, setConsProductId] = useState('');
    const [consQty, setConsQty] = useState('1');
    const [consNote, setConsNote] = useState('');
    const [consSaving, setConsSaving] = useState(false);
    const [consActionId, setConsActionId] = useState(null);
    const [consFeedback, setConsFeedback] = useState(null);

    // WhatsApp auth config state
    const [waAuthList, setWaAuthList] = useState([]);
    const [waAuthUserId, setWaAuthUserId] = useState('');
    const [waAuthPhone, setWaAuthPhone] = useState('');
    const [waAuthSaving, setWaAuthSaving] = useState(false);
    const [waAuthMsg, setWaAuthMsg] = useState(null);

    const loadInventory = async () => {
        setLoading(true);
        setError('');
        setNeedsCredentials(false);
        try {
            const res = await apiFetch('/api/inventory');
            const data = await res.json();
            if (!res.ok) {
                if (data?.needs_credentials) setNeedsCredentials(true);
                throw new Error(data?.error || 'Error cargando inventario');
            }
            setLocationId(data.location_id || null);
            setLocationName(data.location_name || '');
            setSummary(data.summary || null);
            setItems(Array.isArray(data.items) ? data.items : []);

            try {
                const shRes = await apiFetch('/api/inventory/shifts?limit=1');
                const shData = await shRes.json();
                if (shRes.ok) setLatestShift(shData.items?.[0] || null);
            } catch (_) {}

            // Pre-fill init inputs for uninitialized or existing items
            setInitInputs((prev) => {
                const next = { ...prev };
                for (const it of data.items || []) {
                    if (!next[it.product_id]) {
                        next[it.product_id] = {
                            bodega: String(it.bodega_qty ?? 0),
                            vitrina: String(Math.max(0, it.vitrina_esperada ?? 0))
                        };
                    }
                }
                return next;
            });

            setShiftCounts((prev) => {
                const next = { ...prev };
                for (const it of data.items || []) {
                    if (next[it.product_id] === undefined) {
                        next[it.product_id] = String(it.vitrina_esperada ?? 0);
                    }
                }
                return next;
            });

            setShiftItemNotes((prev) => {
                const next = { ...prev };
                for (const it of data.items || []) {
                    if (String(next[it.product_id] || '').startsWith('Pendiente autorización de consumo interno')) {
                        delete next[it.product_id];
                    }
                }
                return next;
            });
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    const loadMovements = async () => {
        setMovementsLoading(true);
        try {
            const res = await apiFetch('/api/inventory/movements?limit=150');
            const data = await res.json();
            if (res.ok) setMovements(data.items || []);
        } catch (_) {}
        finally {
            setMovementsLoading(false);
        }
    };

    const loadShifts = async () => {
        try {
            const res = await apiFetch('/api/inventory/shifts?limit=50');
            const data = await res.json();
            if (res.ok) setShiftsHistory(data.items || []);
        } catch (_) {}
    };

    const loadConsumptions = async () => {
        try {
            const res = await apiFetch('/api/inventory/consumptions');
            const data = await res.json();
            if (res.ok) setConsumptions(data.items || []);
        } catch (_) {}
    };

    const handleRegisterConsumption = async (e) => {
        e.preventDefault();
        const prod = items.find((x) => String(x.product_id) === String(consProductId));
        if (!prod) return;
        setConsSaving(true);
        setConsFeedback(null);
        try {
            const res = await apiFetch('/api/inventory/consumptions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    product_id: prod.product_id,
                    product_name: prod.name,
                    sku: prod.sku,
                    quantity: Number(consQty),
                    note: consNote
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error registrando consumo interno');
            setConsProductId('');
            setConsQty('1');
            setConsNote('');
            setConsFeedback({ type: 'success', text: `Consumo interno registrado (${prod.name} x${consQty}). Pendiente por descontar en Lizto.` });
            const newEsperada = Math.max(0, Math.round((prod.vitrina_esperada - Number(consQty)) * 100) / 100);
            setShiftCounts((prev) => ({ ...prev, [prod.product_id]: String(newEsperada) }));
            await loadConsumptions();
            await loadInventory();
        } catch (err) {
            setConsFeedback({ type: 'error', text: err.message });
        } finally {
            setConsSaving(false);
        }
    };

    const approvingIdsRef = React.useRef(new Set());

    const handleApproveConsumption = async (id) => {
        if (approvingIdsRef.current.has(id)) return;
        approvingIdsRef.current.add(id);
        setConsActionId(id);
        setConsFeedback(null);
        try {
            const res = await apiFetch(`/api/inventory/consumptions/${id}/approve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ location_id: locationId })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error descontando en Lizto');
            setConsFeedback({ type: 'success', text: 'Consumo descontado en Lizto (Uso Interno) correctamente.' });
            const approvedCons = consumptions.find((c) => c.id === id);
            if (approvedCons) {
                setShiftItemNotes((prev) => {
                    const next = { ...prev };
                    if (String(next[approvedCons.product_id] || '').startsWith('Pendiente autorización de consumo interno')) {
                        delete next[approvedCons.product_id];
                    }
                    return next;
                });
            }
            await loadConsumptions();
            await loadInventory();
        } catch (err) {
            setConsFeedback({ type: 'error', text: err.message });
        } finally {
            approvingIdsRef.current.delete(id);
            setConsActionId(null);
        }
    };

    const handleRejectConsumption = async (id) => {
        setConsActionId(id);
        setConsFeedback(null);
        try {
            const res = await apiFetch(`/api/inventory/consumptions/${id}/reject`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({})
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error rechazando consumo');
            setConsFeedback({ type: 'success', text: 'Consumo interno rechazado y devuelto a vitrina esperada.' });
            const rejectedCons = consumptions.find((c) => c.id === id);
            if (rejectedCons) {
                setShiftItemNotes((prev) => {
                    const next = { ...prev };
                    if (String(next[rejectedCons.product_id] || '').startsWith('Pendiente autorización de consumo interno')) {
                        delete next[rejectedCons.product_id];
                    }
                    return next;
                });
            }
            await loadConsumptions();
            await loadInventory();
        } catch (err) {
            setConsFeedback({ type: 'error', text: err.message });
        } finally {
            setConsActionId(null);
        }
    };

    const loadPendingForMe = async () => {
        try {
            const res = await apiFetch('/api/inventory/shifts/pending-for-me');
            const data = await res.json();
            if (res.ok) setPendingForMe(data.items || []);
        } catch (_) {}
    };

    const handleAcceptShift = async (shiftId, withObservations = false) => {
        const hasAnyItemNote = Object.values(incomingItemNotes || {}).some((v) => String(v || '').trim().length > 0);
        if (withObservations && !acceptNote.trim() && !hasAnyItemNote) {
            alert('Por favor escribe una nota general o en algún producto explicando qué no recibiste conforme.');
            return;
        }
        setAcceptingId(shiftId);
        try {
            const res = await apiFetch(`/api/inventory/shifts/${shiftId}/accept`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    acceptance_note: acceptNote,
                    with_observations: withObservations,
                    item_notes: incomingItemNotes
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error confirmando recepción');
            setAcceptNote('');
            setIncomingItemNotes({});
            await loadPendingForMe();
            await loadShifts();
            if (selectedShiftDetail?.shift?.id === shiftId) {
                setSelectedShiftDetail((prev) => prev ? {
                    ...prev,
                    shift: data.shift,
                    items: Array.isArray(data.items) ? data.items : prev.items
                } : null);
            }
            onPendingUpdated?.();
        } catch (err) {
            alert(err.message);
        } finally {
            setAcceptingId(null);
        }
    };

    useEffect(() => {
        loadInventory();
        loadPendingForMe();
        loadConsumptions();
        apiFetch('/api/inventory/users')
            .then((r) => r.json())
            .then((d) => {
                if (Array.isArray(d?.users)) setSedeUsers(d.users);
            })
            .catch(() => {});
    }, []);

    const loadWaAuth = async () => {
        if (!canManageBodega) return;
        try {
            const res = await apiFetch('/api/inventory/whatsapp-auth');
            const data = await res.json();
            if (res.ok) setWaAuthList(data.items || []);
        } catch (_) {}
    };

    const handleAddWaAuth = async (e) => {
        e.preventDefault();
        const u = sedeUsers.find((x) => String(x.id) === String(waAuthUserId));
        if (!u || !waAuthPhone.trim()) return;
        setWaAuthSaving(true);
        setWaAuthMsg(null);
        try {
            const res = await apiFetch('/api/inventory/whatsapp-auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    user_id: String(u.id),
                    user_name: u.name,
                    phone: waAuthPhone.trim()
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error guardando autorizado');
            setWaAuthUserId('');
            setWaAuthPhone('');
            setWaAuthMsg({ type: 'success', text: `Autorizado ${u.name} (${data.item.phone}) para mover Bodega → Vitrina por WhatsApp.` });
            await loadWaAuth();
        } catch (err) {
            setWaAuthMsg({ type: 'error', text: err.message });
        } finally {
            setWaAuthSaving(false);
        }
    };

    const handleDeleteWaAuth = async (id) => {
        try {
            const res = await apiFetch(`/api/inventory/whatsapp-auth/${id}`, { method: 'DELETE' });
            if (res.ok) await loadWaAuth();
        } catch (_) {}
    };

    useEffect(() => {
        if (subTab === 'movements') loadMovements();
        if (subTab === 'relevo') loadShifts();
        if (subTab === 'consumo') loadConsumptions();
        if (subTab === 'config') loadWaAuth();
    }, [subTab]);

    const filteredItems = useMemo(() => {
        const q = search.trim().toLowerCase();
        return items.filter((it) => {
            if (q) {
                const matchName = it.name.toLowerCase().includes(q);
                const matchSku = (it.sku || '').toLowerCase().includes(q);
                if (!matchName && !matchSku) return false;
            }
            if (filterMode === 'with_stock') {
                return it.total_lizto !== 0 || it.bodega_qty !== 0;
            }
            if (filterMode === 'uninitialized') {
                return !it.initialized;
            }
            if (filterMode === 'negative') {
                return it.vitrina_esperada < 0;
            }
            if (filterMode === 'low_vitrina') {
                return it.vitrina_esperada <= 2 && it.bodega_qty > 0;
            }
            return true;
        });
    }, [items, search, filterMode]);

    const lowVitrinaCount = useMemo(
        () => items.filter((it) => it.vitrina_esperada <= 2 && it.bodega_qty > 0).length,
        [items]
    );
    const uninitializedWithStockCount = useMemo(
        () => items.filter((it) => !it.initialized && it.total_lizto !== 0).length,
        [items]
    );

    const shiftVisibleItems = useMemo(() => {
        const q = search.trim().toLowerCase();
        return items.filter((it) => {
            if (q) {
                const matchName = it.name.toLowerCase().includes(q);
                const matchSku = (it.sku || '').toLowerCase().includes(q);
                if (!matchName && !matchSku) return false;
            }
            if (shiftOnlyWithStock) {
                return it.total_lizto !== 0 || it.bodega_qty !== 0 || it.vitrina_esperada !== 0;
            }
            return true;
        });
    }, [items, search, shiftOnlyWithStock]);

    const openMoveModal = (item, movementType) => {
        setMoveModal({ item, movement_type: movementType });
        setMoveQty(movementType === 'ajuste_bodega' ? String(item.bodega_qty) : '1');
        setMoveNote('');
        setMoveError('');
    };

    const handleSubmitMove = async (e) => {
        e.preventDefault();
        if (!moveModal) return;
        setMoveSaving(true);
        setMoveError('');
        try {
            const res = await apiFetch('/api/inventory/move', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    product_id: moveModal.item.product_id,
                    product_name: moveModal.item.name,
                    sku: moveModal.item.sku,
                    movement_type: moveModal.movement_type,
                    quantity: Number(moveQty),
                    total_lizto: moveModal.item.total_lizto,
                    note: moveNote
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error guardando movimiento');
            setMoveModal(null);
            await loadInventory();
        } catch (err) {
            setMoveError(err.message);
        } finally {
            setMoveSaving(false);
        }
    };

    const handleSaveInitialization = async () => {
        setInitSaving(true);
        setInitMsg(null);
        try {
            const payloadItems = filteredItems.map((it) => {
                const inp = initInputs[it.product_id] || { bodega: '0', vitrina: '0' };
                return {
                    product_id: it.product_id,
                    product_name: it.name,
                    sku: it.sku,
                    bodega_qty: Number(inp.bodega || 0),
                    vitrina_qty: Number(inp.vitrina || 0),
                    total_lizto: it.total_lizto
                };
            });

            const res = await apiFetch('/api/inventory/initialize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ items: payloadItems })
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data?.error || 'Error en inicialización');
            }
            setInitMsg({ type: 'success', text: `Se inicializaron ${data.count} productos correctamente.` });
            await loadInventory();
        } catch (err) {
            setInitMsg({ type: 'error', text: err.message });
        } finally {
            setInitSaving(false);
        }
    };

    const handleApplyExcelPaste = () => {
        const normName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const byNorm = new Map(items.map((it) => [normName(it.name), it]));
        const nextInputs = { ...initInputs };
        let matchedCount = 0;
        const unmatchedNames = [];

        for (const rawLine of pasteText.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const cols = line.split('\t');
            if (cols.length < 2) continue;
            const name = cols[0].trim();
            if (normName(name) === 'productos' || normName(name) === 'producto') continue;
            const bod = Number(cols[1] || 0);
            if (Number.isNaN(bod)) continue;
            const found = byNorm.get(normName(name));
            if (!found) {
                unmatchedNames.push(name);
                continue;
            }
            const vit = cols[2] !== undefined && cols[2] !== '' ? Number(cols[2]) : Math.max(0, Math.round((found.total_lizto - bod) * 100) / 100);
            nextInputs[found.product_id] = {
                bodega: String(bod),
                vitrina: String(Number.isNaN(vit) ? 0 : vit)
            };
            matchedCount += 1;
        }

        setInitInputs(nextInputs);
        setPasteOpen(false);
        setPasteText('');
        setInitMsg({
            type: unmatchedNames.length > 0 ? 'error' : 'success',
            text: `Se cargaron ${matchedCount} productos desde Excel.${unmatchedNames.length > 0 ? ` No encontrados en Lizto (${unmatchedNames.length}): ${unmatchedNames.join(', ')}` : ''}`
        });
    };

    const handleSaveShift = async () => {
        if (!shiftIncomingUserId) {
            setShiftResult({ error: 'Debes seleccionar la administradora siguiente (quien recibe el turno).' });
            return;
        }
        const missingNotes = shiftVisibleItems.filter((it) => {
            const contada = Number(shiftCounts[it.product_id] ?? it.vitrina_esperada ?? 0);
            const diff = Math.round((contada - it.vitrina_esperada) * 100) / 100;
            const hasMismatch = Math.abs(diff) >= 0.01;
            const effectiveNote = String(shiftItemNotes[it.product_id] || '').trim() || (it.consumo_pendiente > 0 ? `Pendiente autorización de consumo interno (-${it.consumo_pendiente})` : '');
            return hasMismatch && !effectiveNote;
        });
        if (missingNotes.length > 0) {
            setShiftResult({
                error: `La nota es obligatoria en los productos con descuadre: ${missingNotes.slice(0, 4).map((x) => x.name).join(', ')}${missingNotes.length > 4 ? ` (+${missingNotes.length - 4} más)` : ''}.`
            });
            return;
        }

        setShiftSaving(true);
        setShiftResult(null);
        try {
            const payloadItems = shiftVisibleItems.map((it) => ({
                product_id: it.product_id,
                product_name: it.name,
                sku: it.sku,
                lizto_total: it.total_lizto,
                bodega_crm: it.bodega_qty,
                vitrina_esperada: it.vitrina_esperada,
                vitrina_contada: Number(shiftCounts[it.product_id] ?? it.vitrina_esperada ?? 0),
                note: String(shiftItemNotes[it.product_id] || '').trim() || (it.consumo_pendiente > 0 ? `Pendiente autorización de consumo interno (-${it.consumo_pendiente})` : '')
            }));

            const selectedIncoming = sedeUsers.find((u) => String(u.id) === String(shiftIncomingUserId));
            const res = await apiFetch('/api/inventory/shifts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    location_id: locationId,
                    location_name: locationName,
                    incoming_user_id: selectedIncoming ? String(selectedIncoming.id) : null,
                    incoming_user_name: selectedIncoming ? selectedIncoming.name : null,
                    notes: shiftNotes,
                    items: payloadItems
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Error registrando relevo');
            setShiftResult(data.shift);
            setShiftIncomingUserId('');
            setShiftNotes('');
            setShiftItemNotes({});
            await loadShifts();
            await loadPendingForMe();
            onPendingUpdated?.();
        } catch (err) {
            setShiftResult({ error: err.message });
        } finally {
            setShiftSaving(false);
        }
    };

    const openShiftDetail = async (shiftId) => {
        try {
            const res = await apiFetch(`/api/inventory/shifts/${shiftId}`);
            const data = await res.json();
            if (res.ok) {
                setIncomingItemNotes({});
                setSelectedShiftDetail(data);
            }
        } catch (_) {}
    };

    const tabButtonStyle = (active) => ({
        padding: '8px 14px',
        borderRadius: '8px',
        border: active ? '1px solid #059669' : '1px solid #e5e7eb',
        backgroundColor: active ? '#ecfdf5' : '#ffffff',
        color: active ? '#047857' : '#4b5563',
        fontWeight: active ? 700 : 500,
        fontSize: '0.875rem',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: '6px'
    });

    return (
        <div style={{
            flex: 1,
            height: '100%',
            overflowY: 'auto',
            backgroundColor: '#f8fafc',
            padding: isMobile ? '16px 12px 80px 12px' : '24px 32px'
        }}>
            {/* Header */}
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '20px' }}>
                <div>
                    <h1 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <Package size={26} color="#059669" />
                        Inventario Bodega &amp; Vitrina
                    </h1>
                    <p style={{ margin: '4px 0 0 0', fontSize: '0.875rem', color: '#64748b' }}>
                        {locationName ? `Sede Lizto: ${locationName}` : 'Sincronizado en tiempo real con Lizto'}
                    </p>
                </div>

                <button
                    onClick={loadInventory}
                    disabled={loading}
                    style={{
                        padding: '9px 16px',
                        borderRadius: '8px',
                        border: 'none',
                        backgroundColor: '#059669',
                        color: 'white',
                        fontWeight: 600,
                        cursor: loading ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        opacity: loading ? 0.7 : 1
                    }}
                >
                    <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                    {loading ? 'Sincronizando...' : 'Sincronizar Lizto'}
                </button>
            </div>

            {error && (
                <div style={{
                    padding: '14px 16px',
                    borderRadius: '10px',
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#991b1b',
                    marginBottom: '16px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px'
                }}>
                    <AlertTriangle size={20} />
                    <div>
                        <div style={{ fontWeight: 700 }}>{error}</div>
                        {needsCredentials && (
                            <div style={{ fontSize: '0.85rem', marginTop: '4px' }}>
                                Ve a <strong>Reportes Lizto</strong> y conecta la cuenta de Lizto de esta sede primero.
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Alerta de Relevo Pendiente para la usuaria logueada */}
            {pendingForMe.length > 0 && (
                <div style={{
                    padding: '14px 16px',
                    borderRadius: '12px',
                    backgroundColor: '#fffbeb',
                    border: '2px solid #f59e0b',
                    marginBottom: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px'
                }}>
                    {pendingForMe.map((psh) => (
                        <div key={psh.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                            <div>
                                <div style={{ fontWeight: 800, color: '#92400e', fontSize: '0.95rem' }}>
                                    Relevo #{psh.id} pendiente por confirmar — Entregó: {psh.user_name} ({formatDate(psh.created_at)})
                                </div>
                                <div style={{ fontSize: '0.82rem', color: '#b45309', marginTop: '2px' }}>
                                    {psh.status === 'con_descuadre'
                                        ? `⚠️ Reportado CON DESCUADRE (${psh.mismatched_products} producto(s)). Revisa el detalle antes de confirmar.`
                                        : 'Por favor revisa el inventario y confirma si recibiste todo de acuerdo.'}
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                                <button
                                    type="button"
                                    onClick={() => openShiftDetail(psh.id)}
                                    style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid #d97706', backgroundColor: 'white', color: '#b45309', fontWeight: 700, cursor: 'pointer' }}
                                >
                                    Ver inventario entregado
                                </button>
                                <button
                                    type="button"
                                    disabled={acceptingId === psh.id}
                                    onClick={() => handleAcceptShift(psh.id, false)}
                                    style={{ padding: '8px 14px', borderRadius: '8px', border: 'none', backgroundColor: '#059669', color: 'white', fontWeight: 700, cursor: 'pointer' }}
                                >
                                    {acceptingId === psh.id ? 'Confirmando...' : 'Recibí todo de acuerdo'}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Alertas Positivas / Negativas */}
            {summary && canManageBodega && (
                <div style={{
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : 'repeat(4, 1fr)',
                    gap: '10px',
                    marginBottom: '16px'
                }}>
                    {/* 1. Vitrina negativa / Descuadre Bodega vs Lizto */}
                    <button
                        type="button"
                        onClick={() => { setSubTab('overview'); setFilterMode(summary.negative_vitrina_count > 0 ? 'negative' : 'with_stock'); }}
                        style={{
                            textAlign: 'left',
                            cursor: 'pointer',
                            padding: '12px 14px',
                            borderRadius: '10px',
                            backgroundColor: summary.negative_vitrina_count > 0 ? '#fef2f2' : '#ecfdf5',
                            border: `1px solid ${summary.negative_vitrina_count > 0 ? '#fca5a5' : '#a7f3d0'}`,
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px'
                        }}
                    >
                        {summary.negative_vitrina_count > 0
                            ? <AlertTriangle size={20} color="#dc2626" />
                            : <CheckCircle2 size={20} color="#059669" />}
                        <div>
                            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: summary.negative_vitrina_count > 0 ? '#991b1b' : '#065f46' }}>
                                {summary.negative_vitrina_count > 0
                                    ? `${summary.negative_vitrina_count} con vitrina negativa`
                                    : 'Sin descuadres Bodega/Lizto'}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: summary.negative_vitrina_count > 0 ? '#b91c1c' : '#047857' }}>
                                {summary.negative_vitrina_count > 0 ? 'Clic para revisar' : 'Todo cuadra con Lizto'}
                            </div>
                        </div>
                    </button>

                    {/* 2. Por surtir de Bodega a Vitrina */}
                    <button
                        type="button"
                        onClick={() => { setSubTab('overview'); setFilterMode(lowVitrinaCount > 0 ? 'low_vitrina' : 'with_stock'); }}
                        style={{
                            textAlign: 'left',
                            cursor: 'pointer',
                            padding: '12px 14px',
                            borderRadius: '10px',
                            backgroundColor: lowVitrinaCount > 0 ? '#fffbeb' : '#ecfdf5',
                            border: `1px solid ${lowVitrinaCount > 0 ? '#fcd34d' : '#a7f3d0'}`,
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px'
                        }}
                    >
                        {lowVitrinaCount > 0
                            ? <AlertTriangle size={20} color="#d97706" />
                            : <CheckCircle2 size={20} color="#059669" />}
                        <div>
                            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: lowVitrinaCount > 0 ? '#92400e' : '#065f46' }}>
                                {lowVitrinaCount > 0
                                    ? `${lowVitrinaCount} por surtir a Vitrina`
                                    : 'Vitrina abastecida'}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: lowVitrinaCount > 0 ? '#b45309' : '#047857' }}>
                                {lowVitrinaCount > 0 ? 'Vitrina ≤ 2 con stock en bodega' : 'Sin faltantes en exhibición'}
                            </div>
                        </div>
                    </button>

                    {/* 3. Pendientes por inicializar */}
                    <button
                        type="button"
                        onClick={() => { setSubTab(uninitializedWithStockCount > 0 ? 'init' : 'overview'); setFilterMode(uninitializedWithStockCount > 0 ? 'uninitialized' : 'with_stock'); }}
                        style={{
                            textAlign: 'left',
                            cursor: 'pointer',
                            padding: '12px 14px',
                            borderRadius: '10px',
                            backgroundColor: uninitializedWithStockCount > 0 ? '#fef2f2' : '#ecfdf5',
                            border: `1px solid ${uninitializedWithStockCount > 0 ? '#fca5a5' : '#a7f3d0'}`,
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px'
                        }}
                    >
                        {uninitializedWithStockCount > 0
                            ? <AlertTriangle size={20} color="#dc2626" />
                            : <CheckCircle2 size={20} color="#059669" />}
                        <div>
                            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: uninitializedWithStockCount > 0 ? '#991b1b' : '#065f46' }}>
                                {uninitializedWithStockCount > 0
                                    ? `${uninitializedWithStockCount} sin inicializar`
                                    : 'Inventario inicializado'}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: uninitializedWithStockCount > 0 ? '#b91c1c' : '#047857' }}>
                                {uninitializedWithStockCount > 0 ? 'Faltan productos con stock' : 'Todos los activos cargados'}
                            </div>
                        </div>
                    </button>

                    {/* 4. Último Relevo de Turno */}
                    {(() => {
                        const shiftAlert = latestShift?.status === 'con_descuadre' || latestShift?.acceptance_status === 'recibido_con_observacion';
                        return (
                            <button
                                type="button"
                                onClick={() => setSubTab('relevo')}
                                style={{
                                    textAlign: 'left',
                                    cursor: 'pointer',
                                    padding: '12px 14px',
                                    borderRadius: '10px',
                                    backgroundColor: !latestShift ? '#f8fafc' : (shiftAlert ? '#fef2f2' : '#ecfdf5'),
                                    border: `1px solid ${!latestShift ? '#cbd5e1' : (shiftAlert ? '#fca5a5' : '#a7f3d0')}`,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '10px'
                                }}
                            >
                                {shiftAlert
                                    ? <AlertTriangle size={20} color="#dc2626" />
                                    : <CheckCircle2 size={20} color={latestShift ? '#059669' : '#64748b'} />}
                                <div>
                                    <div style={{ fontSize: '0.82rem', fontWeight: 700, color: !latestShift ? '#334155' : (shiftAlert ? '#991b1b' : '#065f46') }}>
                                        {!latestShift
                                            ? 'Sin relevos aún'
                                            : latestShift.acceptance_status === 'recibido_con_observacion'
                                                ? 'Último relevo: No recibió conforme'
                                                : latestShift.status === 'con_descuadre'
                                                    ? `Último relevo: ${latestShift.mismatched_products} descuadre(s)`
                                                    : 'Último relevo: Cuadrado'}
                                    </div>
                                    <div style={{ fontSize: '0.74rem', color: !latestShift ? '#64748b' : (shiftAlert ? '#b91c1c' : '#047857') }}>
                                        {latestShift ? `${latestShift.user_name}` : 'Clic para hacer relevo'}
                                    </div>
                                </div>
                            </button>
                        );
                    })()}
                </div>
            )}

            {/* Sub-tabs */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' }}>
                {canManageBodega && (
                    <button style={tabButtonStyle(subTab === 'overview')} onClick={() => setSubTab('overview')}>
                        <Package size={16} /> Stock Bodega / Vitrina
                    </button>
                )}
                <button style={tabButtonStyle(subTab === 'relevo')} onClick={() => setSubTab('relevo')}>
                    <ClipboardCheck size={16} /> Relevo de Turno (Vitrina)
                </button>
                <button style={tabButtonStyle(subTab === 'consumo')} onClick={() => setSubTab('consumo')}>
                    <PlusCircle size={16} /> Consumo Interno
                    {consumptions.filter((c) => c.status === 'pendiente').length > 0 && (
                        <span style={{ backgroundColor: '#f59e0b', color: 'white', borderRadius: '999px', padding: '1px 7px', fontSize: '0.72rem', fontWeight: 800 }}>
                            {consumptions.filter((c) => c.status === 'pendiente').length}
                        </span>
                    )}
                </button>
                {canManageBodega && (
                    <>
                        <button style={tabButtonStyle(subTab === 'init')} onClick={() => setSubTab('init')}>
                            <SlidersHorizontal size={16} /> Inicialización Día 1
                        </button>
                        <button style={tabButtonStyle(subTab === 'movements')} onClick={() => setSubTab('movements')}>
                            <History size={16} /> Historial Movimientos
                        </button>
                        <button style={tabButtonStyle(subTab === 'config')} onClick={() => setSubTab('config')}>
                            <SlidersHorizontal size={16} /> Configuración WhatsApp
                        </button>
                    </>
                )}
            </div>

            {/* Search bar (for overview, relevo, init) */}
            {subTab !== 'movements' && subTab !== 'consumo' && subTab !== 'config' && (
                <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '10px',
                    alignItems: 'center',
                    marginBottom: '14px',
                    backgroundColor: 'white',
                    padding: '12px',
                    borderRadius: '10px',
                    border: '1px solid #e2e8f0'
                }}>
                    <div style={{ position: 'relative', flex: '1 1 240px' }}>
                        <Search size={16} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                        <input
                            type="text"
                            placeholder="Buscar producto por nombre o SKU..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '8px 10px 8px 34px',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                fontSize: '0.875rem',
                                boxSizing: 'border-box'
                            }}
                        />
                    </div>

                    {subTab !== 'relevo' ? (
                        <select
                            value={filterMode}
                            onChange={(e) => setFilterMode(e.target.value)}
                            style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.875rem', backgroundColor: 'white' }}
                        >
                            <option value="with_stock">Solo con stock</option>
                            <option value="low_vitrina">Por surtir (Vitrina ≤ 2)</option>
                            <option value="all">Todos ({items.length})</option>
                            <option value="uninitialized">Sin inicializar</option>
                            <option value="negative">Con vitrina negativa</option>
                        </select>
                    ) : (
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', color: '#334155', cursor: 'pointer' }}>
                            <input
                                type="checkbox"
                                checked={shiftOnlyWithStock}
                                onChange={(e) => setShiftOnlyWithStock(e.target.checked)}
                            />
                            Solo productos con stock
                        </label>
                    )}
                </div>
            )}

            {/* TAB 1: OVERVIEW */}
            {subTab === 'overview' && (
                <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                        <thead>
                            <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                <th style={{ padding: '12px 14px' }}>Producto</th>
                                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Total Lizto</th>
                                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Bodega</th>
                                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Vitrina</th>
                                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Acciones</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredItems.map((it) => {
                                const isNeg = it.vitrina_esperada < 0;
                                return (
                                    <tr key={it.product_id} style={{ borderBottom: '1px solid #f1f5f9', backgroundColor: isNeg ? '#fef2f2' : 'white' }}>
                                        <td style={{ padding: '10px 14px' }}>
                                            <div style={{ fontWeight: 600, color: '#0f172a' }}>{it.name}</div>
                                            <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                                                {it.sku ? `SKU: ${it.sku}` : `ID: ${it.product_id}`}
                                                {!it.initialized && (
                                                    <span style={{ marginLeft: '8px', color: '#d97706', fontWeight: 600 }}>• Sin inicializar</span>
                                                )}
                                            </div>
                                        </td>
                                        <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700, color: '#0f172a' }}>
                                            {it.total_lizto}
                                        </td>
                                        <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700, color: '#0369a1' }}>
                                            {it.bodega_qty}
                                        </td>
                                        <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800, color: isNeg ? '#dc2626' : '#047857' }}>
                                            {it.vitrina_esperada}
                                            {it.consumo_pendiente > 0 && (
                                                <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#b45309' }}>
                                                    (-{it.consumo_pendiente} cons. int.)
                                                </div>
                                            )}
                                        </td>
                                        <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                                            <div style={{ display: 'inline-flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                                <button
                                                    onClick={() => openMoveModal(it, 'traspaso_vitrina')}
                                                    disabled={it.bodega_qty <= 0}
                                                    title="Pasar de Bodega a Vitrina"
                                                    style={{
                                                        padding: '5px 10px',
                                                        borderRadius: '6px',
                                                        border: '1px solid #059669',
                                                        backgroundColor: '#ecfdf5',
                                                        color: '#047857',
                                                        fontSize: '0.78rem',
                                                        fontWeight: 600,
                                                        cursor: it.bodega_qty <= 0 ? 'not-allowed' : 'pointer',
                                                        opacity: it.bodega_qty <= 0 ? 0.45 : 1,
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '4px'
                                                    }}
                                                >
                                                    <ArrowRightLeft size={13} /> A Vitrina
                                                </button>
                                                <button
                                                    onClick={() => openMoveModal(it, 'entrada_bodega')}
                                                    title="Ingresar mercancía nueva a Bodega"
                                                    style={{
                                                        padding: '5px 10px',
                                                        borderRadius: '6px',
                                                        border: '1px solid #0284c7',
                                                        backgroundColor: '#f0f9ff',
                                                        color: '#0369a1',
                                                        fontSize: '0.78rem',
                                                        fontWeight: 600,
                                                        cursor: 'pointer',
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '4px'
                                                    }}
                                                >
                                                    <PlusCircle size={13} /> + Bodega
                                                </button>
                                                <button
                                                    onClick={() => openMoveModal(it, 'ajuste_bodega')}
                                                    title="Ajustar stock exacto en Bodega"
                                                    style={{
                                                        padding: '5px 8px',
                                                        borderRadius: '6px',
                                                        border: '1px solid #cbd5e1',
                                                        backgroundColor: 'white',
                                                        color: '#475569',
                                                        fontSize: '0.78rem',
                                                        cursor: 'pointer'
                                                    }}
                                                >
                                                    Ajustar
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                            {filteredItems.length === 0 && !loading && (
                                <tr>
                                    <td colSpan={5} style={{ padding: '28px', textAlign: 'center', color: '#64748b' }}>
                                        No hay productos que coincidan con el filtro.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}

            {/* TAB 2: RELEVO DE TURNO */}
            {subTab === 'relevo' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    <div style={{ backgroundColor: 'white', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '12px', padding: '8px 12px', borderRadius: '8px', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0' }}>
                            <div style={{ fontSize: '0.85rem', color: '#166534' }}>
                                <strong>Administradora que entrega (logueada):</strong> {user?.name || user?.username || 'Usuario actual'}
                            </div>
                            <div style={{ fontSize: '0.78rem', color: '#15803d' }}>
                                A la administradora siguiente le llegará una alerta para confirmar que recibió bien.
                            </div>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr auto', gap: '12px', alignItems: 'end', marginBottom: '14px' }}>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>
                                    Administradora siguiente (quien recibe) <span style={{ color: '#dc2626' }}>*</span>
                                </label>
                                <select
                                    value={shiftIncomingUserId}
                                    onChange={(e) => setShiftIncomingUserId(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', backgroundColor: 'white', boxSizing: 'border-box' }}
                                >
                                    <option value="">Seleccionar usuaria de la sede...</option>
                                    {sedeUsers.map((u) => (
                                        <option key={u.id} value={String(u.id)}>
                                            {u.name} ({u.username})
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>
                                    Observaciones del relevo
                                </label>
                                <input
                                    type="text"
                                    placeholder="Novedades, productos dañados, consumo interno..."
                                    value={shiftNotes}
                                    onChange={(e) => setShiftNotes(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                                />
                            </div>
                            <button
                                onClick={handleSaveShift}
                                disabled={shiftSaving || shiftVisibleItems.length === 0}
                                style={{
                                    padding: '10px 18px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    backgroundColor: '#059669',
                                    color: 'white',
                                    fontWeight: 700,
                                    cursor: shiftSaving ? 'not-allowed' : 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '6px'
                                }}
                            >
                                <ClipboardCheck size={17} />
                                {shiftSaving ? 'Guardando...' : 'Guardar Relevo de Turno'}
                            </button>
                        </div>

                        {shiftResult && (
                            <div style={{
                                padding: '12px 14px',
                                borderRadius: '8px',
                                marginBottom: '14px',
                                backgroundColor: shiftResult.error || shiftResult.status === 'con_descuadre' ? '#fef2f2' : '#ecfdf5',
                                border: `1px solid ${shiftResult.error || shiftResult.status === 'con_descuadre' ? '#fca5a5' : '#6ee7b7'}`,
                                color: shiftResult.error || shiftResult.status === 'con_descuadre' ? '#991b1b' : '#065f46',
                                fontWeight: 600
                            }}>
                                {shiftResult.error
                                    ? shiftResult.error
                                    : shiftResult.status === 'con_descuadre'
                                        ? `Relevo guardado CON DESCUADRE por ${shiftResult.user_name}: ${shiftResult.mismatched_products} producto(s) con diferencia (total: ${shiftResult.total_diff_units}).`
                                        : `Relevo guardado CUADRADO por ${shiftResult.user_name}. Todos los productos coinciden.`}
                            </div>
                        )}

                        <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                                <thead>
                                    <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                        <th style={{ padding: '10px 12px' }}>Producto</th>
                                        <th style={{ padding: '10px 12px', textAlign: 'right' }}>Bodega</th>
                                        <th style={{ padding: '10px 12px', textAlign: 'right' }}>Vitrina Esperada</th>
                                        <th style={{
                                            padding: '10px 12px',
                                            textAlign: 'right',
                                            width: '120px',
                                            backgroundColor: '#e0e7ff',
                                            color: '#312e81',
                                            fontWeight: 800,
                                            borderLeft: '2px solid #a5b4fc',
                                            borderRight: '2px solid #a5b4fc'
                                        }}>
                                            Vitrina Contada
                                        </th>
                                        <th style={{ padding: '10px 12px', textAlign: 'right' }}>Total Lizto</th>
                                        <th style={{ padding: '10px 12px', textAlign: 'right' }}>Diferencia</th>
                                        <th style={{ padding: '10px 12px', minWidth: '160px' }}>Notas</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {shiftVisibleItems.map((it, rowIdx) => {
                                        const contada = Number(shiftCounts[it.product_id] ?? it.vitrina_esperada ?? 0);
                                        const diff = Math.round((contada - it.vitrina_esperada) * 100) / 100;
                                        const hasMismatch = Math.abs(diff) >= 0.01;

                                        return (
                                            <tr
                                                key={it.product_id}
                                                style={{
                                                    borderBottom: '1px solid #f1f5f9',
                                                    backgroundColor: hasMismatch ? '#fecaca' : 'white',
                                                    borderLeft: hasMismatch ? '4px solid #dc2626' : '4px solid transparent',
                                                    boxShadow: hasMismatch ? 'inset 0 1px 0 #f87171, inset 0 -1px 0 #f87171' : 'none'
                                                }}
                                            >
                                                <td style={{ padding: '9px 12px' }}>
                                                    <div style={{ fontWeight: 600, color: hasMismatch ? '#991b1b' : '#0f172a' }}>{it.name}</div>
                                                    <div style={{ fontSize: '0.75rem', color: '#64748b' }}>{it.sku || `ID: ${it.product_id}`}</div>
                                                </td>
                                                <td style={{ padding: '9px 12px', textAlign: 'right', color: '#0369a1', fontWeight: 600 }}>{it.bodega_qty}</td>
                                                <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700, color: '#047857' }}>
                                                    {it.vitrina_esperada}
                                                    {it.consumo_pendiente > 0 && (
                                                        <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#b45309' }}>
                                                            Cons. interno: -{it.consumo_pendiente}
                                                        </div>
                                                    )}
                                                </td>
                                                <td style={{ padding: '9px 12px', textAlign: 'right' }}>
                                                    <input
                                                        type="text"
                                                        inputMode="decimal"
                                                        data-grid-row={rowIdx}
                                                        data-grid-col={0}
                                                        value={shiftCounts[it.product_id] ?? ''}
                                                        onFocus={(e) => e.target.select()}
                                                        onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 0, true)}
                                                        onChange={(e) => {
                                                            const v = e.target.value;
                                                            if (/^\d*\.?\d*$/.test(v)) {
                                                                setShiftCounts((prev) => ({ ...prev, [it.product_id]: v }));
                                                            }
                                                        }}
                                                        style={{
                                                            width: '90px',
                                                            padding: '6px 8px',
                                                            borderRadius: '6px',
                                                            border: hasMismatch ? '2px solid #dc2626' : '1px solid #cbd5e1',
                                                            textAlign: 'right',
                                                            fontWeight: 700
                                                        }}
                                                    />
                                                </td>
                                                <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 600 }}>{it.total_lizto}</td>
                                                <td style={{
                                                    padding: '9px 12px',
                                                    textAlign: 'right',
                                                    fontWeight: 800,
                                                    color: hasMismatch ? '#dc2626' : '#059669'
                                                }}>
                                                    {hasMismatch ? (diff > 0 ? `+${diff}` : diff) : '0 (OK)'}
                                                </td>
                                                <td style={{ padding: '9px 12px' }}>
                                                    <input
                                                        type="text"
                                                        placeholder={hasMismatch ? 'Nota obligatoria por descuadre...' : 'Nota opcional...'}
                                                        data-grid-row={rowIdx}
                                                        data-grid-col={1}
                                                        value={shiftItemNotes[it.product_id] ?? ''}
                                                        onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 1, false)}
                                                        onChange={(e) => setShiftItemNotes((prev) => ({ ...prev, [it.product_id]: e.target.value }))}
                                                        style={{
                                                            width: '100%',
                                                            padding: '6px 8px',
                                                            borderRadius: '6px',
                                                            border: hasMismatch && !String(shiftItemNotes[it.product_id] || '').trim() ? '2px solid #dc2626' : '1px solid #cbd5e1',
                                                            fontSize: '0.8rem',
                                                            boxSizing: 'border-box'
                                                        }}
                                                    />
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* Historial de Relevos */}
                    <div style={{ backgroundColor: 'white', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                        <h3 style={{ margin: '0 0 12px 0', fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                            Historial de Relevos (Auditoría)
                        </h3>
                        <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                                <thead>
                                    <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                        <th style={{ padding: '8px 12px' }}>Fecha</th>
                                        <th style={{ padding: '8px 12px' }}>Entrega</th>
                                        <th style={{ padding: '8px 12px' }}>Recibe</th>
                                        <th style={{ padding: '8px 12px' }}>Estado</th>
                                        <th style={{ padding: '8px 12px' }}>Recepción</th>
                                        <th style={{ padding: '8px 12px' }}>Pend. Consumo Interno</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Descuadres</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Detalle</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {shiftsHistory.map((sh) => {
                                        const bad = sh.status === 'con_descuadre';
                                        const acc = sh.acceptance_status || 'sin_asignar';
                                        const rejected = acc === 'recibido_con_observacion';
                                        const pendingCons = Boolean(sh.pendiente_consumo_interno);
                                        const rowBg = (bad || rejected)
                                            ? '#fee2e2'
                                            : pendingCons
                                                ? '#fef9c3'
                                                : 'white';
                                        return (
                                            <tr key={sh.id} style={{ borderBottom: '1px solid #f1f5f9', backgroundColor: rowBg }}>
                                                <td style={{ padding: '8px 12px' }}>{formatDate(sh.created_at)}</td>
                                                <td style={{ padding: '8px 12px', fontWeight: 700, color: (bad || rejected) ? '#991b1b' : '#0f172a' }}>{sh.user_name}</td>
                                                <td style={{ padding: '8px 12px', color: '#475569', fontWeight: 600 }}>{sh.incoming_user_name || sh.outgoing_user_name || '—'}</td>
                                                <td style={{ padding: '8px 12px' }}>
                                                    <span style={{
                                                        padding: '3px 8px',
                                                        borderRadius: '999px',
                                                        fontSize: '0.75rem',
                                                        fontWeight: 700,
                                                        backgroundColor: bad ? '#fecaca' : '#d1fae5',
                                                        color: bad ? '#991b1b' : '#065f46'
                                                    }}>
                                                        {bad ? 'CON DESCUADRE' : 'CUADRADO'}
                                                    </span>
                                                </td>
                                                <td style={{ padding: '8px 12px' }}>
                                                    {acc === 'recibido' && (
                                                        <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: '#dcfce7', color: '#166534' }}>
                                                            Recibido OK
                                                        </span>
                                                    )}
                                                    {acc === 'recibido_con_observacion' && (
                                                        <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 800, backgroundColor: '#dc2626', color: 'white' }}>
                                                            NO RECIBIÓ CONFORME
                                                        </span>
                                                    )}
                                                    {acc === 'pendiente' && (
                                                        <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: '#fef9c3', color: '#854d0e' }}>
                                                            Pendiente
                                                        </span>
                                                    )}
                                                    {acc === 'sin_asignar' && <span style={{ color: '#94a3b8' }}>—</span>}
                                                </td>
                                                <td style={{ padding: '8px 12px' }}>
                                                    {pendingCons ? (
                                                        <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 800, backgroundColor: '#f59e0b', color: 'white' }}>
                                                            Sí
                                                        </span>
                                                    ) : (
                                                        <span style={{ fontSize: '0.78rem', color: '#64748b' }}>No</span>
                                                    )}
                                                </td>
                                                <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: bad ? '#dc2626' : '#059669' }}>
                                                    {sh.mismatched_products} prod ({sh.total_diff_units > 0 ? `+${sh.total_diff_units}` : sh.total_diff_units})
                                                </td>
                                                <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                                    <button
                                                        onClick={() => openShiftDetail(sh.id)}
                                                        style={{
                                                            padding: '4px 10px',
                                                            borderRadius: '6px',
                                                            border: '1px solid #cbd5e1',
                                                            backgroundColor: 'white',
                                                            cursor: 'pointer',
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            gap: '4px'
                                                        }}
                                                    >
                                                        <Eye size={14} /> Ver
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                    {shiftsHistory.length === 0 && (
                                        <tr>
                                            <td colSpan={6} style={{ padding: '20px', textAlign: 'center', color: '#64748b' }}>
                                                Aún no hay relevos registrados.
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* TAB 3: INICIALIZACION DIA 1 */}
            {subTab === 'init' && (
                <div style={{ backgroundColor: 'white', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
                        <div>
                            <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                                Inicialización Bodega + Vitrina (Día 1)
                            </h3>
                            <p style={{ margin: '4px 0 0 0', fontSize: '0.83rem', color: '#64748b' }}>
                                Ingresa cuánto hay en Bodega y cuánto en Vitrina. La suma debe coincidir exactamente con el Total de Lizto.
                            </p>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <button
                                onClick={() => setPasteOpen((v) => !v)}
                                style={{
                                    padding: '10px 14px',
                                    borderRadius: '8px',
                                    border: '1px solid #0284c7',
                                    backgroundColor: 'white',
                                    color: '#0284c7',
                                    fontWeight: 700,
                                    cursor: 'pointer'
                                }}
                            >
                                Pegar desde Excel
                            </button>
                            <button
                                onClick={handleSaveInitialization}
                                disabled={initSaving || filteredItems.length === 0}
                                style={{
                                    padding: '10px 18px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    backgroundColor: '#0284c7',
                                    color: 'white',
                                    fontWeight: 700,
                                    cursor: initSaving ? 'not-allowed' : 'pointer'
                                }}
                            >
                                {initSaving ? 'Guardando...' : `Guardar Inicialización (${filteredItems.length})`}
                            </button>
                        </div>
                    </div>

                    {pasteOpen && (
                        <div style={{ marginBottom: '14px', padding: '12px', borderRadius: '8px', backgroundColor: '#f8fafc', border: '1px solid #cbd5e1' }}>
                            <div style={{ fontSize: '0.82rem', color: '#334155', marginBottom: '6px', fontWeight: 600 }}>
                                Pega las columnas de Excel (PRODUCTO [Tab] BODEGA [Tab] VITRINA):
                            </div>
                            <textarea
                                rows={5}
                                value={pasteText}
                                onChange={(e) => setPasteText(e.target.value)}
                                placeholder={'60 ML AMBROSIA\t20\t8\n60 ML AURORA FRUTAL\t11\t6'}
                                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontFamily: 'monospace', fontSize: '0.8rem', boxSizing: 'border-box' }}
                            />
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                                <button onClick={() => setPasteOpen(false)} style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', background: 'white', cursor: 'pointer' }}>Cancelar</button>
                                <button onClick={handleApplyExcelPaste} style={{ padding: '6px 14px', borderRadius: '6px', border: 'none', backgroundColor: '#059669', color: 'white', fontWeight: 700, cursor: 'pointer' }}>Aplicar a la tabla</button>
                            </div>
                        </div>
                    )}

                    {initMsg && (
                        <div style={{
                            padding: '12px 14px',
                            borderRadius: '8px',
                            marginBottom: '14px',
                            backgroundColor: initMsg.type === 'error' ? '#fef2f2' : '#ecfdf5',
                            border: `1px solid ${initMsg.type === 'error' ? '#fca5a5' : '#6ee7b7'}`,
                            color: initMsg.type === 'error' ? '#991b1b' : '#065f46',
                            fontWeight: 600
                        }}>
                            {initMsg.text}
                        </div>
                    )}

                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                            <thead>
                                <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                    <th style={{ padding: '10px 12px' }}>Producto</th>
                                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Total Lizto</th>
                                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Bodega Inicial</th>
                                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Vitrina Inicial</th>
                                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Cuadre</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredItems.map((it, rowIdx) => {
                                    const inp = initInputs[it.product_id] || { bodega: '0', vitrina: '0' };
                                    const bod = Number(inp.bodega || 0);
                                    const vit = Number(inp.vitrina || 0);
                                    const sum = Math.round((bod + vit) * 100) / 100;
                                    const matches = Math.abs(sum - it.total_lizto) < 0.01;

                                    return (
                                        <tr key={it.product_id} style={{ borderBottom: '1px solid #f1f5f9', backgroundColor: matches ? 'white' : '#fef2f2' }}>
                                            <td style={{ padding: '8px 12px' }}>
                                                <div style={{ fontWeight: 600 }}>{it.name}</div>
                                                <div style={{ fontSize: '0.75rem', color: '#64748b' }}>{it.sku || `ID: ${it.product_id}`}</div>
                                            </td>
                                            <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700 }}>{it.total_lizto}</td>
                                            <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                                <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    data-grid-row={rowIdx}
                                                    data-grid-col={0}
                                                    value={inp.bodega}
                                                    onFocus={(e) => e.target.select()}
                                                    onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 0, true)}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        if (!/^\d*\.?\d*$/.test(val)) return;
                                                        const autoVit = Math.max(0, Math.round((it.total_lizto - Number(val || 0)) * 100) / 100);
                                                        setInitInputs((prev) => ({
                                                            ...prev,
                                                            [it.product_id]: { bodega: val, vitrina: String(autoVit) }
                                                        }));
                                                    }}
                                                    style={{ width: '90px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', textAlign: 'right' }}
                                                />
                                            </td>
                                            <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                                <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    data-grid-row={rowIdx}
                                                    data-grid-col={1}
                                                    value={inp.vitrina}
                                                    onFocus={(e) => e.target.select()}
                                                    onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 1, true)}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        if (!/^\d*\.?\d*$/.test(val)) return;
                                                        setInitInputs((prev) => ({
                                                            ...prev,
                                                            [it.product_id]: { ...inp, vitrina: val }
                                                        }));
                                                    }}
                                                    style={{ width: '90px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', textAlign: 'right' }}
                                                />
                                            </td>
                                            <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: matches ? '#059669' : '#dc2626' }}>
                                                {matches ? (
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                        <CheckCircle2 size={15} /> {sum}
                                                    </span>
                                                ) : (
                                                    `${sum} ≠ ${it.total_lizto}`
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* TAB: CONSUMO INTERNO */}
            {subTab === 'consumo' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <form onSubmit={handleRegisterConsumption} style={{ backgroundColor: 'white', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                        <h3 style={{ margin: '0 0 6px 0', fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                            Registrar Consumo Interno
                        </h3>
                        <p style={{ margin: '0 0 12px 0', fontSize: '0.82rem', color: '#64748b' }}>
                            Los productos registrados aquí se restan de la Vitrina Esperada mientras un administrador aprueba el descuento en Lizto (Uso Interno).
                        </p>

                        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '2fr 110px 2fr auto', gap: '10px', alignItems: 'end' }}>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>Producto</label>
                                <select
                                    required
                                    value={consProductId}
                                    onChange={(e) => setConsProductId(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', backgroundColor: 'white', boxSizing: 'border-box' }}
                                >
                                    <option value="">Seleccionar producto...</option>
                                    {items.map((it) => (
                                        <option key={it.product_id} value={String(it.product_id)}>
                                            {it.name} {it.sku ? `(${it.sku})` : ''} — Vitrina: {it.vitrina_esperada}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>Cantidad</label>
                                <input
                                    type="number"
                                    step="any"
                                    min="0.01"
                                    required
                                    value={consQty}
                                    onChange={(e) => setConsQty(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                                />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>Nota / Motivo</label>
                                <input
                                    type="text"
                                    placeholder="Ej: Keratina para cabina / aplicación cliente..."
                                    value={consNote}
                                    onChange={(e) => setConsNote(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={consSaving || !consProductId}
                                style={{ padding: '9px 16px', borderRadius: '8px', border: 'none', backgroundColor: '#d97706', color: 'white', fontWeight: 700, cursor: 'pointer' }}
                            >
                                {consSaving ? 'Guardando...' : 'Registrar Consumo'}
                            </button>
                        </div>

                        {consFeedback && (
                            <div style={{
                                marginTop: '12px',
                                padding: '10px 12px',
                                borderRadius: '8px',
                                fontWeight: 600,
                                fontSize: '0.84rem',
                                backgroundColor: consFeedback.type === 'error' ? '#fef2f2' : '#ecfdf5',
                                border: `1px solid ${consFeedback.type === 'error' ? '#fca5a5' : '#6ee7b7'}`,
                                color: consFeedback.type === 'error' ? '#991b1b' : '#065f46'
                            }}>
                                {consFeedback.text}
                            </div>
                        )}
                    </form>

                    <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                            <thead>
                                <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                    <th style={{ padding: '10px 14px' }}>Fecha</th>
                                    <th style={{ padding: '10px 14px' }}>Registró</th>
                                    <th style={{ padding: '10px 14px' }}>Producto</th>
                                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Cant.</th>
                                    <th style={{ padding: '10px 14px' }}>Nota</th>
                                    <th style={{ padding: '10px 14px' }}>Estado</th>
                                    {canManageBodega && <th style={{ padding: '10px 14px', textAlign: 'right' }}>Acciones (Admin)</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {consumptions.map((c) => {
                                    const isPending = c.status === 'pendiente';
                                    const isDone = c.status === 'descontado';
                                    return (
                                        <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9', backgroundColor: isPending ? '#fffbeb' : 'white' }}>
                                            <td style={{ padding: '9px 14px', whiteSpace: 'nowrap' }}>{formatDate(c.created_at)}</td>
                                            <td style={{ padding: '9px 14px', fontWeight: 600 }}>{c.user_name}</td>
                                            <td style={{ padding: '9px 14px', fontWeight: 600 }}>{c.product_name}</td>
                                            <td style={{ padding: '9px 14px', textAlign: 'right', fontWeight: 800 }}>{c.quantity}</td>
                                            <td style={{ padding: '9px 14px', color: '#475569' }}>{c.note || '—'}</td>
                                            <td style={{ padding: '9px 14px' }}>
                                                {isPending && (
                                                    <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: '#fef3c7', color: '#92400e' }}>
                                                        Pendiente Lizto
                                                    </span>
                                                )}
                                                {isDone && (
                                                    <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: '#dcfce7', color: '#166534' }}>
                                                        Descontado ({c.approved_by_name})
                                                    </span>
                                                )}
                                                {c.status === 'rechazado' && (
                                                    <span style={{ padding: '3px 8px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: '#fee2e2', color: '#991b1b' }}>
                                                        Rechazado
                                                    </span>
                                                )}
                                            </td>
                                            {canManageBodega && (
                                                <td style={{ padding: '9px 14px', textAlign: 'right' }}>
                                                    {isPending ? (
                                                        <div style={{ display: 'inline-flex', gap: '6px' }}>
                                                            <button
                                                                type="button"
                                                                disabled={consActionId === c.id}
                                                                onClick={() => handleApproveConsumption(c.id)}
                                                                style={{ padding: '5px 10px', borderRadius: '6px', border: 'none', backgroundColor: '#059669', color: 'white', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer' }}
                                                            >
                                                                {consActionId === c.id ? 'Descontando...' : 'Descontar de Lizto'}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                disabled={consActionId === c.id}
                                                                onClick={() => handleRejectConsumption(c.id)}
                                                                style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid #dc2626', backgroundColor: 'white', color: '#dc2626', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer' }}
                                                            >
                                                                Rechazar
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}>—</span>
                                                    )}
                                                </td>
                                            )}
                                        </tr>
                                    );
                                })}
                                {consumptions.length === 0 && (
                                    <tr>
                                        <td colSpan={canManageBodega ? 7 : 6} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                                            No hay consumos internos registrados.
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* TAB: CONFIGURACION WHATSAPP */}
            {subTab === 'config' && canManageBodega && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <form onSubmit={handleAddWaAuth} style={{ backgroundColor: 'white', padding: '18px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                        <h3 style={{ margin: '0 0 6px 0', fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                            Autorizados para mover Bodega → Vitrina por WhatsApp
                        </h3>
                        <p style={{ margin: '0 0 12px 0', fontSize: '0.83rem', color: '#64748b' }}>
                            Las personas registradas aquí podrán escribirle al WhatsApp de esta sede para pasar productos de Bodega a Vitrina de forma masiva e inteligente.
                        </p>

                        <div style={{ padding: '10px 12px', borderRadius: '8px', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', fontSize: '0.82rem', color: '#166534', marginBottom: '14px' }}>
                            <strong>Ejemplo de mensaje por WhatsApp:</strong><br />
                            <code>movimiento bodega a vitrina ambrosia 60 3 aurora 5 banano 3</code>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr auto', gap: '10px', alignItems: 'end' }}>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>Usuario CRM</label>
                                <select
                                    required
                                    value={waAuthUserId}
                                    onChange={(e) => setWaAuthUserId(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', backgroundColor: 'white', boxSizing: 'border-box' }}
                                >
                                    <option value="">Seleccionar usuario de la sede...</option>
                                    {sedeUsers.map((u) => (
                                        <option key={u.id} value={String(u.id)}>
                                            {u.name} ({u.username})
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>Teléfono WhatsApp</label>
                                <input
                                    type="text"
                                    required
                                    placeholder="Ej: 3153404327 o +573153404327"
                                    value={waAuthPhone}
                                    onChange={(e) => setWaAuthPhone(e.target.value)}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={waAuthSaving}
                                style={{ padding: '9px 16px', borderRadius: '8px', border: 'none', backgroundColor: '#059669', color: 'white', fontWeight: 700, cursor: 'pointer' }}
                            >
                                {waAuthSaving ? 'Guardando...' : 'Autorizar Teléfono'}
                            </button>
                        </div>

                        {waAuthMsg && (
                            <div style={{
                                marginTop: '12px',
                                padding: '10px 12px',
                                borderRadius: '8px',
                                fontWeight: 600,
                                fontSize: '0.84rem',
                                backgroundColor: waAuthMsg.type === 'error' ? '#fef2f2' : '#ecfdf5',
                                border: `1px solid ${waAuthMsg.type === 'error' ? '#fca5a5' : '#6ee7b7'}`,
                                color: waAuthMsg.type === 'error' ? '#991b1b' : '#065f46'
                            }}>
                                {waAuthMsg.text}
                            </div>
                        )}
                    </form>

                    <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                            <thead>
                                <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                    <th style={{ padding: '10px 14px' }}>Usuario CRM</th>
                                    <th style={{ padding: '10px 14px' }}>Teléfono WhatsApp</th>
                                    <th style={{ padding: '10px 14px' }}>Fecha</th>
                                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Acción</th>
                                </tr>
                            </thead>
                            <tbody>
                                {waAuthList.map((a) => (
                                    <tr key={a.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                        <td style={{ padding: '9px 14px', fontWeight: 700 }}>{a.user_name}</td>
                                        <td style={{ padding: '9px 14px', fontFamily: 'monospace' }}>{a.phone}</td>
                                        <td style={{ padding: '9px 14px' }}>{formatDate(a.created_at)}</td>
                                        <td style={{ padding: '9px 14px', textAlign: 'right' }}>
                                            <button
                                                type="button"
                                                onClick={() => handleDeleteWaAuth(a.id)}
                                                style={{ padding: '4px 10px', borderRadius: '6px', border: '1px solid #dc2626', backgroundColor: 'white', color: '#dc2626', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}
                                            >
                                                Quitar
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                                {waAuthList.length === 0 && (
                                    <tr>
                                        <td colSpan={4} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                                            No hay teléfonos autorizados todavía.
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* TAB 4: MOVEMENTS HISTORY */}
            {subTab === 'movements' && (
                <div style={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                        <thead>
                            <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                                <th style={{ padding: '10px 14px' }}>Fecha</th>
                                <th style={{ padding: '10px 14px' }}>Usuario CRM</th>
                                <th style={{ padding: '10px 14px' }}>Producto</th>
                                <th style={{ padding: '10px 14px' }}>Movimiento</th>
                                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Cant.</th>
                                <th style={{ padding: '10px 14px', textAlign: 'right' }}>Bodega</th>
                                <th style={{ padding: '10px 14px' }}>Nota</th>
                            </tr>
                        </thead>
                        <tbody>
                            {movements.map((m) => {
                                const badge = MOVEMENT_LABELS[m.movement_type] || { label: m.movement_type, bg: '#f3f4f6', color: '#374151' };
                                return (
                                    <tr key={m.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                        <td style={{ padding: '9px 14px', whiteSpace: 'nowrap' }}>{formatDate(m.created_at)}</td>
                                        <td style={{ padding: '9px 14px', fontWeight: 600 }}>{m.user_name || '—'}</td>
                                        <td style={{ padding: '9px 14px' }}>{m.product_name}</td>
                                        <td style={{ padding: '9px 14px' }}>
                                            <span style={{ padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: badge.bg, color: badge.color }}>
                                                {badge.label}
                                            </span>
                                        </td>
                                        <td style={{ padding: '9px 14px', textAlign: 'right', fontWeight: 700 }}>{m.quantity}</td>
                                        <td style={{ padding: '9px 14px', textAlign: 'right', color: '#0369a1' }}>
                                            {m.bodega_before} → <strong>{m.bodega_after}</strong>
                                        </td>
                                        <td style={{ padding: '9px 14px', color: '#64748b' }}>{m.note || '—'}</td>
                                    </tr>
                                );
                            })}
                            {movements.length === 0 && !movementsLoading && (
                                <tr>
                                    <td colSpan={7} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                                        Aún no hay movimientos registrados.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}

            {/* MOVE MODAL */}
            {moveModal && (
                <div style={{
                    position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.5)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 6000, padding: '16px'
                }}>
                    <form
                        onSubmit={handleSubmitMove}
                        style={{ backgroundColor: 'white', borderRadius: '14px', width: '100%', maxWidth: '420px', padding: '20px', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)' }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                            <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>
                                {MOVEMENT_LABELS[moveModal.movement_type]?.label}
                            </h3>
                            <button type="button" onClick={() => setMoveModal(null)} style={{ border: 'none', background: 'none', cursor: 'pointer' }}>
                                <X size={20} />
                            </button>
                        </div>

                        <div style={{ fontSize: '0.9rem', fontWeight: 600, color: '#0f172a', marginBottom: '8px' }}>
                            {moveModal.item.name}
                        </div>
                        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '14px' }}>
                            Total Lizto: <strong>{moveModal.item.total_lizto}</strong> · Bodega actual: <strong>{moveModal.item.bodega_qty}</strong> · Vitrina esperada: <strong>{moveModal.item.vitrina_esperada}</strong>
                        </div>

                        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '4px' }}>
                            {moveModal.movement_type === 'ajuste_bodega' ? 'Nuevo stock exacto en Bodega' : 'Cantidad'}
                        </label>
                        <input
                            type="number"
                            step="any"
                            min={moveModal.movement_type === 'ajuste_bodega' ? '0' : '0.01'}
                            required
                            value={moveQty}
                            onChange={(e) => setMoveQty(e.target.value)}
                            style={{ width: '100%', padding: '9px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '12px', boxSizing: 'border-box' }}
                        />

                        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '4px' }}>
                            Nota / motivo (opcional)
                        </label>
                        <input
                            type="text"
                            placeholder="Ej: Reposición turno mañana / Factura compra #..."
                            value={moveNote}
                            onChange={(e) => setMoveNote(e.target.value)}
                            style={{ width: '100%', padding: '9px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '14px', boxSizing: 'border-box' }}
                        />

                        {moveError && (
                            <div style={{ color: '#dc2626', fontSize: '0.82rem', fontWeight: 600, marginBottom: '10px' }}>
                                {moveError}
                            </div>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                            <button type="button" onClick={() => setMoveModal(null)} style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #cbd5e1', background: 'white', cursor: 'pointer' }}>
                                Cancelar
                            </button>
                            <button type="submit" disabled={moveSaving} style={{ padding: '8px 16px', borderRadius: '8px', border: 'none', backgroundColor: '#059669', color: 'white', fontWeight: 700, cursor: 'pointer' }}>
                                {moveSaving ? 'Guardando...' : 'Confirmar'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* SHIFT DETAIL MODAL */}
            {selectedShiftDetail && (
                <div style={{
                    position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.5)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 6000, padding: '16px'
                }}>
                    <div style={{ backgroundColor: 'white', borderRadius: '14px', width: '100%', maxWidth: '760px', maxHeight: '85vh', display: 'flex', flexDirection: 'column', padding: '20px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                            <div>
                                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>
                                    Detalle Relevo #{selectedShiftDetail.shift.id} — Entregó: {selectedShiftDetail.shift.user_name}
                                </h3>
                                <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
                                    {formatDate(selectedShiftDetail.shift.created_at)}
                                    {selectedShiftDetail.shift.incoming_user_name ? ` · Recibe: ${selectedShiftDetail.shift.incoming_user_name}` : ''}
                                    {selectedShiftDetail.shift.acceptance_status === 'recibido' && selectedShiftDetail.shift.accepted_at
                                        ? ` · ✅ Recibido OK (${formatDate(selectedShiftDetail.shift.accepted_at)})`
                                        : selectedShiftDetail.shift.acceptance_status === 'recibido_con_observacion'
                                            ? ` · ❌ NO RECIBIÓ CONFORME (${formatDate(selectedShiftDetail.shift.accepted_at)})`
                                            : selectedShiftDetail.shift.acceptance_status === 'pendiente'
                                                ? ' · ⏳ Pendiente por confirmar'
                                                : ''}
                                </div>
                            </div>
                            <button onClick={() => setSelectedShiftDetail(null)} style={{ border: 'none', background: 'none', cursor: 'pointer' }}>
                                <X size={20} />
                            </button>
                        </div>
                        {selectedShiftDetail.shift.acceptance_status === 'recibido_con_observacion' && (
                            <div style={{ padding: '10px 12px', backgroundColor: '#fee2e2', border: '2px solid #dc2626', borderRadius: '8px', marginBottom: '10px', color: '#991b1b' }}>
                                <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>
                                    ❌ NO RECIBIÓ CONFORME — {selectedShiftDetail.shift.accepted_by_name || selectedShiftDetail.shift.incoming_user_name}
                                </div>
                                {selectedShiftDetail.shift.acceptance_note && (
                                    <div style={{ fontSize: '0.84rem', marginTop: '4px' }}>
                                        <strong>Nota:</strong> {selectedShiftDetail.shift.acceptance_note}
                                    </div>
                                )}
                            </div>
                        )}
                        {selectedShiftDetail.shift.acceptance_status === 'pendiente' && (
                            <div style={{ padding: '10px 12px', backgroundColor: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '8px', marginBottom: '10px', display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between' }}>
                                <input
                                    type="text"
                                    placeholder="Nota (obligatoria si no recibes conforme)..."
                                    value={acceptNote}
                                    onChange={(e) => setAcceptNote(e.target.value)}
                                    style={{ flex: '1 1 200px', padding: '7px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.83rem' }}
                                />
                                <button
                                    type="button"
                                    disabled={acceptingId === selectedShiftDetail.shift.id}
                                    onClick={() => handleAcceptShift(selectedShiftDetail.shift.id, false)}
                                    style={{ padding: '7px 14px', borderRadius: '8px', border: 'none', backgroundColor: '#059669', color: 'white', fontWeight: 700, cursor: 'pointer' }}
                                >
                                    {acceptingId === selectedShiftDetail.shift.id ? 'Confirmando...' : 'Recibí todo de acuerdo'}
                                </button>
                                <button
                                    type="button"
                                    disabled={acceptingId === selectedShiftDetail.shift.id}
                                    onClick={() => handleAcceptShift(selectedShiftDetail.shift.id, true)}
                                    style={{ padding: '7px 14px', borderRadius: '8px', border: 'none', backgroundColor: '#dc2626', color: 'white', fontWeight: 700, cursor: 'pointer' }}
                                >
                                    No recibí conforme
                                </button>
                            </div>
                        )}
                        {selectedShiftDetail.shift.notes && (
                            <div style={{ padding: '8px 12px', backgroundColor: '#f8fafc', borderRadius: '8px', fontSize: '0.83rem', marginBottom: '10px' }}>
                                <strong>Notas:</strong> {selectedShiftDetail.shift.notes}
                            </div>
                        )}
                        <div style={{ overflowY: 'auto', flex: 1 }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                                <thead>
                                    <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left' }}>
                                        <th style={{ padding: '8px 10px' }}>Producto</th>
                                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Bodega</th>
                                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Vitrina Esperada</th>
                                        <th style={{
                                            padding: '8px 10px',
                                            textAlign: 'right',
                                            backgroundColor: '#e0e7ff',
                                            color: '#312e81',
                                            fontWeight: 800,
                                            borderLeft: '2px solid #a5b4fc',
                                            borderRight: '2px solid #a5b4fc'
                                        }}>
                                            Vitrina Contada
                                        </th>
                                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Total Lizto</th>
                                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Dif.</th>
                                        <th style={{ padding: '8px 10px' }}>Notas entrega</th>
                                        <th style={{ padding: '8px 10px', minWidth: '170px' }}>Obs. quien recibe</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(selectedShiftDetail.items || []).map((it) => {
                                        const bad = Math.abs(Number(it.diferencia)) >= 0.01;
                                        const isPendingReceipt = selectedShiftDetail.shift.acceptance_status === 'pendiente';
                                        return (
                                            <tr
                                                key={it.id}
                                                style={{
                                                    borderBottom: '1px solid #f1f5f9',
                                                    backgroundColor: bad ? '#fecaca' : 'white',
                                                    borderLeft: bad ? '4px solid #dc2626' : '4px solid transparent',
                                                    boxShadow: bad ? 'inset 0 1px 0 #f87171, inset 0 -1px 0 #f87171' : 'none',
                                                    color: bad ? '#7f1d1d' : '#0f172a',
                                                    fontWeight: bad ? 700 : 400
                                                }}
                                            >
                                                <td style={{ padding: '7px 10px', fontWeight: bad ? 800 : 500, color: bad ? '#7f1d1d' : '#0f172a' }}>{it.product_name}</td>
                                                <td style={{ padding: '7px 10px', textAlign: 'right' }}>{it.bodega_crm}</td>
                                                <td style={{ padding: '7px 10px', textAlign: 'right' }}>{it.vitrina_esperada}</td>
                                                <td style={{
                                                    padding: '7px 10px',
                                                    textAlign: 'right',
                                                    fontWeight: 800,
                                                    fontSize: '0.9rem',
                                                    backgroundColor: bad ? '#fca5a5' : '#eef2ff',
                                                    color: bad ? '#7f1d1d' : '#312e81',
                                                    borderLeft: '2px solid #a5b4fc',
                                                    borderRight: '2px solid #a5b4fc'
                                                }}>
                                                    {it.vitrina_contada}
                                                </td>
                                                <td style={{ padding: '7px 10px', textAlign: 'right' }}>{it.lizto_total}</td>
                                                <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 800 }}>
                                                    {bad ? (
                                                        <span style={{
                                                            display: 'inline-block',
                                                            padding: '2px 8px',
                                                            borderRadius: '999px',
                                                            backgroundColor: '#dc2626',
                                                            color: 'white',
                                                            fontSize: '0.78rem',
                                                            fontWeight: 800
                                                        }}>
                                                            {Number(it.diferencia) > 0 ? `+${it.diferencia}` : it.diferencia}
                                                        </span>
                                                    ) : (
                                                        <span style={{ color: '#059669' }}>0</span>
                                                    )}
                                                </td>
                                                <td style={{ padding: '7px 10px', color: '#475569' }}>{it.note || '—'}</td>
                                                <td style={{ padding: '6px 10px' }}>
                                                    {isPendingReceipt ? (
                                                        <input
                                                            type="text"
                                                            placeholder="Nota al recibir..."
                                                            value={incomingItemNotes[it.id] || ''}
                                                            onChange={(e) => setIncomingItemNotes((prev) => ({
                                                                ...prev,
                                                                [it.id]: e.target.value
                                                            }))}
                                                            style={{
                                                                width: '100%',
                                                                padding: '5px 8px',
                                                                borderRadius: '6px',
                                                                border: '1px solid #cbd5e1',
                                                                fontSize: '0.8rem',
                                                                boxSizing: 'border-box'
                                                            }}
                                                        />
                                                    ) : (
                                                        <span style={{ color: it.incoming_note ? '#9a3412' : '#94a3b8', fontWeight: it.incoming_note ? 600 : 400 }}>
                                                            {it.incoming_note || '—'}
                                                        </span>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default InventoryDashboard;
