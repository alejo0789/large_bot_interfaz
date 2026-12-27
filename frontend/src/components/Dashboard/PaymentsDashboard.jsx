import React, { useState, useEffect, useMemo } from 'react';
import { 
    CircleDollarSign, Filter, RefreshCw, ChevronLeft, ChevronRight,
    ArrowDownLeft, ArrowUpRight, WalletCards, Mail, Unlink, Send, CalendarClock, Scale, X, CheckCircle2, AlertTriangle
} from 'lucide-react';
import apiFetch from '../../utils/api';
import { useTenant } from '../../hooks/useTenant';

const normalizeText = (s) =>
    String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

const matchTenantLocation = (locations, tenant, fallbackId) => {
    if (!Array.isArray(locations) || locations.length === 0) return fallbackId ? String(fallbackId) : '';
    const slug = normalizeText(tenant?.slug).replace(/[_-]/g, ' ');
    const name = normalizeText(tenant?.name);
    const match = locations.find((loc) => {
        const lName = normalizeText(loc.name);
        return (slug && lName.includes(slug)) || (name && lName.includes(name));
    });
    return String(match?.id || fallbackId || locations[0].id);
};

const PaymentsDashboard = ({ isMobile }) => {
    const { currentTenant } = useTenant();
    const [stats, setStats] = useState(null);
    const [payments, setPayments] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    
    // Pagination & Filters
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalItems, setTotalItems] = useState(0);
    const limit = 15;

    const [dateRangeType, setDateRangeType] = useState('today'); // today, custom, month
    const [customStartDate, setCustomStartDate] = useState('');
    const [customEndDate, setCustomEndDate] = useState('');
    const [directionFilter, setDirectionFilter] = useState(''); // '', 'incoming', 'outgoing'
    const [liztoIncome, setLiztoIncome] = useState(null);
    const [liztoLoading, setLiztoLoading] = useState(false);
    const [liztoError, setLiztoError] = useState('');
    const [liztoLocations, setLiztoLocations] = useState([]);
    const [liztoLocationId, setLiztoLocationId] = useState('');
    const [closedDeposits, setClosedDeposits] = useState(null);
    const [reconciling, setReconciling] = useState(false);
    const [reconcileData, setReconcileData] = useState(null);
    const [reconcileError, setReconcileError] = useState('');
    const [showReconcileModal, setShowReconcileModal] = useState(false);
    const [reconcileTab, setReconcileTab] = useState('unmatched_lizto');
    const [reconcileSearch, setReconcileSearch] = useState('');
    const [manualMatching, setManualMatching] = useState(false);
    const [emailStatus, setEmailStatus] = useState(null);
    const [emailSyncing, setEmailSyncing] = useState(false);
    const [emailNotice, setEmailNotice] = useState('');
    const [dailyReportOpen, setDailyReportOpen] = useState(false);
    const [dailyReportConfig, setDailyReportConfig] = useState({
        enabled: false,
        send_time: '21:00',
        recipient_phone: '',
        lizto_location_id: '',
        template_name: '',
        template_language: 'es',
        last_sent_at: null,
        last_error: null
    });
    const [dailyReportTemplates, setDailyReportTemplates] = useState([]);
    const [dailyReportSaving, setDailyReportSaving] = useState(false);
    const [dailyReportTesting, setDailyReportTesting] = useState(false);
    const [dailyReportCreatingTpl, setDailyReportCreatingTpl] = useState(false);
    const [dailyReportNotice, setDailyReportNotice] = useState('');

    // Calculate effective dates based on range type
    const dates = useMemo(() => {
        const today = new Date();
        const formatDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        
        let start = '';
        let end = '';

        if (dateRangeType === 'today') {
            start = formatDate(today);
            end = formatDate(today);
        } else if (dateRangeType === 'month') {
            const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
            const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0);
            start = formatDate(firstDay);
            end = formatDate(lastDay);
        } else if (dateRangeType === 'custom') {
            start = customStartDate;
            end = customEndDate;
        }

        return { start, end };
    }, [dateRangeType, customStartDate, customEndDate]);

    const fetchEmailStatus = async () => {
        try {
            const res = await apiFetch('/api/payment-email/status');
            if (res.ok) {
                const json = await res.json();
                setEmailStatus(json);
                if (json?.gmail?.connected || json?.outlook?.connected) {
                    apiFetch('/api/payment-email/sync', { method: 'POST' })
                        .then((r) => (r.ok ? r.json() : null))
                        .then((syncJson) => {
                            if (syncJson?.synced > 0) fetchData();
                        })
                        .catch(() => {});
                }
            }
        } catch (_) {}
    };

    useEffect(() => {
        fetchEmailStatus();
    }, [currentTenant]);

    useEffect(() => {
        const timer = setInterval(() => {
            if (dateRangeType === 'custom' && (!dates.start || !dates.end)) return;
            fetchData();
        }, 60 * 1000);
        return () => clearInterval(timer);
    }, [currentTenant, dateRangeType, dates]);

    useEffect(() => {
        const onPopupMessage = (event) => {
            const data = event?.data;
            if (!data || !['gmail_oauth_complete', 'outlook_oauth_complete'].includes(data.type)) return;
            if (data.success) {
                setEmailNotice(data.message || 'Correo vinculado correctamente.');
                fetchEmailStatus();
                handleSyncEmails();
            } else if (data.message) {
                setEmailNotice(data.message);
            }
        };
        window.addEventListener('message', onPopupMessage);
        return () => window.removeEventListener('message', onPopupMessage);
    }, []);

    const handleConnectEmail = async (provider) => {
        setEmailNotice('');
        try {
            const res = await apiFetch(`/api/payment-email/${provider}/authorize`);
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.url) {
                setEmailNotice(json.error || `No se pudo iniciar la conexión con ${provider}.`);
                return;
            }
            window.open(json.url, `${provider}_oauth`, 'width=520,height=640,noopener=no');
        } catch (err) {
            setEmailNotice(err.message);
        }
    };

    const handleDisconnectEmail = async (provider) => {
        if (!window.confirm(`¿Desconectar ${provider === 'gmail' ? 'Gmail' : 'Outlook'} de esta sede?`)) return;
        await apiFetch(`/api/payment-email/${provider}/disconnect`, { method: 'POST' });
        fetchEmailStatus();
    };

    const handleSyncEmails = async () => {
        setEmailSyncing(true);
        setEmailNotice('');
        try {
            const res = await apiFetch('/api/payment-email/sync', { method: 'POST' });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                setEmailNotice(json.error || 'Error sincronizando correos.');
                return;
            }
            const errTxt = json.errors?.length ? ` (${json.errors.join('; ')})` : '';
            setEmailNotice(`Sincronización completa: ${json.synced || 0} nuevos movimientos${errTxt}.`);
            fetchEmailStatus();
            fetchData();
        } catch (err) {
            setEmailNotice(err.message);
        } finally {
            setEmailSyncing(false);
        }
    };
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await apiFetch('/api/lizto/status');
                const json = await res.json().catch(() => ({}));
                if (cancelled) return;
                if (!res.ok || !json.configured) {
                    setLiztoLocations([]);
                    setLiztoLocationId('');
                    setLiztoIncome(null);
                    setLiztoError('Conecta tu cuenta en Reportes Lizto para ver aquí los ingresos por cuenta.');
                    return;
                }
                const locs = json.locations || [];
                setLiztoLocations(locs);
                const matchedId = matchTenantLocation(locs, currentTenant, json.default_location_id);
                setLiztoLocationId(matchedId);
            } catch (_) {
                if (!cancelled) setLiztoError('No se pudo consultar Lizto.');
            }
        })();
        return () => { cancelled = true; };
    }, [currentTenant]);

    const fetchDailyReportConfig = async () => {
        try {
            const res = await apiFetch('/api/payment-email/daily-report');
            if (res.ok) {
                const json = await res.json();
                if (json.config) {
                    setDailyReportConfig((prev) => ({ ...prev, ...json.config }));
                }
            }
        } catch (_) {}
    };

    const fetchDailyReportTemplates = async () => {
        try {
            const res = await apiFetch('/api/wa-templates');
            if (res.ok) {
                const json = await res.json();
                const list = Array.isArray(json.templates) ? json.templates : (Array.isArray(json.data) ? json.data : []);
                setDailyReportTemplates(list.filter((t) => !t.status || t.status === 'APPROVED'));
            }
        } catch (_) {}
    };

    useEffect(() => {
        fetchDailyReportConfig();
        fetchDailyReportTemplates();
    }, [currentTenant]);

    const handleSaveDailyReport = async () => {
        setDailyReportSaving(true);
        setDailyReportNotice('');
        try {
            const payload = {
                ...dailyReportConfig,
                lizto_location_id: dailyReportConfig.lizto_location_id || liztoLocationId || ''
            };
            const res = await apiFetch('/api/payment-email/daily-report', {
                method: 'PUT',
                body: JSON.stringify(payload)
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudo guardar');
            if (json.config) setDailyReportConfig((prev) => ({ ...prev, ...json.config }));
            setDailyReportNotice('Programación guardada.');
        } catch (err) {
            setDailyReportNotice(`Error: ${err.message}`);
        } finally {
            setDailyReportSaving(false);
        }
    };

    const handleCreateDailyReportTemplate = async () => {
        setDailyReportCreatingTpl(true);
        setDailyReportNotice('');
        try {
            const res = await apiFetch('/api/payment-email/daily-report/create-template', {
                method: 'POST'
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudo crear la plantilla en Meta');
            setDailyReportConfig((prev) => ({
                ...prev,
                template_name: json.name,
                template_language: json.language || 'es'
            }));
            await fetchDailyReportTemplates();
            setDailyReportNotice(
                json.created
                    ? `Plantilla "${json.name}" creada en Meta (estado: ${json.status}).`
                    : `Plantilla "${json.name}" ya existía en Meta (estado: ${json.status}) y quedó seleccionada.`
            );
        } catch (err) {
            setDailyReportNotice(`Error: ${err.message}`);
        } finally {
            setDailyReportCreatingTpl(false);
        }
    };

    const handleTestDailyReport = async () => {
        setDailyReportTesting(true);
        setDailyReportNotice('');
        try {
            const payload = {
                ...dailyReportConfig,
                lizto_location_id: dailyReportConfig.lizto_location_id || liztoLocationId || ''
            };
            const res = await apiFetch('/api/payment-email/daily-report/test', {
                method: 'POST',
                body: JSON.stringify(payload)
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudo enviar la prueba');
            setDailyReportNotice('Resumen de prueba enviado por WhatsApp.');
        } catch (err) {
            setDailyReportNotice(`Error: ${err.message}`);
        } finally {
            setDailyReportTesting(false);
        }
    };

    useEffect(() => {
        // Only fetch if we have valid dates
        if (dateRangeType === 'custom' && (!dates.start || !dates.end)) {
            return;
        }
        fetchData();
    }, [dates, page, directionFilter]);

    useEffect(() => {
        if (!liztoLocationId) return;
        if (dateRangeType === 'custom' && (!dates.start || !dates.end)) {
            return;
        }
        fetchLiztoIncome(liztoLocationId);
    }, [dates, liztoLocationId]);

    const fetchLiztoIncome = async (overrideLocId = liztoLocationId, forceRefresh = false) => {
        if (!dates.start || !dates.end || !overrideLocId) return;
        setLiztoLoading(true);
        setLiztoError('');
        try {
            const q = new URLSearchParams({
                from: dates.start,
                to: dates.end,
                location_id: String(overrideLocId),
                only_positive: 'true'
            });
            if (forceRefresh) {
                q.set('refresh', 'true');
            }
            const [res, closedRes] = await Promise.all([
                apiFetch(`/api/lizto/reports/cash-register-income?${q.toString()}`),
                apiFetch(`/api/lizto/closed-register-deposits?${q.toString()}`).catch(() => null)
            ]);
            const json = await res.json().catch(() => ({}));
            if (closedRes && closedRes.ok) {
                const closedJson = await closedRes.json().catch(() => null);
                setClosedDeposits(closedJson);
            } else {
                setClosedDeposits(null);
            }
            if (!res.ok) {
                setLiztoIncome(null);
                setLiztoError(json?.needs_credentials ? 'Conecta tu cuenta en Reportes Lizto para ver aquí los ingresos por cuenta.' : (json?.error || 'No se pudo consultar Lizto.'));
                return;
            }
            setLiztoIncome(json);
        } catch (err) {
            setLiztoIncome(null);
            setLiztoError('No se pudo consultar Lizto.');
        } finally {
            setLiztoLoading(false);
        }
    };

    const handleReconcile = async () => {
        if (!dates.start || !dates.end || !liztoLocationId) return;
        setReconciling(true);
        setReconcileError('');
        setReconcileSearch('');
        setShowReconcileModal(true);
        try {
            const res = await apiFetch('/api/lizto/reconcile-bancolombia', {
                method: 'POST',
                body: JSON.stringify({
                    from: dates.start,
                    to: dates.end,
                    location_id: Number(liztoLocationId),
                    tolerance: 200
                })
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(json?.error || 'No se pudo ejecutar la conciliación');
            }
            setReconcileData(json);
            if ((json.summary?.unmatched_lizto_count || 0) > 0) {
                setReconcileTab('unmatched_lizto');
            } else if ((json.summary?.unmatched_bank_count || 0) > 0) {
                setReconcileTab('unmatched_bank');
            } else {
                setReconcileTab('matched');
            }
        } catch (err) {
            setReconcileError(err.message || 'Error al conciliar');
        } finally {
            setReconciling(false);
        }
    };

    const handleManualReconcile = async (liztoMov, bankItem) => {
        if (!liztoMov || !bankItem || manualMatching) return;
        setManualMatching(true);
        setReconcileError('');
        try {
            const res = await apiFetch('/api/lizto/reconcile-bancolombia/manual', {
                method: 'POST',
                body: JSON.stringify({
                    bank_id: bankItem.id,
                    lizto_id: liztoMov.id,
                    lizto_transaction_id: liztoMov.transaction_id || liztoMov.id,
                    lizto_document: liztoMov.document,
                    lizto_amount: liztoMov.amount,
                    customer_name: liztoMov.customer_name || ''
                })
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(json?.error || 'No se pudo conciliar manualmente');
            }

            setReconcileData((prev) => {
                if (!prev) return prev;
                const lAmt = Number(liztoMov.amount || 0);
                const bAmt = Number(bankItem.amount || 0);
                const nextUnmatchedLizto = prev.unmatched_lizto.filter(
                    (x) => !(String(x.id) === String(liztoMov.id) && String(x.document) === String(liztoMov.document) && Number(x.amount) === lAmt)
                );
                const nextUnmatchedBank = prev.unmatched_bank.filter(
                    (b) => Number(b.id) !== Number(bankItem.id)
                );
                const nextMatched = [
                    ...prev.matched,
                    {
                        match_type: 'manual',
                        diff: Number((bAmt - lAmt).toFixed(2)),
                        lizto: liztoMov,
                        bank: {
                            id: bankItem.id,
                            amount: bAmt,
                            payer_name: bankItem.payer_name || '',
                            reference: bankItem.reference || '',
                            dt: bankItem.dt,
                            status: bankItem.status
                        }
                    }
                ];
                return {
                    ...prev,
                    summary: {
                        ...prev.summary,
                        unmatched_lizto_count: nextUnmatchedLizto.length,
                        unmatched_lizto_total: nextUnmatchedLizto.reduce((s, x) => s + Number(x.amount || 0), 0),
                        unmatched_bank_count: nextUnmatchedBank.length,
                        unmatched_bank_total: nextUnmatchedBank.reduce((s, x) => s + Number(x.amount || 0), 0)
                    },
                    matched: nextMatched,
                    unmatched_lizto: nextUnmatchedLizto,
                    unmatched_bank: nextUnmatchedBank
                };
            });
        } catch (err) {
            setReconcileError(err.message || 'Error al conciliar manualmente');
        } finally {
            setManualMatching(false);
        }
    };

    const fetchData = async () => {
        setIsLoading(true);
        try {
            const queryParams = new URLSearchParams({
                page,
                limit
            });

            if (dates.start) queryParams.append('startDate', dates.start);
            if (dates.end) queryParams.append('endDate', dates.end);
            if (directionFilter) queryParams.append('direction', directionFilter);

            const [statsRes, listRes] = await Promise.all([
                apiFetch(`/api/payments/stats?${queryParams.toString()}`),
                apiFetch(`/api/payments?${queryParams.toString()}`)
            ]);

            if (statsRes.ok && listRes.ok) {
                const statsData = await statsRes.json();
                const listData = await listRes.json();
                
                setStats(statsData.rows ? statsData.rows[0] : statsData); // Depending on backend format
                setPayments(listData.payments || []);
                setTotalItems(listData.total || 0);
                setTotalPages(Math.ceil((listData.total || 0) / limit));
            }
        } catch (error) {
            console.error('Error fetching payments dashboard data:', error);
        } finally {
            setIsLoading(false);
        }
    };

    const handleDateRangeTypeChange = (type) => {
        setDateRangeType(type);
        setPage(1); // Reset pagination on filter change
        if (type === 'today' || type === 'month') {
            setCustomStartDate('');
            setCustomEndDate('');
        }
    };

    // Calculate raw numbers from stats safely
    const statsSource = stats?.summary || stats?.rows?.[0] || stats || {};
    const incomingAmount = parseFloat(statsSource.incoming_amount ?? statsSource.total_amount ?? 0);
    const outgoingAmount = parseFloat(statsSource.outgoing_amount || 0);
    const count20k = parseInt(statsSource.count_20k || 0, 10);
    const amount20k = count20k * 20000;
    const verifiedIncomingAmount = parseFloat(statsSource.verified_incoming_amount ?? statsSource.verified_amount ?? 0);

    // Comparativo Lizto (Bancolombia) vs Ingreso real Bancolombia (correo)
    const liztoBancolombiaAmount = (liztoIncome?.accounts || [])
        .filter((acc) => /bancolombia/i.test(acc.name || ''))
        .reduce((sum, acc) => sum + Number(acc.total || 0), 0);
    const bancolombiaCarriedIn = Number(closedDeposits?.bancolombia_carried_in || 0);
    const bancolombiaCarriedOut = Number(closedDeposits?.bancolombia_carried_out || 0);
    const hasClosedShiftOffset = bancolombiaCarriedIn > 0 || bancolombiaCarriedOut > 0;
    const adjustedLiztoBancolombia = liztoBancolombiaAmount - bancolombiaCarriedIn + bancolombiaCarriedOut;
    const bancolombiaDiff = incomingAmount - (hasClosedShiftOffset ? adjustedLiztoBancolombia : liztoBancolombiaAmount);

    return (
        <div className="payments-dashboard" style={{
            padding: isMobile ? '12px' : '16px 20px',
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            backgroundColor: '#f8fafc',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px'
        }}>
            {/* Header & Date Filters */}
            <div style={{
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                justifyContent: 'space-between',
                alignItems: isMobile ? 'flex-start' : 'center',
                gap: '16px'
            }}>
                <div>
                    <h1 style={{ fontSize: '1.5rem', fontWeight: 700, color: '#1e293b', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <CircleDollarSign className="w-6 h-6 text-emerald-600" />
                        Dashboard de Pagos
                    </h1>
                    <p style={{ color: '#64748b', margin: '4px 0 0 0', fontSize: '0.875rem' }}>Control y seguimiento de notificaciones bancarias</p>
                </div>

                <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '12px',
                    alignItems: 'center',
                    backgroundColor: 'white',
                    padding: '8px 12px',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                }}>
                    <div style={{ display: 'flex', gap: '4px', borderRight: '1px solid #e2e8f0', paddingRight: '12px' }}>
                        <button
                            onClick={() => handleDateRangeTypeChange('today')}
                            style={{
                                padding: '6px 12px', borderRadius: '6px', border: 'none',
                                backgroundColor: dateRangeType === 'today' ? '#10b981' : 'transparent',
                                color: dateRangeType === 'today' ? 'white' : '#64748b',
                                fontSize: '0.875rem', fontWeight: 500, cursor: 'pointer', transition: 'all 0.2s'
                            }}
                        >Hoy</button>
                        <button
                            onClick={() => handleDateRangeTypeChange('month')}
                            style={{
                                padding: '6px 12px', borderRadius: '6px', border: 'none',
                                backgroundColor: dateRangeType === 'month' ? '#10b981' : 'transparent',
                                color: dateRangeType === 'month' ? 'white' : '#64748b',
                                fontSize: '0.875rem', fontWeight: 500, cursor: 'pointer', transition: 'all 0.2s'
                            }}
                        >Este Mes</button>
                        <button
                            onClick={() => handleDateRangeTypeChange('custom')}
                            style={{
                                padding: '6px 12px', borderRadius: '6px', border: 'none',
                                backgroundColor: dateRangeType === 'custom' ? '#10b981' : 'transparent',
                                color: dateRangeType === 'custom' ? 'white' : '#64748b',
                                fontSize: '0.875rem', fontWeight: 500, cursor: 'pointer', transition: 'all 0.2s'
                            }}
                        >Rango Específico</button>
                    </div>

                    {dateRangeType === 'custom' && (
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                            <input 
                                type="date" 
                                value={customStartDate} 
                                onChange={(e) => setCustomStartDate(e.target.value)}
                                style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.875rem' }}
                            />
                            <span style={{ color: '#64748b' }}>-</span>
                            <input 
                                type="date" 
                                value={customEndDate} 
                                onChange={(e) => setCustomEndDate(e.target.value)}
                                style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.875rem' }}
                            />
                        </div>
                    )}

                    <button 
                        onClick={async () => {
                            if (emailStatus?.gmail?.connected || emailStatus?.outlook?.connected) {
                                await handleSyncEmails();
                            } else {
                                fetchData();
                            }
                            fetchLiztoIncome(liztoLocationId, true);
                        }} 
                        disabled={isLoading || liztoLoading || emailSyncing}
                        style={{ padding: '6px', borderRadius: '6px', border: 'none', backgroundColor: '#f1f5f9', color: '#64748b', cursor: 'pointer' }}
                    >
                        <RefreshCw className={`w-4 h-4 ${(isLoading || liztoLoading || emailSyncing) ? 'animate-spin' : ''}`} />
                    </button>
                </div>
            </div>

            {/* Correo verificador de pagos por sede */}
            <div style={{
                backgroundColor: 'white',
                borderRadius: '12px',
                border: '1px solid #e2e8f0',
                padding: '10px 14px',
                boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px'
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <Mail className="w-5 h-5 text-emerald-600" />
                    <span style={{ fontSize: '0.875rem', fontWeight: 700, color: '#1e293b' }}>
                        Correo verificador ({currentTenant?.name || 'Sede'})
                    </span>
                    {emailStatus?.gmail?.connected && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', borderRadius: '999px', backgroundColor: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: '0.78rem', fontWeight: 600 }}>
                            Gmail: {emailStatus.gmail.email}
                            <button
                                onClick={() => handleDisconnectEmail('gmail')}
                                title="Desconectar Gmail"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', display: 'inline-flex', padding: 0 }}
                            >
                                <Unlink size={13} />
                            </button>
                        </span>
                    )}
                    {emailStatus?.outlook?.connected && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', borderRadius: '999px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e40af', fontSize: '0.78rem', fontWeight: 600 }}>
                            Outlook: {emailStatus.outlook.email}
                            <button
                                onClick={() => handleDisconnectEmail('outlook')}
                                title="Desconectar Outlook"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', display: 'inline-flex', padding: 0 }}
                            >
                                <Unlink size={13} />
                            </button>
                        </span>
                    )}
                    {emailNotice && (
                        <span style={{ fontSize: '0.78rem', color: '#475569' }}>{emailNotice}</span>
                    )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    {!emailStatus?.gmail?.connected && (
                        <button
                            onClick={() => handleConnectEmail('gmail')}
                            style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', backgroundColor: 'white', color: '#1e293b', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}
                        >
                            Conectar Gmail
                        </button>
                    )}
                    {!emailStatus?.outlook?.connected && emailStatus?.microsoft_configured && (
                        <button
                            onClick={() => handleConnectEmail('outlook')}
                            style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', backgroundColor: 'white', color: '#1e293b', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}
                        >
                            Conectar Outlook
                        </button>
                    )}
                    {(emailStatus?.gmail?.connected || emailStatus?.outlook?.connected) && (
                        <button
                            onClick={handleSyncEmails}
                            disabled={emailSyncing}
                            style={{
                                padding: '6px 12px',
                                borderRadius: '8px',
                                border: 'none',
                                backgroundColor: '#10b981',
                                color: 'white',
                                fontSize: '0.8rem',
                                fontWeight: 600,
                                cursor: emailSyncing ? 'not-allowed' : 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px'
                            }}
                        >
                            <RefreshCw className={`w-3.5 h-3.5 ${emailSyncing ? 'animate-spin' : ''}`} />
                            {emailSyncing ? 'Sincronizando...' : 'Sincronizar correos'}
                        </button>
                    )}
                    <button
                        onClick={() => setDailyReportOpen((v) => !v)}
                        style={{
                            padding: '6px 12px',
                            borderRadius: '8px',
                            border: `1px solid ${dailyReportConfig.enabled ? '#86efac' : '#cbd5e1'}`,
                            backgroundColor: dailyReportConfig.enabled ? '#f0fdf4' : 'white',
                            color: dailyReportConfig.enabled ? '#166534' : '#334155',
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px'
                        }}
                    >
                        <CalendarClock className="w-3.5 h-3.5" />
                        {dailyReportConfig.enabled
                            ? `Resumen WA (${dailyReportConfig.send_time || '21:00'})`
                            : 'Programar resumen WA'}
                    </button>
                </div>
            </div>

            {dailyReportOpen && (
                <div style={{
                    backgroundColor: 'white',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    padding: '14px 16px',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px'
                }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <CalendarClock className="w-4 h-4 text-emerald-600" />
                            <span style={{ fontSize: '0.875rem', fontWeight: 700, color: '#1e293b' }}>
                                Programar resumen diario por WhatsApp (hora Colombia)
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setDailyReportConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '6px 14px',
                                borderRadius: '999px',
                                fontSize: '0.82rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                border: `1px solid ${dailyReportConfig.enabled ? '#34d399' : '#fbbf24'}`,
                                backgroundColor: dailyReportConfig.enabled ? '#ecfdf5' : '#fffbeb',
                                color: dailyReportConfig.enabled ? '#065f46' : '#92400e',
                                transition: 'all 0.15s ease'
                            }}
                        >
                            <span style={{
                                width: '10px',
                                height: '10px',
                                borderRadius: '50%',
                                backgroundColor: dailyReportConfig.enabled ? '#10b981' : '#f59e0b'
                            }} />
                            {dailyReportConfig.enabled ? 'Envío automático: ACTIVO' : 'Envío automático: INACTIVO (clic para activar)'}
                        </button>
                    </div>
                    {!dailyReportConfig.enabled && dailyReportConfig.recipient_phone && (
                        <div style={{
                            padding: '7px 12px',
                            borderRadius: '8px',
                            backgroundColor: '#fffbeb',
                            border: '1px solid #fde68a',
                            color: '#92400e',
                            fontSize: '0.78rem',
                            fontWeight: 600
                        }}>
                            ⚠️ El envío automático está INACTIVO. Haz clic en el botón de arriba para activarlo y luego guarda.
                        </div>
                    )}

                    <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                        gap: '10px',
                        alignItems: 'end'
                    }}>
                        <div>
                            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                                Hora de envío (Colombia)
                            </label>
                            <input
                                type="time"
                                value={dailyReportConfig.send_time || '21:00'}
                                onChange={(e) => setDailyReportConfig((prev) => ({ ...prev, send_time: e.target.value }))}
                                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.84rem' }}
                            />
                        </div>

                        <div>
                            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                                WhatsApp destino
                            </label>
                            <input
                                type="text"
                                placeholder="573001234567"
                                value={dailyReportConfig.recipient_phone || ''}
                                onChange={(e) => setDailyReportConfig((prev) => ({ ...prev, recipient_phone: e.target.value }))}
                                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.84rem' }}
                            />
                        </div>

                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <button
                                onClick={handleSaveDailyReport}
                                disabled={dailyReportSaving}
                                style={{
                                    padding: '8px 14px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    backgroundColor: '#10b981',
                                    color: 'white',
                                    fontSize: '0.82rem',
                                    fontWeight: 600,
                                    cursor: dailyReportSaving ? 'not-allowed' : 'pointer'
                                }}
                            >
                                {dailyReportSaving ? 'Guardando...' : 'Guardar'}
                            </button>
                            <button
                                onClick={handleTestDailyReport}
                                disabled={dailyReportTesting || !dailyReportConfig.recipient_phone}
                                style={{
                                    padding: '8px 12px',
                                    borderRadius: '8px',
                                    border: '1px solid #cbd5e1',
                                    backgroundColor: 'white',
                                    color: '#1e293b',
                                    fontSize: '0.82rem',
                                    fontWeight: 600,
                                    cursor: (dailyReportTesting || !dailyReportConfig.recipient_phone) ? 'not-allowed' : 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px'
                                }}
                            >
                                <Send className="w-3.5 h-3.5" />
                                {dailyReportTesting ? 'Enviando...' : 'Enviar prueba'}
                            </button>
                        </div>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', fontSize: '0.75rem', color: '#64748b' }}>
                        <span>
                            Usa automáticamente la plantilla Meta <code>resumen_diario_ingresos_v2</code> (se crea al vincular el correo o al enviar). Si no hay correo conectado o saldo en banco, envía solo lo de Lizto.
                        </span>
                        {dailyReportNotice && (
                            <span style={{ fontWeight: 600, color: dailyReportNotice.startsWith('Error') ? '#dc2626' : '#059669' }}>
                                {dailyReportNotice}
                            </span>
                        )}
                        {dailyReportConfig.last_error && !dailyReportNotice && (
                            <span style={{ fontWeight: 600, color: '#dc2626' }}>
                                Último error: {dailyReportConfig.last_error}
                            </span>
                        )}
                    </div>
                </div>
            )}

            {/* KPI Cards */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: '12px'
            }}>
                <KPICard
                    title="Ingresos Bancolombia (reales)"
                    value={`$${incomingAmount.toLocaleString('es-CO')}`}
                    icon={<ArrowDownLeft className="w-6 h-6 text-emerald-600" />}
                    color="emerald"
                    subtitle={`Verificados: $${verifiedIncomingAmount.toLocaleString('es-CO')}`}
                />
                <KPICard
                    title="Salidas Bancolombia"
                    value={`$${outgoingAmount.toLocaleString('es-CO')}`}
                    icon={<ArrowUpRight className="w-6 h-6 text-rose-600" />}
                    color="rose"
                    subtitle={`Transacciones: ${parseInt(statsSource.outgoing_count || 0, 10)}`}
                />
                <KPICard
                    title="Abonos de $20.000"
                    value={count20k}
                    icon={<WalletCards className="w-6 h-6 text-blue-600" />}
                    color="blue"
                    subtitle={`Total: $${amount20k.toLocaleString('es-CO')}`}
                />
            </div>

            {/* Ingresos registrados en Lizto (cuentas > 0) */}
            <div style={{
                backgroundColor: 'white',
                borderRadius: '12px',
                border: '1px solid #e2e8f0',
                padding: '12px 16px',
                boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px'
            }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#1e293b' }}>
                            Ingresos registrados en Lizto
                        </span>
                        {liztoLocations.length > 1 ? (
                            <select
                                value={liztoLocationId}
                                onChange={(e) => setLiztoLocationId(e.target.value)}
                                style={{
                                    fontSize: '0.78rem',
                                    fontWeight: 600,
                                    padding: '3px 10px',
                                    borderRadius: '999px',
                                    border: '1px solid #c7d2fe',
                                    backgroundColor: '#eef2ff',
                                    color: '#4338ca',
                                    cursor: 'pointer',
                                    outline: 'none'
                                }}
                            >
                                {liztoLocations.map((loc) => (
                                    <option key={loc.id} value={String(loc.id)}>
                                        {loc.name}
                                    </option>
                                ))}
                            </select>
                        ) : liztoIncome?.location_name ? (
                            <span style={{
                                fontSize: '0.75rem',
                                fontWeight: 600,
                                padding: '2px 8px',
                                borderRadius: '999px',
                                backgroundColor: '#eef2ff',
                                color: '#4f46e5'
                            }}>
                                {liztoIncome.location_name}
                            </span>
                        ) : null}
                    </div>
                    {liztoIncome && (
                        <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#059669' }}>
                            Total Lizto: ${Number(liztoIncome.total_income || 0).toLocaleString('es-CO')}
                        </span>
                    )}
                </div>

                {liztoLoading ? (
                    <div style={{ fontSize: '0.825rem', color: '#64748b' }}>
                        Consultando cuentas en Lizto...
                    </div>
                ) : liztoError ? (
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        flexWrap: 'wrap',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        backgroundColor: /generando|Reportes Generados|tardó|File not found|S3/i.test(liztoError) ? '#fffbeb' : '#f8fafc',
                        border: `1px solid ${/generando|Reportes Generados|tardó|File not found|S3/i.test(liztoError) ? '#fde68a' : '#e2e8f0'}`,
                        fontSize: '0.825rem',
                        color: /generando|Reportes Generados|tardó|File not found|S3/i.test(liztoError) ? '#92400e' : '#64748b'
                    }}>
                        <span>{liztoError}</span>
                        <button
                            type="button"
                            onClick={() => fetchLiztoIncome(liztoLocationId, false)}
                            style={{
                                padding: '5px 10px',
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#ffffff',
                                color: '#0f172a',
                                fontSize: '0.78rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                flexShrink: 0
                            }}
                        >
                            Reintentar
                        </button>
                    </div>
                ) : liztoIncome?.accounts?.length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                        {liztoIncome.accounts.map((acc) => {
                            const isBancolombia = /bancolombia/i.test(acc.name || '');
                            const isEfectivo = /efectivo|cash/i.test(acc.name || '');
                            const isAddi = /addi/i.test(acc.name || '');
                            const pillColors = isBancolombia
                                ? { bg: '#fefce8', border: '#fde047', text: '#854d0e' }
                                : isEfectivo
                                    ? { bg: '#f0fdf4', border: '#86efac', text: '#166534' }
                                    : isAddi
                                        ? { bg: '#eff6ff', border: '#93c5fd', text: '#1e40af' }
                                        : { bg: '#f8fafc', border: '#cbd5e1', text: '#334155' };
                            return (
                                <div
                                    key={acc.id || acc.name}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        padding: '7px 14px',
                                        borderRadius: '999px',
                                        backgroundColor: pillColors.bg,
                                        border: `1px solid ${pillColors.border}`,
                                        color: pillColors.text,
                                        fontSize: '0.85rem',
                                        fontWeight: 600
                                    }}
                                >
                                    <span>{acc.name}:</span>
                                    <strong style={{ fontWeight: 800 }}>
                                        ${Number(acc.total || 0).toLocaleString('es-CO')}
                                    </strong>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div style={{ fontSize: '0.825rem', color: '#64748b' }}>
                        Sin ingresos mayores a $0 en Lizto para este rango.
                    </div>
                )}

                {liztoIncome && !liztoLoading && !liztoError && (
                    <div style={{
                        marginTop: '6px',
                        paddingTop: '12px',
                        borderTop: '1px dashed #e2e8f0',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px'
                    }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '16px', fontSize: '0.84rem' }}>
                            <span style={{ fontWeight: 700, color: '#334155' }}>
                                Comparativo Bancolombia:
                            </span>
                            <span style={{ color: '#475569' }}>
                                Lizto: <strong style={{ color: '#1e293b' }}>${liztoBancolombiaAmount.toLocaleString('es-CO')}</strong>
                            </span>
                            <span style={{ color: '#475569' }}>
                                Real (correo): <strong style={{ color: '#059669' }}>${incomingAmount.toLocaleString('es-CO')}</strong>
                            </span>
                            {hasClosedShiftOffset && (
                                <span style={{
                                    color: '#92400e',
                                    backgroundColor: '#fef3c7',
                                    padding: '2px 8px',
                                    borderRadius: '6px',
                                    fontSize: '0.78rem',
                                    fontWeight: 600
                                }}>
                                    Ajuste caja cerrada:{' '}
                                    {bancolombiaCarriedIn > 0 ? `-$${bancolombiaCarriedIn.toLocaleString('es-CO')} (de ayer)` : ''}
                                    {bancolombiaCarriedIn > 0 && bancolombiaCarriedOut > 0 ? ' / ' : ''}
                                    {bancolombiaCarriedOut > 0 ? `+$${bancolombiaCarriedOut.toLocaleString('es-CO')} (hoy noche)` : ''}
                                    {' '}→ Lizto ajustado: ${adjustedLiztoBancolombia.toLocaleString('es-CO')}
                                </span>
                            )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '5px 12px',
                                borderRadius: '999px',
                                fontSize: '0.82rem',
                                fontWeight: 700,
                                backgroundColor: Math.abs(bancolombiaDiff) < 1 ? '#dcfce7' : bancolombiaDiff > 0 ? '#dbeafe' : '#fee2e2',
                                color: Math.abs(bancolombiaDiff) < 1 ? '#166534' : bancolombiaDiff > 0 ? '#1e40af' : '#991b1b',
                                border: `1px solid ${Math.abs(bancolombiaDiff) < 1 ? '#86efac' : bancolombiaDiff > 0 ? '#93c5fd' : '#fca5a5'}`
                            }}>
                                {Math.abs(bancolombiaDiff) < 1
                                    ? 'Cuadrado ($0 diferencia)'
                                    : bancolombiaDiff > 0
                                        ? `+$${bancolombiaDiff.toLocaleString('es-CO')} en banco vs Lizto`
                                        : `-$${Math.abs(bancolombiaDiff).toLocaleString('es-CO')} faltante en banco vs Lizto`}
                            </span>
                            <button
                                type="button"
                                onClick={handleReconcile}
                                disabled={reconciling}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    padding: '6px 12px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    backgroundColor: '#0f766e',
                                    color: 'white',
                                    fontSize: '0.8rem',
                                    fontWeight: 700,
                                    cursor: reconciling ? 'wait' : 'pointer'
                                }}
                            >
                                <Scale size={14} />
                                {reconciling ? 'Conciliando...' : 'Conciliar'}
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {/* Reconciliation Modal */}
            {showReconcileModal && (
                <div
                    style={{
                        position: 'fixed',
                        inset: 0,
                        backgroundColor: 'rgba(15, 23, 42, 0.55)',
                        backdropFilter: 'blur(3px)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 6000,
                        padding: '16px'
                    }}
                    onClick={() => setShowReconcileModal(false)}
                >
                    <div
                        style={{
                            backgroundColor: 'white',
                            borderRadius: '16px',
                            width: '100%',
                            maxWidth: '920px',
                            maxHeight: '88vh',
                            display: 'flex',
                            flexDirection: 'column',
                            overflow: 'hidden',
                            boxShadow: '0 20px 50px rgba(0,0,0,0.25)'
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={{
                            padding: '16px 20px',
                            borderBottom: '1px solid #e2e8f0',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            backgroundColor: '#f8fafc'
                        }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <Scale size={20} color="#0f766e" />
                                <div>
                                    <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>
                                        Conciliación Bancolombia vs Lizto ({dates.start === dates.end ? dates.start : `${dates.start} → ${dates.end}`})
                                    </h3>
                                    <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>
                                        Cruce 1 a 1 por monto exacto y redondeos (±$200)
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowReconcileModal(false)}
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
                            {reconciling ? (
                                <div style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>
                                    Consultando movimientos en Lizto y cruzando con Bancolombia...
                                </div>
                            ) : reconcileError ? (
                                <div style={{
                                    padding: '14px',
                                    borderRadius: '10px',
                                    backgroundColor: '#fef2f2',
                                    color: '#991b1b',
                                    border: '1px solid #fecaca',
                                    fontSize: '0.9rem'
                                }}>
                                    {reconcileError}
                                </div>
                            ) : reconcileData ? (
                                <>
                                    <div style={{
                                        display: 'grid',
                                        gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                                        gap: '10px',
                                        marginBottom: '16px'
                                    }}>
                                        <div style={{ padding: '10px 12px', borderRadius: '10px', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0' }}>
                                            <div style={{ fontSize: '0.75rem', color: '#166534', fontWeight: 600 }}>Conciliados</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#15803d' }}>
                                                {reconcileData.summary.exact_count + reconcileData.summary.rounded_count}
                                                {reconcileData.summary.rounded_count > 0 && (
                                                    <span style={{ fontSize: '0.75rem', fontWeight: 600, marginLeft: '6px' }}>
                                                        ({reconcileData.summary.rounded_count} redondeo)
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <div style={{ padding: '10px 12px', borderRadius: '10px', backgroundColor: '#fef2f2', border: '1px solid #fecaca' }}>
                                            <div style={{ fontSize: '0.75rem', color: '#991b1b', fontWeight: 600 }}>En Lizto sin Banco</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#dc2626' }}>
                                                {reconcileData.summary.unmatched_lizto_count} (${Number(reconcileData.summary.unmatched_lizto_total || 0).toLocaleString('es-CO')})
                                            </div>
                                        </div>
                                        <div style={{ padding: '10px 12px', borderRadius: '10px', backgroundColor: '#fffbeb', border: '1px solid #fde68a' }}>
                                            <div style={{ fontSize: '0.75rem', color: '#92400e', fontWeight: 600 }}>En Banco sin Lizto</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#d97706' }}>
                                                {reconcileData.summary.unmatched_bank_count} (${Number(reconcileData.summary.unmatched_bank_total || 0).toLocaleString('es-CO')})
                                            </div>
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '14px', flexWrap: 'wrap' }}>
                                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                            {[
                                                { id: 'unmatched_lizto', label: `En Lizto sin Banco (${reconcileData.unmatched_lizto.length})` },
                                                { id: 'unmatched_bank', label: `En Banco sin Lizto (${reconcileData.unmatched_bank.length})` },
                                                { id: 'matched', label: `Conciliados (${reconcileData.matched.length})` }
                                            ].map((t) => (
                                                <button
                                                    key={t.id}
                                                    type="button"
                                                    onClick={() => setReconcileTab(t.id)}
                                                    style={{
                                                        padding: '6px 12px',
                                                        borderRadius: '8px',
                                                        border: '1px solid',
                                                        borderColor: reconcileTab === t.id ? '#0f766e' : '#cbd5e1',
                                                        backgroundColor: reconcileTab === t.id ? '#0f766e' : 'white',
                                                        color: reconcileTab === t.id ? 'white' : '#334155',
                                                        fontSize: '0.8rem',
                                                        fontWeight: 700,
                                                        cursor: 'pointer'
                                                    }}
                                                >
                                                    {t.label}
                                                </button>
                                            ))}
                                        </div>
                                        <input
                                            type="text"
                                            value={reconcileSearch}
                                            onChange={(e) => setReconcileSearch(e.target.value)}
                                            placeholder="Buscar por nombre, documento o valor..."
                                            style={{
                                                padding: '6px 10px',
                                                borderRadius: '8px',
                                                border: '1px solid #cbd5e1',
                                                fontSize: '0.8rem',
                                                minWidth: '240px',
                                                outline: 'none'
                                            }}
                                        />
                                    </div>

                                    {(() => {
                                        const q = normalizeText(reconcileSearch);
                                        const matchesQuery = (...fields) => !q || fields.some((f) => normalizeText(f).includes(q));
                                        const filteredUnmatchedLizto = reconcileData.unmatched_lizto.filter((m) =>
                                            matchesQuery(m.customer_name, m.document, m.amount, m.date)
                                        );
                                        const filteredUnmatchedBank = reconcileData.unmatched_bank.filter((b) =>
                                            matchesQuery(b.payer_name, b.reference, b.amount)
                                        );
                                        const filteredMatched = reconcileData.matched.filter((m) =>
                                            matchesQuery(m.lizto?.customer_name, m.lizto?.document, m.bank?.payer_name, m.bank?.reference, m.lizto?.amount, m.bank?.amount)
                                        );

                                        return (
                                            <>
                                    {reconcileTab === 'unmatched_lizto' && (
                                        filteredUnmatchedLizto.length === 0 ? (
                                            <div style={{ padding: '24px', textAlign: 'center', color: '#15803d', fontWeight: 600 }}>
                                                <CheckCircle2 size={24} style={{ margin: '0 auto 6px', display: 'block' }} />
                                                {reconcileData.unmatched_lizto.length === 0
                                                    ? 'Todos los movimientos de Lizto tienen soporte en Bancolombia.'
                                                    : 'Sin resultados para esa búsqueda.'}
                                            </div>
                                        ) : (
                                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
                                                <thead>
                                                    <tr style={{ backgroundColor: '#f8fafc', textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
                                                        <th style={{ padding: '8px' }}>Fecha</th>
                                                        <th style={{ padding: '8px' }}>Documento</th>
                                                        <th style={{ padding: '8px' }}>Cliente</th>
                                                        <th style={{ padding: '8px', textAlign: 'right' }}>Valor</th>
                                                        <th style={{ padding: '8px' }}>Posible coincidencia (Banco)</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {filteredUnmatchedLizto.map((m, i) => {
                                                        const rowKey = `${m.id}-${m.document}-${i}`;
                                                        return (
                                                        <tr key={rowKey} style={{ borderBottom: '1px solid #f1f5f9', verticalAlign: 'top' }}>
                                                            <td style={{ padding: '8px', color: '#475569' }}>{m.date}</td>
                                                            <td style={{ padding: '8px', fontWeight: 600, color: '#0f172a' }}>{m.document}</td>
                                                            <td style={{ padding: '8px', fontWeight: 600, color: '#334155' }}>{m.customer_name || '—'}</td>
                                                            <td style={{ padding: '8px', textAlign: 'right', fontWeight: 700, color: '#dc2626' }}>
                                                                ${Number(m.amount || 0).toLocaleString('es-CO')}
                                                            </td>
                                                            <td style={{ padding: '8px', fontSize: '0.78rem' }}>
                                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                                                    {Array.isArray(m.suggestions) && m.suggestions.length > 0 ? (
                                                                        m.suggestions.map((s) => (
                                                                            <div
                                                                                key={s.bank_id}
                                                                                style={{
                                                                                    padding: '6px 8px',
                                                                                    borderRadius: '6px',
                                                                                    backgroundColor: '#fffbeb',
                                                                                    border: '1px solid #fde68a'
                                                                                }}
                                                                            >
                                                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontWeight: 600, color: '#0f172a' }}>
                                                                                    <span>{s.payer_name || 'Sin pagador'}</span>
                                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                                                        <span style={{ color: '#b45309' }}>
                                                                                            ${Number(s.amount || 0).toLocaleString('es-CO')}
                                                                                            {s.diff !== 0 && ` (${s.diff > 0 ? '+' : ''}$${Number(s.diff).toLocaleString('es-CO')})`}
                                                                                        </span>
                                                                                        <button
                                                                                            type="button"
                                                                                            disabled={manualMatching}
                                                                                            onClick={() => handleManualReconcile(m, {
                                                                                                id: s.bank_id,
                                                                                                amount: s.amount,
                                                                                                payer_name: s.payer_name,
                                                                                                reference: s.reference,
                                                                                                dt: s.dt
                                                                                            })}
                                                                                            style={{
                                                                                                padding: '2px 8px',
                                                                                                borderRadius: '5px',
                                                                                                border: 'none',
                                                                                                backgroundColor: '#0f766e',
                                                                                                color: 'white',
                                                                                                fontSize: '0.72rem',
                                                                                                fontWeight: 700,
                                                                                                cursor: manualMatching ? 'not-allowed' : 'pointer'
                                                                                            }}
                                                                                        >
                                                                                            Conciliar
                                                                                        </button>
                                                                                    </div>
                                                                                </div>
                                                                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '2px', color: '#64748b', fontSize: '0.73rem' }}>
                                                                                    <span>
                                                                                        {s.dt ? new Date(s.dt).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit' }) : '—'}
                                                                                        {s.time_diff_min !== null && ` (±${s.time_diff_min} min)`}
                                                                                    </span>
                                                                                    {Array.isArray(s.reasons) && s.reasons.map((r) => (
                                                                                        <span
                                                                                            key={r}
                                                                                            style={{
                                                                                                backgroundColor: '#fef3c7',
                                                                                                color: '#92400e',
                                                                                                padding: '1px 5px',
                                                                                                borderRadius: '4px',
                                                                                                fontWeight: 600
                                                                                            }}
                                                                                        >
                                                                                            {r}
                                                                                        </span>
                                                                                    ))}
                                                                                </div>
                                                                            </div>
                                                                        ))
                                                                    ) : (
                                                                        <span style={{ color: '#94a3b8' }}>Sin coincidencias cercanas</span>
                                                                    )}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        )
                                    )}

                                    {reconcileTab === 'unmatched_bank' && (
                                        filteredUnmatchedBank.length === 0 ? (
                                            <div style={{ padding: '24px', textAlign: 'center', color: '#15803d', fontWeight: 600 }}>
                                                <CheckCircle2 size={24} style={{ margin: '0 auto 6px', display: 'block' }} />
                                                {reconcileData.unmatched_bank.length === 0
                                                    ? 'Todos los ingresos de Bancolombia están registrados en Lizto.'
                                                    : 'Sin resultados para esa búsqueda.'}
                                            </div>
                                        ) : (
                                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
                                                <thead>
                                                    <tr style={{ backgroundColor: '#f8fafc', textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
                                                        <th style={{ padding: '8px' }}>Fecha / Hora</th>
                                                        <th style={{ padding: '8px' }}>Pagador</th>
                                                        <th style={{ padding: '8px' }}>Referencia</th>
                                                        <th style={{ padding: '8px', textAlign: 'right' }}>Valor</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {filteredUnmatchedBank.map((b) => (
                                                        <tr key={b.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                                            <td style={{ padding: '8px', color: '#475569' }}>
                                                                {b.dt ? new Date(b.dt).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) : '—'}
                                                            </td>
                                                            <td style={{ padding: '8px', fontWeight: 600, color: '#0f172a' }}>{b.payer_name || '—'}</td>
                                                            <td style={{ padding: '8px', color: '#64748b' }}>{b.reference || '—'}</td>
                                                            <td style={{ padding: '8px', textAlign: 'right', fontWeight: 700, color: '#d97706' }}>
                                                                ${Number(b.amount || 0).toLocaleString('es-CO')}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        )
                                    )}

                                    {reconcileTab === 'matched' && (
                                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                                            <thead>
                                                <tr style={{ backgroundColor: '#f8fafc', textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
                                                    <th style={{ padding: '8px' }}>Documento Lizto</th>
                                                    <th style={{ padding: '8px' }}>Pagador Banco</th>
                                                    <th style={{ padding: '8px', textAlign: 'right' }}>Lizto</th>
                                                    <th style={{ padding: '8px', textAlign: 'right' }}>Banco</th>
                                                    <th style={{ padding: '8px', textAlign: 'center' }}>Tipo</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {filteredMatched.map((m, i) => (
                                                    <tr key={`${m.lizto.id}-${m.bank.id}-${i}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                                        <td style={{ padding: '8px', fontWeight: 600 }}>
                                                            {m.lizto.document} <span style={{ color: '#64748b', fontWeight: 400 }}>({m.lizto.date?.slice(11, 16)})</span>
                                                            {m.lizto.customer_name && (
                                                                <div style={{ fontSize: '0.75rem', fontWeight: 400, color: '#64748b' }}>
                                                                    {m.lizto.customer_name}
                                                                </div>
                                                            )}
                                                        </td>
                                                        <td style={{ padding: '8px' }}>{m.bank.payer_name || '—'}</td>
                                                        <td style={{ padding: '8px', textAlign: 'right' }}>${Number(m.lizto.amount).toLocaleString('es-CO')}</td>
                                                        <td style={{ padding: '8px', textAlign: 'right', fontWeight: 700, color: '#15803d' }}>${Number(m.bank.amount).toLocaleString('es-CO')}</td>
                                                        <td style={{ padding: '8px', textAlign: 'center' }}>
                                                            {m.match_type === 'exact' ? (
                                                                <span style={{ padding: '2px 7px', borderRadius: '999px', backgroundColor: '#dcfce7', color: '#166534', fontSize: '0.72rem', fontWeight: 700 }}>Exacto</span>
                                                            ) : m.match_type === 'manual' ? (
                                                                <span style={{ padding: '2px 7px', borderRadius: '999px', backgroundColor: '#dbeafe', color: '#1d4ed8', fontSize: '0.72rem', fontWeight: 700 }}>
                                                                    Manual{m.diff !== 0 ? ` (${m.diff > 0 ? `+${m.diff}` : m.diff})` : ''}
                                                                </span>
                                                            ) : (
                                                                <span style={{ padding: '2px 7px', borderRadius: '999px', backgroundColor: '#fef3c7', color: '#92400e', fontSize: '0.72rem', fontWeight: 700 }}>
                                                                    Redondeo ({m.diff > 0 ? `+${m.diff}` : m.diff})
                                                                </span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}
                                            </>
                                        );
                                    })()}
                                </>
                            ) : null}
                        </div>
                    </div>
                </div>
            )}

            {/* Table Section */}
            <div style={{
                backgroundColor: 'white',
                borderRadius: '16px',
                border: '1px solid #e2e8f0',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                flex: 1
            }}>
                {/* Table Header / Filters */}
                <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#f8fafc' }}>
                    <h2 style={{ fontSize: '1.125rem', fontWeight: 600, color: '#1e293b', margin: 0 }}>Registro de Pagos</h2>
                    <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                        <Filter className="w-4 h-4 text-gray-500" />
                        <select
                            value={directionFilter}
                            onChange={(e) => { setDirectionFilter(e.target.value); setPage(1); }}
                            style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.875rem', outline: 'none' }}
                        >
                            <option value="">Entradas y salidas</option>
                            <option value="incoming">Solo ingresos</option>
                            <option value="outgoing">Solo salidas</option>
                        </select>
                    </div>
                </div>

                {/* Table Content */}
                <div style={{ overflowX: 'auto', flex: 1 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                        <thead style={{ backgroundColor: '#f1f5f9', color: '#475569' }}>
                            <tr>
                                <th style={{ padding: '12px 20px', fontWeight: 600 }}>Fecha Notificación</th>
                                <th style={{ padding: '12px 20px', fontWeight: 600 }}>Pagador</th>
                                <th style={{ padding: '12px 20px', fontWeight: 600 }}>Monto</th>
                                <th style={{ padding: '12px 20px', fontWeight: 600 }}>Movimiento</th>
                                <th style={{ padding: '12px 20px', fontWeight: 600 }}>Banco</th>
                                <th style={{ padding: '12px 20px', fontWeight: 600 }}>Referencia</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading ? (
                                <tr>
                                    <td colSpan="6" style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>Cargando pagos...</td>
                                </tr>
                            ) : payments.length === 0 ? (
                                <tr>
                                    <td colSpan="6" style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>No se encontraron registros para los filtros seleccionados</td>
                                </tr>
                            ) : (
                                payments.map((payment) => {
                                    const isOutgoing = payment.direction === 'outgoing';
                                    return (
                                        <tr key={payment.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                            <td style={{ padding: '12px 20px' }}>
                                                <div style={{ fontWeight: 500, color: '#334155' }}>{new Date(payment.payment_date).toLocaleDateString('es-CO')}</div>
                                                <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{new Date(payment.payment_date).toLocaleTimeString('es-CO')}</div>
                                            </td>
                                            <td style={{ padding: '12px 20px', color: '#334155', fontWeight: 500 }}>
                                                {payment.payer_name || 'Desconocido'}
                                            </td>
                                            <td style={{ padding: '12px 20px', fontWeight: 600, color: '#0f172a' }}>
                                                <span style={{ color: isOutgoing ? '#be123c' : '#047857' }}>
                                                    {isOutgoing ? '-' : '+'}${parseFloat(payment.amount || 0).toLocaleString('es-CO')}
                                                </span>
                                            </td>
                                            <td style={{ padding: '12px 20px' }}>
                                                <span style={{
                                                    display: 'inline-flex', alignItems: 'center', gap: '4px',
                                                    backgroundColor: isOutgoing ? '#fff1f2' : '#ecfdf5',
                                                    color: isOutgoing ? '#be123c' : '#047857',
                                                    padding: '4px 8px', borderRadius: '9999px',
                                                    fontSize: '0.75rem', fontWeight: 600
                                                }}>
                                                    {isOutgoing ? <ArrowUpRight size={13} /> : <ArrowDownLeft size={13} />}
                                                    {isOutgoing ? 'Salida' : 'Entrada'}
                                                </span>
                                            </td>
                                            <td style={{ padding: '12px 20px', color: '#64748b' }}>
                                                {payment.bank || 'N/A'}
                                            </td>
                                            <td style={{ padding: '12px 20px', color: '#64748b', fontSize: '0.8rem', fontFamily: 'monospace' }}>
                                                {payment.reference || 'N/A'}
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Pagination */}
                {!isLoading && totalPages > 0 && (
                    <div style={{ padding: '16px 20px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#f8fafc' }}>
                        <div style={{ fontSize: '0.875rem', color: '#64748b' }}>
                            Mostrando {(page - 1) * limit + 1} a {Math.min(page * limit, totalItems)} de {totalItems} registros
                        </div>
                        <div style={{ display: 'flex', gap: '8px' }}>
                            <button 
                                disabled={page === 1}
                                onClick={() => setPage(p => Math.max(1, p - 1))}
                                style={{ padding: '6px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: page === 1 ? '#f1f5f9' : 'white', cursor: page === 1 ? 'not-allowed' : 'pointer' }}
                            >
                                <ChevronLeft className="w-4 h-4 text-gray-600" />
                            </button>
                            <span style={{ display: 'flex', alignItems: 'center', padding: '0 8px', fontSize: '0.875rem', fontWeight: 500, color: '#334155' }}>
                                Página {page} de {totalPages}
                            </span>
                            <button 
                                disabled={page === totalPages}
                                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                                style={{ padding: '6px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: page === totalPages ? '#f1f5f9' : 'white', cursor: page === totalPages ? 'not-allowed' : 'pointer' }}
                            >
                                <ChevronRight className="w-4 h-4 text-gray-600" />
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

const KPICard = ({ title, value, icon, color, subtitle }) => {
    const colors = {
        blue: { bg: '#eff6ff', text: '#2563eb' },
        emerald: { bg: '#ecfdf5', text: '#059669' },
        rose: { bg: '#fff1f2', text: '#e11d48' },
        orange: { bg: '#fff7ed', text: '#ea580c' },
        purple: { bg: '#faf5ff', text: '#9333ea' }
    };
    const theme = colors[color] || colors.blue;

    return (
        <div style={{
            backgroundColor: 'white',
            borderRadius: '12px',
            padding: '12px 14px',
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
            border: '1px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            gap: '12px'
        }}>
            <div style={{
                padding: '9px',
                borderRadius: '10px',
                backgroundColor: theme.bg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
            }}>
                {React.cloneElement(icon, { style: { color: theme.text, width: '20px', height: '20px' } })}
            </div>
            <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', lineHeight: 1.2 }}>{title}</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 700, color: '#1e293b', lineHeight: 1.25, marginTop: '2px' }}>{value}</div>
                {subtitle && <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>{subtitle}</div>}
            </div>
        </div>
    );
};

export default PaymentsDashboard;
