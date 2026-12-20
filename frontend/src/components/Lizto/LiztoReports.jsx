import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    FileSpreadsheet,
    Lock,
    Eye,
    EyeOff,
    RefreshCw,
    Download,
    Search,
    LogOut,
    KeyRound,
    AlertCircle,
    Info,
    ChevronDown,
    ChevronRight,
    Building2,
    MessageSquare,
    Send,
    X,
    Link2
} from 'lucide-react';
import apiFetch from '../../utils/api';
import { useTenant } from '../../hooks/useTenant';
import { useAuth } from '../../hooks/useAuth';
import './LiztoReports.css';

const fmtMoney = (val) =>
    new Intl.NumberFormat('es-CO', {
        style: 'currency',
        currency: 'COP',
        maximumFractionDigits: 0
    }).format(val || 0);

const fmtDate = (dt) => {
    if (!dt) return '—';
    const [datePart, timePart] = String(dt).split(' ');
    const [y, m, d] = datePart.split('-');
    if (!y || !m || !d) return dt;
    return timePart ? `${d}/${m}/${y} ${timePart.slice(0, 5)}` : `${d}/${m}/${y}`;
};

const isoDaysAgo = (days) => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const extractPhoneDigits = (record) => {
    if (!record) return '';
    if (record.whatsapp_url) {
        const match = String(record.whatsapp_url).match(/wa\.me\/(\d+)/i);
        if (match && match[1]) return match[1];
    }
    const raw = String(record.cellphone_raw || record.cellphone || record.phone || '').replace(/\D+/g, '');
    if (!raw) return '';
    if (raw.length === 10) return `57${raw}`;
    return raw;
};

const LiztoReports = ({ isMobile, onOpenConversation, onSendTemplate }) => {
    const { currentTenant } = useTenant();
    const tenantSlug = currentTenant?.slug || 'cali';

    // Auth / setup state
    const [statusLoading, setStatusLoading] = useState(true);
    const [configured, setConfigured] = useState(false);
    const [connectedEmail, setConnectedEmail] = useState('');
    const [serviceOnline, setServiceOnline] = useState(true);
    const [showCredentialForm, setShowCredentialForm] = useState(false);

    // Login form
    const [emailInput, setEmailInput] = useState('');
    const [passwordInput, setPasswordInput] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [savingCreds, setSavingCreds] = useState(false);

    // Locations & filters
    const [locations, setLocations] = useState([]);
    const [locationId, setLocationId] = useState('');
    const [staff, setStaff] = useState([]);
    const [staffLoading, setStaffLoading] = useState(false);
    const [staffId, setStaffId] = useState('');
    const [dateFrom, setDateFrom] = useState(() => isoDaysAgo(7));
    const [dateTo, setDateTo] = useState(() => isoDaysAgo(0));

    // Report data
    const [data, setData] = useState(null);
    const [querying, setQuerying] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [mode, setMode] = useState('grouped'); // 'grouped' | 'detail'
    const [localSearch, setLocalSearch] = useState('');
    const [localStaffFilter, setLocalStaffFilter] = useState('');
    const [sortBy, setSortBy] = useState('last_visit_desc');
    const [expandedIds, setExpandedIds] = useState(() => new Set());
    const [selectedContacts, setSelectedContacts] = useState(() => new Map()); // phone -> { phone, name }

    // Report tab & Ventas por Cliente (Valor / Servicio)
    const [reportTab, setReportTab] = useState('staff'); // 'staff' | 'customer'
    const [custDateFrom, setCustDateFrom] = useState(() => isoDaysAgo(7));
    const [custDateTo, setCustDateTo] = useState(() => isoDaysAgo(0));
    const [custMinTotal, setCustMinTotal] = useState('200000');
    const [custMaxTotal, setCustMaxTotal] = useState('');
    const [custServiceQuery, setCustServiceQuery] = useState('');
    const [custData, setCustData] = useState(null);
    const [custQuerying, setCustQuerying] = useState(false);
    const [custLocalSearch, setCustLocalSearch] = useState('');
    const [custExpandedIds, setCustExpandedIds] = useState(() => new Set());

    // Messages
    const [errorMsg, setErrorMsg] = useState('');
    const [infoMsg, setInfoMsg] = useState('');

    // Lizto <-> CRM sede mapping modal
    const { user } = useAuth();
    const [showMappingModal, setShowMappingModal] = useState(false);
    const [mappingDraft, setMappingDraft] = useState({});
    const [savingMappings, setSavingMappings] = useState(false);

    const authorizedTenants = useMemo(() => {
        if (Array.isArray(user?.tenants) && user.tenants.length > 0) return user.tenants;
        return currentTenant ? [currentTenant] : [];
    }, [user, currentTenant]);

    const openMappingModal = async () => {
        setShowMappingModal(true);
        try {
            const res = await apiFetch('/api/lizto/tenant-mappings');
            if (res.ok) {
                const json = await res.json();
                const mapObj = {};
                (json.mappings || []).forEach((m) => {
                    mapObj[m.tenant_slug] = String(m.lizto_location_id || '');
                });
                setMappingDraft(mapObj);
            }
        } catch (_) {}
    };

    const handleSaveMappings = async () => {
        setSavingMappings(true);
        try {
            const payload = authorizedTenants.map((t) => {
                const locId = mappingDraft[t.slug] ? Number(mappingDraft[t.slug]) : null;
                const locObj = locId ? locations.find((l) => Number(l.id) === locId) : null;
                return {
                    tenant_slug: t.slug,
                    lizto_location_id: locId,
                    lizto_location_name: locObj?.name || null
                };
            });
            const res = await apiFetch('/api/lizto/tenant-mappings', {
                method: 'PUT',
                body: JSON.stringify({ mappings: payload })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudieron guardar los vínculos');
            if (tenantSlug && mappingDraft[tenantSlug]) {
                setLocationId(String(mappingDraft[tenantSlug]));
            }
            setInfoMsg('Vínculos entre sedes del CRM y Lizto guardados.');
            setShowMappingModal(false);
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setSavingMappings(false);
        }
    };

    const loadStaff = useCallback(async (locId, refresh = false) => {
        if (!locId) return;
        setStaffLoading(true);
        try {
            const params = new URLSearchParams({ location_id: String(locId) });
            if (refresh) params.set('refresh', 'true');
            const res = await apiFetch(`/api/lizto/staff?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) {
                if (json?.needs_credentials) {
                    setConfigured(false);
                    setShowCredentialForm(true);
                    setErrorMsg(json.error || 'Conecta tu cuenta de Lizto.');
                    return;
                }
                throw new Error(json.error || 'Error cargando especialistas.');
            }
            setStaff(json.items || []);
        } catch (err) {
            setStaff([]);
            setInfoMsg(
                `${err.message} Igual puedes hacer clic en "Consultar" para traer todos los registros y filtrar localmente.`
            );
        } finally {
            setStaffLoading(false);
        }
    }, []);

    const loadStatus = useCallback(async () => {
        setStatusLoading(true);
        setErrorMsg('');
        setInfoMsg('');
        setData(null);
        setExpandedIds(new Set());
        try {
            const res = await apiFetch('/api/lizto/status');
            const json = await res.json();
            if (!res.ok) {
                throw new Error(json.error || 'No se pudo verificar el estado de Lizto.');
            }
            const locs = json.locations || [];
            setLocations(locs);
            setServiceOnline(json.service_online !== false);
            const defaultLoc = json.default_location_id || locs[0]?.id || '';
            setLocationId(defaultLoc ? String(defaultLoc) : '');
            if (json.today) {
                setDateTo(json.today);
            }
            if (json.configured) {
                setConfigured(true);
                setConnectedEmail(json.email || '');
                setShowCredentialForm(false);
                if (defaultLoc) {
                    loadStaff(defaultLoc, false);
                }
            } else {
                setConfigured(false);
                setConnectedEmail('');
                setShowCredentialForm(true);
            }
        } catch (err) {
            setErrorMsg(err.message);
            setServiceOnline(false);
        } finally {
            setStatusLoading(false);
        }
    }, [loadStaff]);

    useEffect(() => {
        loadStatus();
    }, [tenantSlug, loadStatus]);

    const handleSaveCredentials = async (e) => {
        e.preventDefault();
        setErrorMsg('');
        setInfoMsg('');
        if (!emailInput.trim() || !passwordInput) {
            setErrorMsg('Ingresa tu correo y contraseña de Lizto.');
            return;
        }
        setSavingCreds(true);
        try {
            const res = await apiFetch('/api/lizto/credentials', {
                method: 'POST',
                body: JSON.stringify({
                    email: emailInput.trim(),
                    password: passwordInput,
                    location_id: locationId ? Number(locationId) : undefined
                })
            });
            const json = await res.json();
            if (!res.ok) {
                throw new Error(json.error || 'No se pudo validar tu cuenta de Lizto.');
            }
            setConfigured(true);
            setConnectedEmail(json.email || emailInput.trim());
            setPasswordInput('');
            setShowCredentialForm(false);
            setServiceOnline(true);
            const locs = json.locations || locations;
            if (json.locations?.length) setLocations(json.locations);
            const nextLoc = json.default_location_id || locs[0]?.id || locationId;
            if (nextLoc) {
                setLocationId(String(nextLoc));
                loadStaff(nextLoc, false);
            }
            if (json.today) setDateTo(json.today);
            setInfoMsg('Cuenta Lizto conectada y guardada de forma cifrada.');
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setSavingCreds(false);
        }
    };

    const handleDisconnect = async () => {
        if (!window.confirm('¿Deseas desconectar y borrar tus credenciales de Lizto guardadas para esta sede?')) {
            return;
        }
        setErrorMsg('');
        setInfoMsg('');
        try {
            await apiFetch('/api/lizto/credentials', { method: 'DELETE' });
            setConfigured(false);
            setConnectedEmail('');
            setData(null);
            setStaff([]);
            setEmailInput('');
            setPasswordInput('');
            setShowCredentialForm(true);
        } catch (err) {
            setErrorMsg(err.message);
        }
    };

    const runQuery = async (refresh = false) => {
        setErrorMsg('');
        setInfoMsg('');
        if (!dateFrom || !dateTo) {
            setErrorMsg('Selecciona las fechas Desde y Hasta.');
            return;
        }
        setQuerying(true);
        try {
            const params = new URLSearchParams({
                from: dateFrom,
                to: dateTo
            });
            if (locationId) params.set('location_id', String(locationId));
            if (staffId) params.set('staff_id', String(staffId));
            if (refresh) params.set('refresh', 'true');

            const res = await apiFetch(`/api/lizto/clients?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) {
                if (json?.needs_credentials) {
                    setConfigured(false);
                    setShowCredentialForm(true);
                }
                throw new Error(json.error || 'Error consultando el reporte en Lizto.');
            }
            setData(json);
            setExpandedIds(new Set());
            setSelectedContacts(new Map());
            setLocalStaffFilter('');
            if (json.summary?.truncated) {
                setInfoMsg(
                    'El rango consultado es muy amplio y se alcanzó el límite de páginas. Reduce el rango de fechas para ver el 100% de registros.'
                );
            } else if (json.summary?.aggregated_by_staff) {
                setInfoMsg(
                    `Lizto pidió exportar el reporte general, así que se consultaron y agruparon automáticamente ${json.summary.staff_queried_count} especialistas para mostrarte el total por cliente.`
                );
            } else if (json.cached) {
                setInfoMsg('Mostrando resultado en caché (5 min) para cuidar el límite de peticiones de Lizto.');
            }
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setQuerying(false);
        }
    };

    const handleExportCsv = async () => {
        if (!data || !data.summary?.raw_rows) return;
        setExporting(true);
        setErrorMsg('');
        try {
            const params = new URLSearchParams({
                from: dateFrom,
                to: dateTo,
                mode
            });
            if (locationId) params.set('location_id', String(locationId));
            if (staffId) params.set('staff_id', String(staffId));

            const res = await apiFetch(`/api/lizto/clients/export?${params.toString()}`);
            if (!res.ok) {
                const errJson = await res.json().catch(() => ({}));
                throw new Error(errJson.error || 'No se pudo exportar el CSV.');
            }
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = mode === 'detail'
                ? `lizto_detalle_${dateFrom}_${dateTo}.csv`
                : `lizto_clientes_unicos_${dateFrom}_${dateTo}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.URL.revokeObjectURL(url);
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setExporting(false);
        }
    };

    const applyPreset = (preset) => {
        const today = isoDaysAgo(0);
        if (preset === 'month') {
            const now = new Date();
            const y = now.getFullYear();
            const m = String(now.getMonth() + 1).padStart(2, '0');
            setDateFrom(`${y}-${m}-01`);
            setDateTo(today);
            return;
        }
        setDateFrom(isoDaysAgo(Number(preset)));
        setDateTo(today);
    };

    const toggleExpand = (id) => {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const toggleSelectContact = (record) => {
        const phone = extractPhoneDigits(record);
        if (!phone) return;
        setSelectedContacts((prev) => {
            const next = new Map(prev);
            if (next.has(phone)) {
                next.delete(phone);
            } else {
                next.set(phone, { phone, name: record.customer_name || phone });
            }
            return next;
        });
    };

    const clearSelection = () => setSelectedContacts(new Map());

    const localStaffOptions = useMemo(() => {
        if (!data?.details) return [];
        const names = new Set();
        data.details.forEach((r) => {
            if (r.staff_name) names.add(r.staff_name);
        });
        return Array.from(names).sort((a, b) => a.localeCompare(b, 'es'));
    }, [data]);

    const filteredCustomers = useMemo(() => {
        if (!data?.customers) return [];
        const q = localSearch.trim().toLowerCase();
        const items = data.customers.filter((c) => {
            if (localStaffFilter && !(c.specialists || []).includes(localStaffFilter)) {
                return false;
            }
            if (!q) return true;
            return (
                String(c.customer_name || '').toLowerCase().includes(q) ||
                String(c.customer_identification || '').toLowerCase().includes(q) ||
                String(c.cellphone || '').toLowerCase().includes(q) ||
                String(c.services_summary || '').toLowerCase().includes(q) ||
                (c.specialists || []).join(' ').toLowerCase().includes(q)
            );
        });

        items.sort((a, b) => {
            switch (sortBy) {
                case 'last_visit_asc':
                    return String(a.last_visit || '').localeCompare(String(b.last_visit || ''));
                case 'name_asc':
                    return String(a.customer_name || '').localeCompare(String(b.customer_name || ''), 'es');
                case 'visits_desc':
                    return (b.visit_count || 0) - (a.visit_count || 0);
                case 'total_desc':
                    return (b.total_spent || 0) - (a.total_spent || 0);
                case 'last_visit_desc':
                default:
                    return String(b.last_visit || '').localeCompare(String(a.last_visit || ''));
            }
        });
        return items;
    }, [data, localSearch, localStaffFilter, sortBy]);

    const filteredDetails = useMemo(() => {
        if (!data?.details) return [];
        const q = localSearch.trim().toLowerCase();
        const items = data.details.filter((r) => {
            if (localStaffFilter && r.staff_name !== localStaffFilter) {
                return false;
            }
            if (!q) return true;
            return (
                String(r.customer_name || '').toLowerCase().includes(q) ||
                String(r.customer_identification || '').toLowerCase().includes(q) ||
                String(r.cellphone || '').toLowerCase().includes(q) ||
                String(r.item_name || '').toLowerCase().includes(q) ||
                String(r.staff_name || '').toLowerCase().includes(q)
            );
        });

        items.sort((a, b) => {
            switch (sortBy) {
                case 'last_visit_asc':
                    return String(a.transaction_date || '').localeCompare(String(b.transaction_date || ''));
                case 'name_asc':
                    return String(a.customer_name || '').localeCompare(String(b.customer_name || ''), 'es');
                case 'total_desc':
                    return (b.transaction_total || 0) - (a.transaction_total || 0);
                case 'last_visit_desc':
                default:
                    return String(b.transaction_date || '').localeCompare(String(a.transaction_date || ''));
            }
        });
        return items;
    }, [data, localSearch, localStaffFilter, sortBy]);

    const activeLocationName = useMemo(() => {
        const found = locations.find((l) => String(l.id) === String(locationId));
        return found?.name || currentTenant?.name || tenantSlug.toUpperCase();
    }, [locations, locationId, currentTenant, tenantSlug]);

    const visibleSelectableContacts = useMemo(() => {
        const list = mode === 'grouped' ? filteredCustomers : filteredDetails;
        const map = new Map();
        list.forEach((item) => {
            const phone = extractPhoneDigits(item);
            if (phone && !map.has(phone)) {
                map.set(phone, { phone, name: item.customer_name || phone });
            }
        });
        return map;
    }, [mode, filteredCustomers, filteredDetails]);

    const allVisibleSelected = useMemo(() => {
        if (visibleSelectableContacts.size === 0) return false;
        for (const phone of visibleSelectableContacts.keys()) {
            if (!selectedContacts.has(phone)) return false;
        }
        return true;
    }, [visibleSelectableContacts, selectedContacts]);

    const toggleSelectAllVisible = () => {
        setSelectedContacts((prev) => {
            const next = new Map(prev);
            if (allVisibleSelected) {
                for (const phone of visibleSelectableContacts.keys()) {
                    next.delete(phone);
                }
            } else {
                for (const [phone, info] of visibleSelectableContacts.entries()) {
                    next.set(phone, info);
                }
            }
            return next;
        });
    };

    const handleSendTemplateToSelected = () => {
        const contacts = Array.from(selectedContacts.values());
        const phones = contacts.map((c) => c.phone);
        if (phones.length === 0) return;
        if (typeof onSendTemplate === 'function') {
            onSendTemplate(phones, contacts);
        }
    };

    const handleOpenSingleSelectedChat = () => {
        const first = Array.from(selectedContacts.values())[0];
        if (!first) return;
        if (typeof onOpenConversation === 'function') {
            onOpenConversation(first.phone, first.name);
        }
    };

    const runCustomerQuery = async () => {
        if (!custDateFrom || !custDateTo) return;
        const diffDays = Math.round((new Date(custDateTo) - new Date(custDateFrom)) / 86400000);
        if (diffDays < 0) {
            setErrorMsg('La fecha "Desde" no puede ser posterior a "Hasta".');
            return;
        }
        if (diffDays > 31) {
            setErrorMsg('El rango máximo para Ventas por Cliente es de 31 días (1 mes). Consulta mes a mes o por quincenas.');
            return;
        }
        setErrorMsg('');
        setInfoMsg('');
        setCustQuerying(true);
        setCustExpandedIds(new Set());
        try {
            const params = new URLSearchParams({
                from: custDateFrom,
                to: custDateTo,
                min_total: custMinTotal !== '' ? String(Number(custMinTotal) || 0) : '0',
                service: custServiceQuery.trim(),
                enrich_phones: 'true'
            });
            if (locationId) params.set('location_id', String(locationId));
            if (custMaxTotal !== '' && Number(custMaxTotal) > 0) {
                params.set('max_total', String(Number(custMaxTotal)));
            }
            const res = await apiFetch(`/api/lizto/reports/sales-by-customer?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) {
                if (res.status === 401 || res.status === 422 || json.needs_credentials) {
                    setShowCredentialForm(true);
                }
                setErrorMsg(json.error || json.detail || 'Error consultando ventas por cliente.');
                return;
            }
            setCustData(json);
            if (!json.customers || json.customers.length === 0) {
                setInfoMsg('No se encontraron clientes con esos filtros.');
            }
        } catch (err) {
            setErrorMsg(err.message || 'Error consultando ventas por cliente.');
        } finally {
            setCustQuerying(false);
        }
    };

    const applyCustPreset = (days) => {
        if (days === 'month') {
            const now = new Date();
            const first = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
            setCustDateFrom(first);
            setCustDateTo(isoDaysAgo(0));
            return;
        }
        setCustDateFrom(isoDaysAgo(days));
        setCustDateTo(isoDaysAgo(0));
    };

    const filteredCustomerSales = useMemo(() => {
        const list = custData?.customers || [];
        const q = custLocalSearch.trim().toLowerCase();
        if (!q) return list;
        return list.filter((c) => (
            (c.customer_name || '').toLowerCase().includes(q) ||
            (c.customer_identification || '').toLowerCase().includes(q) ||
            (c.cellphone || '').toLowerCase().includes(q) ||
            (c.services_summary || '').toLowerCase().includes(q) ||
            (c.specialists || []).some((s) => s.toLowerCase().includes(q))
        ));
    }, [custData, custLocalSearch]);

    const custSelectableContacts = useMemo(() => {
        const map = new Map();
        for (const c of filteredCustomerSales) {
            const phone = extractPhoneDigits(c);
            if (phone) {
                map.set(phone, { phone, name: c.customer_name || phone });
            }
        }
        return map;
    }, [filteredCustomerSales]);

    const allCustVisibleSelected = useMemo(() => {
        if (custSelectableContacts.size === 0) return false;
        for (const phone of custSelectableContacts.keys()) {
            if (!selectedContacts.has(phone)) return false;
        }
        return true;
    }, [custSelectableContacts, selectedContacts]);

    const toggleSelectAllCustVisible = () => {
        setSelectedContacts((prev) => {
            const next = new Map(prev);
            if (allCustVisibleSelected) {
                for (const phone of custSelectableContacts.keys()) {
                    next.delete(phone);
                }
            } else {
                for (const [phone, info] of custSelectableContacts.entries()) {
                    next.set(phone, info);
                }
            }
            return next;
        });
    };

    const toggleCustExpand = (cid) => {
        setCustExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(cid)) next.delete(cid);
            else next.add(cid);
            return next;
        });
    };

    if (statusLoading) {
        return (
            <div className={`lizto-module ${isMobile ? 'is-mobile' : ''}`}>
                <div className="lizto-container">
                    <div className="lizto-card lizto-empty">
                        <RefreshCw size={22} className="lizto-spin" style={{ marginBottom: 8 }} />
                        <div>Cargando módulo Reportes Lizto...</div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className={`lizto-module ${isMobile ? 'is-mobile' : ''}`}>
            <div className="lizto-container">
                {/* Header */}
                <header className="lizto-header">
                    <div className="lizto-brand">
                        <div className="lizto-brand-icon">
                            <FileSpreadsheet size={22} />
                        </div>
                        <div>
                            <h1 className="lizto-title">Reportes Lizto</h1>
                            <p className="lizto-subtitle">
                                Clientes únicos por especialista, visitas y facturación desde Lizto
                            </p>
                        </div>
                    </div>
                    <div className="lizto-header-actions">
                        <span className="lizto-badge">
                            <Building2 size={14} />
                            {activeLocationName}
                        </span>
                        {configured && connectedEmail && (
                            <>
                                <span className="lizto-badge lizto-badge-muted" title="Cuenta Lizto conectada">
                                    {connectedEmail}
                                </span>
                                <button
                                    type="button"
                                    className="lizto-btn lizto-btn-outline lizto-btn-sm"
                                    onClick={openMappingModal}
                                    title="Vincular sedes de Lizto con sedes del CRM"
                                >
                                    <Link2 size={14} />
                                    {!isMobile && 'Vincular a CRM'}
                                </button>
                                <button
                                    type="button"
                                    className="lizto-btn lizto-btn-outline lizto-btn-sm"
                                    onClick={() => {
                                        setEmailInput(connectedEmail);
                                        setPasswordInput('');
                                        setShowCredentialForm((v) => !v);
                                    }}
                                    title="Actualizar credenciales Lizto"
                                >
                                    <KeyRound size={14} />
                                    {!isMobile && 'Cambiar cuenta'}
                                </button>
                                <button
                                    type="button"
                                    className="lizto-btn lizto-btn-danger-outline lizto-btn-sm"
                                    onClick={handleDisconnect}
                                    title="Desconectar cuenta Lizto"
                                >
                                    <LogOut size={14} />
                                    {!isMobile && 'Salir'}
                                </button>
                            </>
                        )}
                    </div>
                </header>

                {!serviceOnline && (
                    <div className="lizto-alert lizto-alert-error">
                        <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>
                            El microservicio de Lizto no responde en este momento. Asegúrate de tenerlo activo e intenta nuevamente.
                        </span>
                    </div>
                )}

                {errorMsg && (
                    <div className="lizto-alert lizto-alert-error">
                        <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>{errorMsg}</span>
                    </div>
                )}

                {infoMsg && (
                    <div className="lizto-alert lizto-alert-info">
                        <Info size={18} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>{infoMsg}</span>
                    </div>
                )}

                {/* One-time credential connection card */}
                {(!configured || showCredentialForm) && (
                    <div className="lizto-auth-wrapper">
                        <div className="lizto-auth-card">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                                <div className="lizto-brand-icon" style={{ width: 38, height: 38 }}>
                                    <Lock size={18} />
                                </div>
                                <div>
                                    <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                                        {configured ? 'Actualizar cuenta Lizto' : 'Conectar tu cuenta de Lizto'}
                                    </h2>
                                    <div style={{ fontSize: 12.5, color: '#64748b' }}>
                                        Sede: <strong>{activeLocationName}</strong>
                                    </div>
                                </div>
                            </div>

                            <p style={{ fontSize: 13.5, color: '#475569', margin: '10px 0 18px' }}>
                                Ingresa tu usuario y contraseña de Lizto <strong>una sola vez</strong> para consultar los reportes desde el CRM.
                            </p>

                            <form onSubmit={handleSaveCredentials} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                <div className="lizto-field">
                                    <label htmlFor="liztoEmail">Correo de Lizto</label>
                                    <input
                                        id="liztoEmail"
                                        type="email"
                                        autoComplete="username"
                                        placeholder="tu_correo@ejemplo.com"
                                        value={emailInput}
                                        onChange={(e) => setEmailInput(e.target.value)}
                                        required
                                    />
                                </div>

                                <div className="lizto-field">
                                    <label htmlFor="liztoPassword">Contraseña de Lizto</label>
                                    <div className="lizto-input-wrap">
                                        <input
                                            id="liztoPassword"
                                            type={showPassword ? 'text' : 'password'}
                                            autoComplete="current-password"
                                            placeholder="••••••••"
                                            value={passwordInput}
                                            onChange={(e) => setPasswordInput(e.target.value)}
                                            style={{ paddingRight: 38 }}
                                            required
                                        />
                                        <button
                                            type="button"
                                            className="lizto-input-toggle"
                                            onClick={() => setShowPassword((v) => !v)}
                                            aria-label="Mostrar u ocultar contraseña"
                                        >
                                            {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                        </button>
                                    </div>
                                </div>

                                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                                    <button
                                        type="submit"
                                        className="lizto-btn lizto-btn-primary"
                                        style={{ flex: 1 }}
                                        disabled={savingCreds}
                                    >
                                        {savingCreds ? (
                                            <>
                                                <RefreshCw size={15} className="lizto-spin" />
                                                Validando...
                                            </>
                                        ) : (
                                            'Guardar y conectar'
                                        )}
                                    </button>
                                    {configured && (
                                        <button
                                            type="button"
                                            className="lizto-btn lizto-btn-outline"
                                            onClick={() => setShowCredentialForm(false)}
                                        >
                                            Cancelar
                                        </button>
                                    )}
                                </div>
                            </form>

                            <div className="lizto-auth-note">
                                <Lock size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                                <span>
                                    Tus credenciales se validan directamente con Lizto y se guardan cifradas (AES-256) solo para tu usuario en esta sede.
                                </span>
                            </div>
                        </div>
                    </div>
                )}

                {/* Main Report UI */}
                {configured && !showCredentialForm && (
                    <>
                        <div className="lizto-tabs" style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
                            <button
                                type="button"
                                className={`lizto-btn ${reportTab === 'staff' ? 'lizto-btn-primary' : 'lizto-btn-outline'}`}
                                onClick={() => setReportTab('staff')}
                            >
                                Por Especialista
                            </button>
                            <button
                                type="button"
                                className={`lizto-btn ${reportTab === 'customer' ? 'lizto-btn-primary' : 'lizto-btn-outline'}`}
                                onClick={() => setReportTab('customer')}
                            >
                                Ventas por Cliente (Valor / Servicio)
                            </button>
                        </div>

                        {reportTab === 'staff' && (
                        <>
                        <section className="lizto-card">
                            <form
                                className={`lizto-filters-grid ${locations.length > 1 ? 'with-location' : ''}`}
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    runQuery(false);
                                }}
                            >
                                {locations.length > 1 && (
                                    <div className="lizto-field">
                                        <label htmlFor="liztoLocation">Sede</label>
                                        <select
                                            id="liztoLocation"
                                            value={locationId}
                                            onChange={(e) => {
                                                const next = e.target.value;
                                                setLocationId(next);
                                                setStaffId('');
                                                setData(null);
                                                loadStaff(next, false);
                                            }}
                                        >
                                            {locations.map((loc) => (
                                                <option key={loc.id} value={String(loc.id)}>
                                                    {loc.name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )}

                                <div className="lizto-field">
                                    <label htmlFor="liztoStaff">Especialista</label>
                                    <select
                                        id="liztoStaff"
                                        value={staffId}
                                        disabled={staffLoading}
                                        onChange={(e) => setStaffId(e.target.value)}
                                    >
                                        <option value="">
                                            {staffLoading
                                                ? 'Cargando especialistas...'
                                                : `Todos los especialistas${staff.length ? ` (${staff.length})` : ''}`}
                                        </option>
                                        {staff.map((s) => (
                                            <option key={s.id} value={String(s.id)}>
                                                {s.full_name}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="lizto-field">
                                    <label htmlFor="liztoFrom">Desde</label>
                                    <input
                                        id="liztoFrom"
                                        type="date"
                                        value={dateFrom}
                                        onChange={(e) => setDateFrom(e.target.value)}
                                        required
                                    />
                                </div>

                                <div className="lizto-field">
                                    <label htmlFor="liztoTo">Hasta</label>
                                    <input
                                        id="liztoTo"
                                        type="date"
                                        value={dateTo}
                                        onChange={(e) => setDateTo(e.target.value)}
                                        required
                                    />
                                </div>

                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button
                                        type="submit"
                                        className="lizto-btn lizto-btn-primary"
                                        disabled={querying}
                                    >
                                        {querying ? (
                                            <>
                                                <RefreshCw size={15} className="lizto-spin" />
                                                Consultando...
                                            </>
                                        ) : (
                                            'Consultar'
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        className="lizto-btn lizto-btn-outline"
                                        title="Refrescar sin caché"
                                        disabled={querying}
                                        onClick={() => runQuery(true)}
                                    >
                                        <RefreshCw size={15} className={querying ? 'lizto-spin' : ''} />
                                    </button>
                                </div>
                            </form>

                            <div className="lizto-presets">
                                <span>Rango rápido:</span>
                                <button type="button" className="lizto-chip" onClick={() => applyPreset(0)}>
                                    Hoy
                                </button>
                                <button type="button" className="lizto-chip" onClick={() => applyPreset(7)}>
                                    Últimos 7 días
                                </button>
                                <button type="button" className="lizto-chip" onClick={() => applyPreset(30)}>
                                    Últimos 30 días
                                </button>
                                <button type="button" className="lizto-chip" onClick={() => applyPreset(90)}>
                                    Últimos 90 días
                                </button>
                                <button type="button" className="lizto-chip" onClick={() => applyPreset('month')}>
                                    Este mes
                                </button>
                            </div>
                        </section>

                        {data?.summary && (
                            <section className="lizto-stats-grid">
                                <div className="lizto-stat">
                                    <div className="lizto-stat-label">Clientes únicos</div>
                                    <div className="lizto-stat-value">{data.summary.unique_customers}</div>
                                </div>
                                <div className="lizto-stat">
                                    <div className="lizto-stat-label">Total visitas</div>
                                    <div className="lizto-stat-value">{data.summary.total_visits}</div>
                                </div>
                                <div className="lizto-stat">
                                    <div className="lizto-stat-label">Servicios / productos</div>
                                    <div className="lizto-stat-value">{data.summary.total_items}</div>
                                </div>
                                <div className="lizto-stat">
                                    <div className="lizto-stat-label">Total facturado</div>
                                    <div className="lizto-stat-value">{fmtMoney(data.summary.total_amount)}</div>
                                </div>
                            </section>
                        )}

                        <section className="lizto-card">
                            <div className="lizto-toolbar">
                                <div className="lizto-segmented" role="tablist">
                                    <button
                                        type="button"
                                        className={mode === 'grouped' ? 'active' : ''}
                                        onClick={() => setMode('grouped')}
                                    >
                                        Clientes únicos
                                    </button>
                                    <button
                                        type="button"
                                        className={mode === 'detail' ? 'active' : ''}
                                        onClick={() => setMode('detail')}
                                    >
                                        Detalle por servicio
                                    </button>
                                </div>

                                <div className="lizto-toolbar-right">
                                    {localStaffOptions.length > 1 && (
                                        <select
                                            className="lizto-select"
                                            value={localStaffFilter}
                                            onChange={(e) => setLocalStaffFilter(e.target.value)}
                                        >
                                            <option value="">Todos los especialistas</option>
                                            {localStaffOptions.map((name) => (
                                                <option key={name} value={name}>
                                                    {name}
                                                </option>
                                            ))}
                                        </select>
                                    )}

                                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                        <Search
                                            size={15}
                                            style={{ position: 'absolute', left: 10, color: '#94a3b8', pointerEvents: 'none' }}
                                        />
                                        <input
                                            type="search"
                                            className="lizto-search"
                                            style={{ paddingLeft: 32 }}
                                            placeholder="Nombre, celular, cédula, servicio..."
                                            value={localSearch}
                                            onChange={(e) => setLocalSearch(e.target.value)}
                                        />
                                    </div>

                                    <select
                                        className="lizto-select"
                                        value={sortBy}
                                        onChange={(e) => setSortBy(e.target.value)}
                                    >
                                        <option value="last_visit_desc">Más recientes primero</option>
                                        <option value="last_visit_asc">Más antiguos primero</option>
                                        <option value="name_asc">Nombre (A–Z)</option>
                                        {mode === 'grouped' && (
                                            <option value="visits_desc">Más visitas</option>
                                        )}
                                        <option value="total_desc">Mayor facturación</option>
                                    </select>

                                    <button
                                        type="button"
                                        className="lizto-btn lizto-btn-outline"
                                        disabled={!data?.summary?.raw_rows || exporting}
                                        onClick={handleExportCsv}
                                    >
                                        <Download size={15} />
                                        {exporting ? 'Exportando...' : 'Exportar CSV'}
                                    </button>
                                </div>
                            </div>

                            {!data ? (
                                <div className="lizto-empty">
                                    Selecciona un especialista y un rango de fechas y haz clic en <strong>Consultar</strong>.
                                </div>
                            ) : querying ? (
                                <div className="lizto-empty">
                                    <RefreshCw size={20} className="lizto-spin" style={{ marginBottom: 8 }} />
                                    <div>Consultando Lizto...</div>
                                </div>
                            ) : mode === 'grouped' ? (
                                filteredCustomers.length === 0 ? (
                                    <div className="lizto-empty">No hay clientes que coincidan con los filtros.</div>
                                ) : (
                                    <div className="lizto-table-wrap">
                                        <table className="lizto-table">
                                            <thead>
                                                <tr>
                                                    <th style={{ width: 34, textAlign: 'center' }}>
                                                        <input
                                                            type="checkbox"
                                                            className="lizto-checkbox"
                                                            title="Seleccionar todos con celular"
                                                            checked={allVisibleSelected}
                                                            disabled={visibleSelectableContacts.size === 0}
                                                            onChange={toggleSelectAllVisible}
                                                        />
                                                    </th>
                                                    <th style={{ width: 28 }} />
                                                    <th>Cliente</th>
                                                    <th>Contacto</th>
                                                    <th>Última visita</th>
                                                    <th className="lizto-num">Visitas</th>
                                                    <th>Servicios / Productos</th>
                                                    <th>Especialistas</th>
                                                    <th className="lizto-num">Total (COP)</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {filteredCustomers.map((c) => {
                                                    const id = c.customer_id || c.customer_identification || c.customer_name;
                                                    const isOpen = expandedIds.has(id);
                                                    const phoneDigits = extractPhoneDigits(c);
                                                    const isSelected = Boolean(phoneDigits && selectedContacts.has(phoneDigits));
                                                    return (
                                                        <React.Fragment key={id}>
                                                            <tr
                                                                className={`lizto-data-row ${isSelected ? 'lizto-row-selected' : ''}`}
                                                                onClick={() => toggleExpand(id)}
                                                            >
                                                                <td
                                                                    style={{ textAlign: 'center' }}
                                                                    onClick={(e) => e.stopPropagation()}
                                                                >
                                                                    <input
                                                                        type="checkbox"
                                                                        className="lizto-checkbox"
                                                                        disabled={!phoneDigits}
                                                                        title={phoneDigits ? 'Seleccionar cliente' : 'Cliente sin celular registrado'}
                                                                        checked={isSelected}
                                                                        onChange={() => toggleSelectContact(c)}
                                                                    />
                                                                </td>
                                                                <td>
                                                                    {isOpen ? (
                                                                        <ChevronDown size={16} color="#64748b" />
                                                                    ) : (
                                                                        <ChevronRight size={16} color="#64748b" />
                                                                    )}
                                                                </td>
                                                                <td>
                                                                    <strong>{c.customer_name || 'Sin nombre'}</strong>
                                                                    {c.customer_identification && (
                                                                        <span className="lizto-sub">ID: {c.customer_identification}</span>
                                                                    )}
                                                                    {c.city && <span className="lizto-sub">{c.city}</span>}
                                                                </td>
                                                                <td className="lizto-nowrap">
                                                                    <div>{c.cellphone || c.phone || '—'}</div>
                                                                    {phoneDigits && (
                                                                        <div
                                                                            className="lizto-contact-actions"
                                                                            onClick={(e) => e.stopPropagation()}
                                                                        >
                                                                            {onOpenConversation && (
                                                                                <button
                                                                                    type="button"
                                                                                    className="lizto-chat-btn"
                                                                                    onClick={() => onOpenConversation(phoneDigits, c.customer_name)}
                                                                                    title="Abrir conversación en el CRM"
                                                                                >
                                                                                    <MessageSquare size={12} />
                                                                                    Abrir chat
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                </td>
                                                                <td className="lizto-nowrap">
                                                                    {fmtDate(c.last_visit)}
                                                                    {c.first_visit && c.first_visit !== c.last_visit && (
                                                                        <span className="lizto-sub">
                                                                            1ra: {fmtDate(c.first_visit)}
                                                                        </span>
                                                                    )}
                                                                </td>
                                                                <td className="lizto-num">
                                                                    <strong>{c.visit_count}</strong>
                                                                    <span className="lizto-sub">{c.items_count} ítems</span>
                                                                </td>
                                                                <td style={{ maxWidth: 280 }}>{c.services_summary || '—'}</td>
                                                                <td>
                                                                    {(c.specialists || []).map((sp) => (
                                                                        <span key={sp} className="lizto-tag">
                                                                            {sp}
                                                                        </span>
                                                                    ))}
                                                                </td>
                                                                <td className="lizto-num">
                                                                    <strong>{fmtMoney(c.total_spent)}</strong>
                                                                </td>
                                                            </tr>
                                                            {isOpen && (
                                                                <tr className="lizto-expand-row">
                                                                    <td colSpan={9}>
                                                                        <table className="lizto-mini-table">
                                                                            <thead>
                                                                                <tr>
                                                                                    <th>Fecha</th>
                                                                                    <th>Especialista</th>
                                                                                    <th>Servicio / Producto</th>
                                                                                    <th>Categoría</th>
                                                                                    <th className="lizto-num">Cant.</th>
                                                                                    <th>Documento</th>
                                                                                    <th className="lizto-num">Total Tx</th>
                                                                                </tr>
                                                                            </thead>
                                                                            <tbody>
                                                                                {(c.visits || []).map((item, idx) => (
                                                                                    <tr key={idx}>
                                                                                        <td className="lizto-nowrap">
                                                                                            {fmtDate(item.transaction_date)}
                                                                                        </td>
                                                                                        <td>{item.staff_name || '—'}</td>
                                                                                        <td>{item.item_name || '—'}</td>
                                                                                        <td>{item.category_name || '—'}</td>
                                                                                        <td className="lizto-num">{item.quantity_sale}</td>
                                                                                        <td>{item.document || '—'}</td>
                                                                                        <td className="lizto-num">
                                                                                            {fmtMoney(item.transaction_total)}
                                                                                        </td>
                                                                                    </tr>
                                                                                ))}
                                                                            </tbody>
                                                                        </table>
                                                                    </td>
                                                                </tr>
                                                            )}
                                                        </React.Fragment>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                )
                            ) : filteredDetails.length === 0 ? (
                                <div className="lizto-empty">No hay registros que coincidan con los filtros.</div>
                            ) : (
                                <div className="lizto-table-wrap">
                                    <table className="lizto-table">
                                        <thead>
                                            <tr>
                                                <th style={{ width: 34, textAlign: 'center' }}>
                                                    <input
                                                        type="checkbox"
                                                        className="lizto-checkbox"
                                                        title="Seleccionar todos con celular"
                                                        checked={allVisibleSelected}
                                                        disabled={visibleSelectableContacts.size === 0}
                                                        onChange={toggleSelectAllVisible}
                                                    />
                                                </th>
                                                <th>Fecha</th>
                                                <th>Especialista</th>
                                                <th>Cliente</th>
                                                <th>Contacto</th>
                                                <th>Servicio / Producto</th>
                                                <th>Tipo</th>
                                                <th className="lizto-num">Cant.</th>
                                                <th className="lizto-num">Total Tx</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredDetails.map((r, idx) => {
                                                const phoneDigits = extractPhoneDigits(r);
                                                const isSelected = Boolean(phoneDigits && selectedContacts.has(phoneDigits));
                                                return (
                                                    <tr
                                                        key={`${r.transaction_id || idx}-${idx}`}
                                                        className={isSelected ? 'lizto-row-selected' : ''}
                                                    >
                                                        <td style={{ textAlign: 'center' }}>
                                                            <input
                                                                type="checkbox"
                                                                className="lizto-checkbox"
                                                                disabled={!phoneDigits}
                                                                checked={isSelected}
                                                                onChange={() => toggleSelectContact(r)}
                                                            />
                                                        </td>
                                                        <td className="lizto-nowrap">{fmtDate(r.transaction_date)}</td>
                                                        <td>{r.staff_name || '—'}</td>
                                                        <td>
                                                            <strong>{r.customer_name || '—'}</strong>
                                                            {r.customer_identification && (
                                                                <span className="lizto-sub">ID: {r.customer_identification}</span>
                                                            )}
                                                        </td>
                                                        <td className="lizto-nowrap">
                                                            <div>{r.cellphone || '—'}</div>
                                                            {phoneDigits && onOpenConversation && (
                                                                <button
                                                                    type="button"
                                                                    className="lizto-chat-btn"
                                                                    onClick={() => onOpenConversation(phoneDigits, r.customer_name)}
                                                                    title="Abrir conversación en el CRM"
                                                                >
                                                                    <MessageSquare size={12} />
                                                                    Abrir chat
                                                                </button>
                                                            )}
                                                        </td>
                                                        <td>
                                                            {r.item_name || '—'}
                                                            {r.category_name && (
                                                                <span className="lizto-sub">{r.category_name}</span>
                                                            )}
                                                        </td>
                                                        <td>{r.item_type || '—'}</td>
                                                        <td className="lizto-num">{r.quantity_sale}</td>
                                                        <td className="lizto-num">{fmtMoney(r.transaction_total)}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </section>
                        </>
                        )}

                        {reportTab === 'customer' && (
                            <>
                                <section className="lizto-card">
                                    <form
                                        className="lizto-filters-grid"
                                        style={{ gridTemplateColumns: locations.length > 1 ? 'repeat(auto-fit, minmax(150px, 1fr))' : 'repeat(auto-fit, minmax(155px, 1fr))' }}
                                        onSubmit={(e) => {
                                            e.preventDefault();
                                            runCustomerQuery();
                                        }}
                                    >
                                        {locations.length > 1 && (
                                            <div className="lizto-field">
                                                <label>Sede</label>
                                                <select
                                                    value={locationId}
                                                    onChange={(e) => {
                                                        setLocationId(e.target.value);
                                                        setCustData(null);
                                                    }}
                                                >
                                                    {locations.map((loc) => (
                                                        <option key={loc.id} value={String(loc.id)}>
                                                            {loc.name}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}
                                        <div className="lizto-field">
                                            <label>Desde</label>
                                            <input
                                                type="date"
                                                value={custDateFrom}
                                                onChange={(e) => setCustDateFrom(e.target.value)}
                                                required
                                            />
                                        </div>
                                        <div className="lizto-field">
                                            <label>Hasta</label>
                                            <input
                                                type="date"
                                                value={custDateTo}
                                                onChange={(e) => setCustDateTo(e.target.value)}
                                                required
                                            />
                                        </div>
                                        <div className="lizto-field">
                                            <label>Valor mínimo ($)</label>
                                            <input
                                                type="number"
                                                min="0"
                                                step="1000"
                                                placeholder="Ej: 200000"
                                                value={custMinTotal}
                                                onChange={(e) => setCustMinTotal(e.target.value)}
                                            />
                                        </div>
                                        <div className="lizto-field">
                                            <label>Valor máximo ($)</label>
                                            <input
                                                type="number"
                                                min="0"
                                                step="1000"
                                                placeholder="Opcional"
                                                value={custMaxTotal}
                                                onChange={(e) => setCustMaxTotal(e.target.value)}
                                            />
                                        </div>
                                        <div className="lizto-field">
                                            <label>Servicio / Producto</label>
                                            <input
                                                type="text"
                                                placeholder="Ej: Alisado Premium"
                                                value={custServiceQuery}
                                                onChange={(e) => setCustServiceQuery(e.target.value)}
                                            />
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                                            <button
                                                type="submit"
                                                className="lizto-btn lizto-btn-primary"
                                                disabled={custQuerying}
                                                style={{ width: '100%' }}
                                            >
                                                {custQuerying ? (
                                                    <>
                                                        <RefreshCw size={15} className="lizto-spin" />
                                                        Consultando...
                                                    </>
                                                ) : (
                                                    'Consultar'
                                                )}
                                            </button>
                                        </div>
                                    </form>

                                    <div className="lizto-presets">
                                        <span>Rango rápido:</span>
                                        <button type="button" className="lizto-chip" onClick={() => applyCustPreset(0)}>Hoy</button>
                                        <button type="button" className="lizto-chip" onClick={() => applyCustPreset(7)}>Últimos 7 días</button>
                                        <button type="button" className="lizto-chip" onClick={() => applyCustPreset(30)}>Últimos 30 días</button>
                                        <button type="button" className="lizto-chip" onClick={() => applyCustPreset('month')}>Este mes</button>
                                    </div>
                                </section>

                                {custData && (
                                    <>
                                        <section className="lizto-stats-grid">
                                            <div className="lizto-stat">
                                                <div className="lizto-stat-label">Clientes filtrados</div>
                                                <div className="lizto-stat-value">{filteredCustomerSales.length}</div>
                                            </div>
                                            <div className="lizto-stat">
                                                <div className="lizto-stat-label">Total facturado</div>
                                                <div className="lizto-stat-value">{fmtMoney(custData.total_sales)}</div>
                                            </div>
                                            <div className="lizto-stat">
                                                <div className="lizto-stat-label">Con WhatsApp</div>
                                                <div className="lizto-stat-value">{custSelectableContacts.size}</div>
                                            </div>
                                        </section>

                                        <section className="lizto-card">
                                            <div className="lizto-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                                                <div className="lizto-search-box" style={{ flex: 1, minWidth: 220 }}>
                                                    <Search size={15} />
                                                    <input
                                                        type="text"
                                                        placeholder="Filtrar en resultados por nombre, cédula, teléfono, servicio o especialista..."
                                                        value={custLocalSearch}
                                                        onChange={(e) => setCustLocalSearch(e.target.value)}
                                                    />
                                                </div>
                                                {custSelectableContacts.size > 0 && (
                                                    <button
                                                        type="button"
                                                        className="lizto-btn lizto-btn-outline lizto-btn-sm"
                                                        onClick={toggleSelectAllCustVisible}
                                                    >
                                                        {allCustVisibleSelected ? 'Deseleccionar visibles' : `Seleccionar todos (${custSelectableContacts.size})`}
                                                    </button>
                                                )}
                                            </div>

                                            <div className="lizto-table-wrap">
                                                <table className="lizto-table">
                                                    <thead>
                                                        <tr>
                                                            <th style={{ width: 34 }}>
                                                                <input
                                                                    type="checkbox"
                                                                    checked={allCustVisibleSelected}
                                                                    disabled={custSelectableContacts.size === 0}
                                                                    onChange={toggleSelectAllCustVisible}
                                                                />
                                                            </th>
                                                            <th style={{ width: 28 }}></th>
                                                            <th>Cliente</th>
                                                            <th>Teléfono / WhatsApp</th>
                                                            <th>Última compra</th>
                                                            <th>Servicios / Productos</th>
                                                            <th>Especialistas</th>
                                                            <th className="lizto-num">Total comprado</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {filteredCustomerSales.length === 0 ? (
                                                            <tr>
                                                                <td colSpan={8} className="lizto-empty">
                                                                    No hay clientes que coincidan con el filtro.
                                                                </td>
                                                            </tr>
                                                        ) : (
                                                            filteredCustomerSales.map((c) => {
                                                                const phoneDigits = extractPhoneDigits(c);
                                                                const isSelected = Boolean(phoneDigits && selectedContacts.has(phoneDigits));
                                                                const isOpen = custExpandedIds.has(c.customer_id);
                                                                return (
                                                                    <React.Fragment key={c.customer_id}>
                                                                        <tr
                                                                            className={`lizto-row-clickable ${isSelected ? 'is-selected' : ''}`}
                                                                            onClick={() => toggleCustExpand(c.customer_id)}
                                                                        >
                                                                            <td onClick={(e) => e.stopPropagation()}>
                                                                                <input
                                                                                    type="checkbox"
                                                                                    checked={isSelected}
                                                                                    disabled={!phoneDigits}
                                                                                    onChange={() => toggleSelectContact(c)}
                                                                                />
                                                                            </td>
                                                                            <td>
                                                                                {isOpen ? <ChevronDown size={16} color="#64748b" /> : <ChevronRight size={16} color="#64748b" />}
                                                                            </td>
                                                                            <td>
                                                                                <strong>{c.customer_name || 'Sin nombre'}</strong>
                                                                                {c.customer_identification && (
                                                                                    <span className="lizto-sub">ID: {c.customer_identification}</span>
                                                                                )}
                                                                            </td>
                                                                            <td className="lizto-nowrap">
                                                                                <div>{c.cellphone || '—'}</div>
                                                                                {phoneDigits && onOpenConversation && (
                                                                                    <div className="lizto-contact-actions" onClick={(e) => e.stopPropagation()}>
                                                                                        <button
                                                                                            type="button"
                                                                                            className="lizto-chat-btn"
                                                                                            onClick={() => onOpenConversation(phoneDigits, c.customer_name)}
                                                                                            title="Abrir conversación en el CRM"
                                                                                        >
                                                                                            <MessageSquare size={12} />
                                                                                            Abrir chat
                                                                                        </button>
                                                                                    </div>
                                                                                )}
                                                                            </td>
                                                                            <td className="lizto-nowrap">
                                                                                {fmtDate(c.last_visit)}
                                                                                <span className="lizto-sub">{c.transaction_count} factura{c.transaction_count !== 1 ? 's' : ''}</span>
                                                                            </td>
                                                                            <td style={{ maxWidth: 280 }}>{c.services_summary || '—'}</td>
                                                                            <td>
                                                                                {(c.specialists || []).map((sp) => (
                                                                                    <span key={sp} className="lizto-tag">{sp}</span>
                                                                                ))}
                                                                            </td>
                                                                            <td className="lizto-num">
                                                                                <strong>{fmtMoney(c.total_spent)}</strong>
                                                                            </td>
                                                                        </tr>
                                                                        {isOpen && (
                                                                            <tr className="lizto-expand-row">
                                                                                <td colSpan={8}>
                                                                                    <table className="lizto-mini-table">
                                                                                        <thead>
                                                                                            <tr>
                                                                                                <th>Fecha</th>
                                                                                                <th>Tipo</th>
                                                                                                <th>Servicio / Producto</th>
                                                                                                <th>Especialista</th>
                                                                                                <th className="lizto-num">Cant.</th>
                                                                                                <th>Documento</th>
                                                                                                <th className="lizto-num">Valor</th>
                                                                                            </tr>
                                                                                        </thead>
                                                                                        <tbody>
                                                                                            {(c.items || []).map((item, idx) => (
                                                                                                <tr key={idx}>
                                                                                                    <td className="lizto-nowrap">{fmtDate(item.date)}</td>
                                                                                                    <td>{item.item_type}</td>
                                                                                                    <td>{item.item_name}</td>
                                                                                                    <td>{item.staff_name || '—'}</td>
                                                                                                    <td className="lizto-num">{item.quantity}</td>
                                                                                                    <td>{item.document || '—'}</td>
                                                                                                    <td className="lizto-num">{fmtMoney(item.amount)}</td>
                                                                                                </tr>
                                                                                            ))}
                                                                                        </tbody>
                                                                                    </table>
                                                                                </td>
                                                                            </tr>
                                                                        )}
                                                                    </React.Fragment>
                                                                );
                                                            })
                                                        )}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </section>
                                    </>
                                )}
                            </>
                        )}

                        {selectedContacts.size > 0 && (
                            <div className="lizto-selection-bar">
                                <div className="lizto-selection-info">
                                    <span>
                                        {selectedContacts.size} cliente{selectedContacts.size !== 1 ? 's' : ''} seleccionado{selectedContacts.size !== 1 ? 's' : ''}
                                    </span>
                                </div>
                                <div className="lizto-selection-actions">
                                    {selectedContacts.size === 1 && onOpenConversation && (
                                        <button
                                            type="button"
                                            className="lizto-btn lizto-btn-outline lizto-btn-sm"
                                            onClick={handleOpenSingleSelectedChat}
                                        >
                                            <MessageSquare size={15} />
                                            Abrir chat
                                        </button>
                                    )}
                                    {onSendTemplate && (
                                        <button
                                            type="button"
                                            className="lizto-btn lizto-btn-success lizto-btn-sm"
                                            onClick={handleSendTemplateToSelected}
                                        >
                                            <Send size={15} />
                                            Enviar plantilla
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="lizto-btn lizto-btn-dark-outline lizto-btn-sm"
                                        onClick={clearSelection}
                                    >
                                        <X size={15} />
                                        Limpiar
                                    </button>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>

            {showMappingModal && (
                <div style={{
                    position: 'fixed',
                    inset: 0,
                    backgroundColor: 'rgba(15, 23, 42, 0.45)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 9999,
                    padding: '16px'
                }}>
                    <div style={{
                        backgroundColor: 'white',
                        borderRadius: '14px',
                        width: '100%',
                        maxWidth: '580px',
                        maxHeight: '85vh',
                        display: 'flex',
                        flexDirection: 'column',
                        boxShadow: '0 20px 45px rgba(15, 23, 42, 0.25)',
                        overflow: 'hidden'
                    }}>
                        <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <Link2 size={18} color="#4f46e5" />
                                    Vincular sedes de Lizto con el CRM
                                </h3>
                                <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                                    Asocia cada sede del CRM con su sede en Lizto para que al agendar o consultar ya quede seleccionada por defecto.
                                </p>
                            </div>
                            <button type="button" onClick={() => setShowMappingModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}>
                                <X size={18} />
                            </button>
                        </div>

                        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            {authorizedTenants.map((t) => (
                                <div key={t.slug} style={{
                                    display: 'grid',
                                    gridTemplateColumns: 'minmax(150px, 1fr) minmax(200px, 1.3fr)',
                                    gap: '10px',
                                    alignItems: 'center',
                                    padding: '8px 10px',
                                    borderRadius: '8px',
                                    backgroundColor: '#f8fafc',
                                    border: '1px solid #e2e8f0'
                                }}>
                                    <div>
                                        <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#1e293b' }}>{t.name || t.slug}</div>
                                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{t.slug}</div>
                                    </div>
                                    <select
                                        value={mappingDraft[t.slug] || ''}
                                        onChange={(e) => setMappingDraft((prev) => ({ ...prev, [t.slug]: e.target.value }))}
                                        style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem', backgroundColor: 'white' }}
                                    >
                                        <option value="">-- Automático / Sin vincular --</option>
                                        {locations.map((loc) => (
                                            <option key={loc.id} value={String(loc.id)}>{loc.name}</option>
                                        ))}
                                    </select>
                                </div>
                            ))}
                        </div>

                        <div style={{ padding: '12px 20px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '10px', backgroundColor: '#f8fafc' }}>
                            <button
                                type="button"
                                className="lizto-btn lizto-btn-outline lizto-btn-sm"
                                onClick={() => setShowMappingModal(false)}
                            >
                                Cancelar
                            </button>
                            <button
                                type="button"
                                className="lizto-btn lizto-btn-primary lizto-btn-sm"
                                onClick={handleSaveMappings}
                                disabled={savingMappings}
                            >
                                {savingMappings ? 'Guardando...' : 'Guardar vínculos'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default LiztoReports;
