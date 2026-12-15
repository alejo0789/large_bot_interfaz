import React, { useState, useEffect, useMemo } from 'react';
import {
    BellRing, Calendar, Clock, RefreshCw, Send, CheckCircle2, AlertCircle, MessageSquare, Image as ImageIcon, Trash2
} from 'lucide-react';
import apiFetch from '../../utils/api';
import { useTenant } from '../../hooks/useTenant';
import { useAuth } from '../../hooks/useAuth';

const FIELD_OPTIONS = [
    { value: 'first_name', label: 'Primer nombre (ej. Leidy)' },
    { value: 'customer_name', label: 'Nombre completo' },
    { value: 'time_12h', label: 'Hora cita (ej. 7:00 AM)' },
    { value: 'time_24h', label: 'Hora 24h (ej. 07:00)' },
    { value: 'date', label: 'Fecha cita (YYYY-MM-DD)' },
    { value: 'service_name', label: 'Servicio' },
    { value: 'staff_name', label: 'Especialista' },
    { value: 'sede_name', label: 'Sede' }
];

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
    const exact = locations.find((loc) => {
        const lName = normalizeText(loc.name);
        return (slug && lName.includes(slug)) || (name && lName.includes(name));
    });
    if (exact) return String(exact.id);

    const stopWords = new Set(['sede', 'large', 'ventas', 'paula', 'clientes', 'finales', 'de', 'la', 'el', 'los']);
    const tokens = `${name} ${slug}`
        .replace(/[0-9]+/g, ' ')
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 4 && !stopWords.has(t));

    if (tokens.length > 0) {
        const tokenMatch = locations.find((loc) => {
            const lName = normalizeText(loc.name);
            return tokens.some((tok) => lName.includes(tok));
        });
        if (tokenMatch) return String(tokenMatch.id);
    }

    return String(fallbackId || locations[0].id);
};

const formatTime12h = (hm) => {
    const m = String(hm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(hm || '');
    let h = parseInt(m[1], 10);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m[2]} ${ampm}`;
};

const RemindersDashboard = ({ isMobile, onOpenConversation }) => {
    const { currentTenant } = useTenant();
    const { user } = useAuth();
    const authorizedTenants = useMemo(() => {
        if (Array.isArray(user?.tenants) && user.tenants.length > 0) return user.tenants;
        return currentTenant ? [currentTenant] : [];
    }, [user, currentTenant]);
    const [selectedTenantSlug, setSelectedTenantSlug] = useState(
        () => currentTenant?.slug || user?.tenants?.[0]?.slug || ''
    );
    const activeTenant = useMemo(
        () => authorizedTenants.find((t) => t.slug === selectedTenantSlug) || currentTenant,
        [authorizedTenants, selectedTenantSlug, currentTenant]
    );

    useEffect(() => {
        if (!selectedTenantSlug && authorizedTenants.length > 0) {
            setSelectedTenantSlug(currentTenant?.slug || authorizedTenants[0].slug);
        }
    }, [authorizedTenants, currentTenant, selectedTenantSlug]);

    const sedeFetch = (endpoint, options = {}) => {
        const headers = { ...(options.headers || {}) };
        if (selectedTenantSlug) {
            headers['x-sede-slug'] = selectedTenantSlug;
        }
        return apiFetch(endpoint, { ...options, headers });
    };
    const [reminderType, setReminderType] = useState('agenda'); // 'agenda' (mañana) | 'post_care' (hoy)
    const [config, setConfig] = useState({
        enabled: false,
        send_time: '18:00',
        lizto_location_id: '',
        template_name: '',
        template_language: 'es',
        variable_mapping: { '1': 'first_name', '2': 'time_12h', '3': 'service_name' },
        last_sent_at: null,
        last_sent_count: 0,
        last_failed_count: 0,
        last_error: null,
        confirmation_enabled: false,
        confirmation_trigger: 'confirmo',
        confirmation_message: '',
        confirmation_image_url: ''
    });
    const [uploadingImage, setUploadingImage] = useState(false);
    const [tomorrowDate, setTomorrowDate] = useState('');
    const [locations, setLocations] = useState([]);
    const [templates, setTemplates] = useState([]);
    const [appointments, setAppointments] = useState([]);
    const [loadingAppts, setLoadingAppts] = useState(false);
    const [saving, setSaving] = useState(false);
    const [sending, setSending] = useState(false);
    const [testPhone, setTestPhone] = useState('');
    const [notice, setNotice] = useState({ type: '', text: '' });
    const [apptsError, setApptsError] = useState('');
    const [liztoConfigured, setLiztoConfigured] = useState(true);

    useEffect(() => {
        if (!selectedTenantSlug) return;
        let cancelled = false;
        setAppointments([]);
        setTemplates([]);
        setNotice({ type: '', text: '' });
        setConfig((prev) => ({ ...prev, lizto_location_id: '' }));
        (async () => {
            try {
                const [cfgRes, locRes, tplRes] = await Promise.all([
                    sedeFetch(`/api/reminders/config?type=${reminderType}`),
                    sedeFetch('/api/lizto/status'),
                    sedeFetch('/api/wa-templates')
                ]);

                let loadedLocId = '';
                if (!cancelled && locRes.ok) {
                    const locJson = await locRes.json();
                    setLiztoConfigured(Boolean(locJson.configured));
                    const locs = locJson.locations || [];
                    setLocations(locs);
                    loadedLocId = matchTenantLocation(locs, activeTenant, locJson.default_location_id);
                }

                if (!cancelled && tplRes.ok) {
                    const tplJson = await tplRes.json();
                    const list = Array.isArray(tplJson.templates) ? tplJson.templates : (Array.isArray(tplJson.data) ? tplJson.data : []);
                    setTemplates(list.filter((t) => !t.status || t.status === 'APPROVED'));
                }

                if (!cancelled && cfgRes.ok) {
                    const cfgJson = await cfgRes.json();
                    if (cfgJson.target_date || cfgJson.tomorrow_date) setTomorrowDate(cfgJson.target_date || cfgJson.tomorrow_date);
                    if (cfgJson.config) {
                        setConfig({
                            enabled: false,
                            send_time: reminderType === 'post_care' ? '20:00' : '18:00',
                            template_name: '',
                            template_language: 'es',
                            variable_mapping: { '1': 'first_name', '2': 'time_12h', '3': 'service_name' },
                            confirmation_enabled: false,
                            confirmation_trigger: 'confirmo',
                            confirmation_message: '',
                            confirmation_image_url: '',
                            ...cfgJson.config,
                            reminder_type: reminderType,
                            lizto_location_id: cfgJson.config.lizto_location_id || loadedLocId || ''
                        });
                    }
                }
            } catch (_) {}
        })();
        return () => { cancelled = true; };
    }, [selectedTenantSlug, reminderType]);

    const fetchPreviewAppointments = async (overrideLocId = config.lizto_location_id) => {
        setLoadingAppts(true);
        setApptsError('');
        try {
            const params = new URLSearchParams({ type: reminderType });
            if (overrideLocId) params.set('location_id', String(overrideLocId));
            const res = await sedeFetch(`/api/reminders/preview?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudieron consultar las citas en Lizto');
            setAppointments(json.items || []);
            if (json.date) setTomorrowDate(json.date);
        } catch (err) {
            setAppointments([]);
            setApptsError(err.message);
        } finally {
            setLoadingAppts(false);
        }
    };

    useEffect(() => {
        if (!selectedTenantSlug || !config.lizto_location_id) return;
        fetchPreviewAppointments(config.lizto_location_id);
    }, [selectedTenantSlug, reminderType, config.lizto_location_id]);

    const selectedTemplate = useMemo(
        () => templates.find((t) => t.name === config.template_name) || null,
        [templates, config.template_name]
    );

    const templateBodyText = useMemo(() => {
        if (!selectedTemplate) return '';
        const bodyComp = (selectedTemplate.components || []).find((c) => c.type === 'BODY');
        return String(bodyComp?.text || '');
    }, [selectedTemplate]);

    const templateVarIndices = useMemo(() => {
        const matches = templateBodyText.match(/\{\{\d+\}\}/g);
        if (!matches) return [];
        const maxIdx = Math.max(...matches.map((m) => parseInt(m.replace(/\D/g, ''), 10) || 0));
        return Array.from({ length: maxIdx }, (_, i) => i + 1);
    }, [templateBodyText]);

    const livePreviewText = useMemo(() => {
        if (!templateBodyText) return '';
        const sample = appointments[0] || {
            first_name: 'Leidy',
            customer_name: 'Leidy Restrepo',
            start_time: '09:00',
            date: tomorrowDate || '2026-12-15',
            service_name: 'Alisado',
            staff_name: 'Especialista'
        };
        const sedeName = locations.find((l) => String(l.id) === String(config.lizto_location_id))?.name || activeTenant?.name || '';
        const resolve = (key) => {
            switch (key) {
                case 'first_name': return sample.first_name || 'Clienta';
                case 'customer_name': return sample.customer_name || 'Clienta';
                case 'time_12h': return formatTime12h(sample.start_time);
                case 'time_24h': return sample.start_time || '';
                case 'date': return sample.date || tomorrowDate;
                case 'service_name': return sample.service_name || 'tu cita';
                case 'staff_name': return sample.staff_name || 'nuestro equipo';
                case 'sede_name': return sedeName;
                default: return sample.first_name || '';
            }
        };
        let out = templateBodyText;
        templateVarIndices.forEach((idx) => {
            const key = config.variable_mapping?.[String(idx)] || (idx === 1 ? 'first_name' : idx === 2 ? 'time_12h' : 'service_name');
            out = out.replace(new RegExp(`\\{\\{${idx}\\}\\}`, 'g'), resolve(key));
        });
        return out;
    }, [templateBodyText, templateVarIndices, appointments, config.variable_mapping, config.lizto_location_id, locations, activeTenant, tomorrowDate]);

    const handleUploadConfirmationImage = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadingImage(true);
        setNotice({ type: '', text: '' });
        try {
            const fd = new FormData();
            fd.append('image', file);
            const res = await sedeFetch(`/api/reminders/upload-image?type=${reminderType}`, {
                method: 'POST',
                body: fd
            });
            const json = await res.json();
            if (!res.ok || !json.image_url) throw new Error(json.error || 'No se pudo subir la imagen');
            setConfig((prev) => ({ ...prev, confirmation_image_url: json.image_url }));
            setNotice({ type: 'ok', text: 'Imagen cargada. Recuerda guardar la configuración.' });
        } catch (err) {
            setNotice({ type: 'err', text: err.message });
        } finally {
            setUploadingImage(false);
            e.target.value = '';
        }
    };

    const handleSave = async () => {
        setSaving(true);
        setNotice({ type: '', text: '' });
        try {
            const res = await sedeFetch('/api/reminders/config', {
                method: 'PUT',
                body: JSON.stringify({ ...config, reminder_type: reminderType })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudo guardar');
            if (json.config) setConfig((prev) => ({ ...prev, ...json.config }));
            setNotice({ type: 'ok', text: 'Programación de recordatorios guardada.' });
        } catch (err) {
            setNotice({ type: 'err', text: err.message });
        } finally {
            setSaving(false);
        }
    };

    const handleSendNow = async (isTest = false) => {
        if (!config.template_name) {
            setNotice({ type: 'err', text: 'Selecciona primero una plantilla Meta.' });
            return;
        }
        if (isTest && !testPhone.trim()) {
            setNotice({ type: 'err', text: 'Ingresa un número de WhatsApp para enviar la prueba.' });
            return;
        }
        setSending(true);
        setNotice({ type: '', text: '' });
        try {
            const res = await sedeFetch('/api/reminders/send-now', {
                method: 'POST',
                body: JSON.stringify({
                    ...config,
                    reminder_type: reminderType,
                    ...(isTest ? { test_phone: testPhone.trim() } : {})
                })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'No se pudo enviar');
            if (isTest) {
                setNotice({ type: 'ok', text: `Prueba enviada a ${json.test_phone}.` });
            } else {
                setNotice({
                    type: 'ok',
                    text: `Recordatorios procesados: ${json.sent} enviados, ${json.already_sent || 0} ya enviados, ${json.skipped_no_phone || 0} sin teléfono, ${json.failed || 0} fallidos.`
                });
            }
        } catch (err) {
            setNotice({ type: 'err', text: err.message });
        } finally {
            setSending(false);
        }
    };

    const withPhoneCount = appointments.filter((a) => String(a.cellphone || '').length >= 10).length;
    const withoutPhoneCount = appointments.length - withPhoneCount;

    return (
        <div style={{
            padding: isMobile ? '12px' : '16px 20px',
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            backgroundColor: '#f8fafc',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px'
        }}>
            {/* Header */}
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                <div>
                    <h1 style={{ fontSize: '1.35rem', fontWeight: 700, color: '#1e293b', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <BellRing className="w-5 h-5 text-emerald-600" />
                        Recordatorios de Agenda (Lizto)
                    </h1>
                    <p style={{ color: '#64748b', margin: '3px 0 0 0', fontSize: '0.84rem' }}>
                        {reminderType === 'post_care'
                            ? 'Envía automáticamente la plantilla de post-cuidado a las clientas que tuvieron cita hoy.'
                            : 'Envía automáticamente la plantilla Meta a las clientas con cita para el día siguiente.'}
                    </p>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
                    {authorizedTenants.length > 0 && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: 'white', padding: '5px 10px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                            <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b' }}>Sede CRM:</span>
                            <select
                                value={selectedTenantSlug}
                                onChange={(e) => setSelectedTenantSlug(e.target.value)}
                                style={{ border: 'none', backgroundColor: 'transparent', fontSize: '0.84rem', fontWeight: 700, color: '#0f172a', cursor: 'pointer', outline: 'none' }}
                            >
                                {authorizedTenants.map((t) => (
                                    <option key={t.slug} value={t.slug}>{t.name || t.slug}</option>
                                ))}
                            </select>
                        </div>
                    )}
                    {tomorrowDate && (
                        <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '6px 12px',
                            borderRadius: '999px',
                            backgroundColor: '#eef2ff',
                            border: '1px solid #c7d2fe',
                            color: '#3730a3',
                            fontSize: '0.82rem',
                            fontWeight: 700
                        }}>
                            <Calendar size={14} />
                            {reminderType === 'post_care' ? `Citas de hoy: ${tomorrowDate}` : `Citas de mañana: ${tomorrowDate}`}
                        </span>
                    )}
                </div>
            </div>

            {/* Selector de tipo de recordatorio */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', flexShrink: 0 }}>
                <button
                    type="button"
                    onClick={() => setReminderType('agenda')}
                    style={{
                        padding: '8px 16px',
                        borderRadius: '10px',
                        border: `1px solid ${reminderType === 'agenda' ? '#10b981' : '#cbd5e1'}`,
                        backgroundColor: reminderType === 'agenda' ? '#ecfdf5' : 'white',
                        color: reminderType === 'agenda' ? '#065f46' : '#475569',
                        fontSize: '0.84rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                    }}
                >
                    📅 Recordatorio Agenda (mañana)
                </button>
                <button
                    type="button"
                    onClick={() => setReminderType('post_care')}
                    style={{
                        padding: '8px 16px',
                        borderRadius: '10px',
                        border: `1px solid ${reminderType === 'post_care' ? '#6366f1' : '#cbd5e1'}`,
                        backgroundColor: reminderType === 'post_care' ? '#eef2ff' : 'white',
                        color: reminderType === 'post_care' ? '#3730a3' : '#475569',
                        fontSize: '0.84rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                    }}
                >
                    ✨ Recordatorio Post-cuidado (hoy)
                </button>
            </div>

            {/* Config Card */}
            <div style={{
                backgroundColor: 'white',
                borderRadius: '12px',
                border: '1px solid #e2e8f0',
                padding: '16px',
                boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                flexShrink: 0
            }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#1e293b' }}>
                        Configuración de envío ({activeTenant?.name || 'Sede'})
                    </span>
                    <button
                        type="button"
                        onClick={() => setConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '6px 14px',
                            borderRadius: '999px',
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            border: `1px solid ${config.enabled ? '#34d399' : '#fbbf24'}`,
                            backgroundColor: config.enabled ? '#ecfdf5' : '#fffbeb',
                            color: config.enabled ? '#065f46' : '#92400e',
                            transition: 'all 0.15s ease'
                        }}
                    >
                        <span style={{
                            width: '10px',
                            height: '10px',
                            borderRadius: '50%',
                            backgroundColor: config.enabled ? '#10b981' : '#f59e0b'
                        }} />
                        {config.enabled ? 'Envío automático: ACTIVO' : 'Envío automático: INACTIVO (clic para activar)'}
                    </button>
                </div>
                {!config.enabled && config.template_name && (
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

                {!liztoConfigured && (
                    <div style={{
                        padding: '8px 12px',
                        borderRadius: '8px',
                        backgroundColor: '#fffbeb',
                        border: '1px solid #fde68a',
                        color: '#92400e',
                        fontSize: '0.8rem',
                        fontWeight: 600
                    }}>
                        ⚠️ Esta cuenta/sede aún no ha iniciado sesión en <strong>Reportes Lizto</strong>. Ingresa primero en Reportes Lizto para cargar todas tus sedes y citas.
                    </div>
                )}

                <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                    gap: '12px'
                }}>
                    <div>
                        <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                            Hora de envío (Colombia)
                        </label>
                        <input
                            type="time"
                            value={config.send_time || '18:00'}
                            onChange={(e) => setConfig((prev) => ({ ...prev, send_time: e.target.value }))}
                            style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                        />
                    </div>

                    {locations.length > 0 && (
                        <div>
                            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                                Sede en Lizto
                            </label>
                            <select
                                value={config.lizto_location_id || ''}
                                onChange={(e) => setConfig((prev) => ({ ...prev, lizto_location_id: e.target.value }))}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem', backgroundColor: 'white' }}
                            >
                                {locations.map((loc) => (
                                    <option key={loc.id} value={String(loc.id)}>{loc.name}</option>
                                ))}
                            </select>
                        </div>
                    )}

                    <div>
                        <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                            Plantilla Meta aprobada
                        </label>
                        <select
                            value={config.template_name || ''}
                            onChange={(e) => {
                                const name = e.target.value;
                                const tpl = templates.find((t) => t.name === name);
                                setConfig((prev) => ({
                                    ...prev,
                                    template_name: name,
                                    template_language: tpl?.language || prev.template_language || 'es'
                                }));
                            }}
                            style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem', backgroundColor: 'white' }}
                        >
                            <option value="">-- Selecciona plantilla --</option>
                            {templates.map((tpl) => (
                                <option key={`${tpl.name}_${tpl.language || 'es'}`} value={tpl.name}>
                                    {tpl.name} ({tpl.language || 'es'})
                                </option>
                            ))}
                        </select>
                    </div>
                </div>

                {templateVarIndices.length > 0 && (
                    <div style={{
                        backgroundColor: '#f8fafc',
                        borderRadius: '10px',
                        border: '1px solid #e2e8f0',
                        padding: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px'
                    }}>
                        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155' }}>
                            Variables de la plantilla
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px' }}>
                            {templateVarIndices.map((idx) => (
                                <div key={idx}>
                                    <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                                        Variable {`{{${idx}}}`}
                                    </label>
                                    <select
                                        value={config.variable_mapping?.[String(idx)] || (idx === 1 ? 'first_name' : idx === 2 ? 'time_12h' : 'service_name')}
                                        onChange={(e) => setConfig((prev) => ({
                                            ...prev,
                                            variable_mapping: {
                                                ...(prev.variable_mapping || {}),
                                                [String(idx)]: e.target.value
                                            }
                                        }))}
                                        style={{ width: '100%', padding: '6px 8px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem', backgroundColor: 'white' }}
                                    >
                                        {FIELD_OPTIONS.map((opt) => (
                                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                                        ))}
                                    </select>
                                </div>
                            ))}
                        </div>
                        {livePreviewText && (
                            <div style={{
                                backgroundColor: '#ecfdf5',
                                border: '1px solid #a7f3d0',
                                borderRadius: '8px',
                                padding: '10px 12px',
                                fontSize: '0.82rem',
                                color: '#065f46',
                                whiteSpace: 'pre-wrap'
                            }}>
                                <strong style={{ display: 'block', marginBottom: '4px', fontSize: '0.75rem' }}>Vista previa del mensaje:</strong>
                                {livePreviewText}
                            </div>
                        )}
                    </div>
                )}

                {/* Segundo mensaje tras confirmación */}
                <div style={{
                    backgroundColor: '#f8fafc',
                    borderRadius: '10px',
                    border: '1px solid #e2e8f0',
                    padding: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px'
                }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e293b' }}>
                            Segundo mensaje después de confirmación (Mini flujo)
                        </span>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                            <input
                                type="checkbox"
                                checked={Boolean(config.confirmation_enabled)}
                                onChange={(e) => setConfig((prev) => ({ ...prev, confirmation_enabled: e.target.checked }))}
                            />
                            Enviar 2do mensaje al confirmar
                        </label>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                        <div>
                            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                                Texto del botón / palabra clave (también acepta "confirmado")
                            </label>
                            <input
                                type="text"
                                placeholder="confirmo"
                                value={config.confirmation_trigger || ''}
                                onChange={(e) => setConfig((prev) => ({ ...prev, confirmation_trigger: e.target.value }))}
                                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.83rem', backgroundColor: 'white' }}
                            />
                        </div>

                        <div>
                            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                                Imagen opcional del segundo mensaje
                            </label>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <label style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    padding: '7px 12px',
                                    borderRadius: '8px',
                                    border: '1px solid #cbd5e1',
                                    backgroundColor: 'white',
                                    color: '#334155',
                                    fontSize: '0.8rem',
                                    fontWeight: 600,
                                    cursor: uploadingImage ? 'not-allowed' : 'pointer'
                                }}>
                                    <ImageIcon size={14} />
                                    {uploadingImage ? 'Subiendo...' : (config.confirmation_image_url ? 'Cambiar imagen' : 'Subir imagen')}
                                    <input
                                        type="file"
                                        accept="image/*"
                                        onChange={handleUploadConfirmationImage}
                                        disabled={uploadingImage}
                                        style={{ display: 'none' }}
                                    />
                                </label>
                                {config.confirmation_image_url && (
                                    <>
                                        <a href={config.confirmation_image_url} target="_blank" rel="noreferrer" style={{ fontSize: '0.78rem', color: '#059669', fontWeight: 600 }}>
                                            Ver imagen
                                        </a>
                                        <button
                                            type="button"
                                            onClick={() => setConfig((prev) => ({ ...prev, confirmation_image_url: '' }))}
                                            style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: 2 }}
                                            title="Quitar imagen"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(0, 1.35fr) minmax(260px, 0.9fr)', gap: '14px', alignItems: 'start' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                                <label style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b' }}>
                                    Texto del segundo mensaje (usa *negrita* de WhatsApp)
                                </label>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                    {['✅', '💖', '✨', '📅', '📍', '💇‍♀️', '🙏', '⏰', '🌸', '💬'].map((em) => (
                                        <button
                                            key={em}
                                            type="button"
                                            onClick={() => setConfig((prev) => ({
                                                ...prev,
                                                confirmation_message: `${prev.confirmation_message || ''}${em}`
                                            }))}
                                            style={{
                                                border: '1px solid #e2e8f0',
                                                backgroundColor: 'white',
                                                borderRadius: '6px',
                                                padding: '2px 6px',
                                                fontSize: '0.85rem',
                                                cursor: 'pointer',
                                                lineHeight: 1.2
                                            }}
                                            title={`Agregar ${em}`}
                                        >
                                            {em}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <textarea
                                rows={5}
                                placeholder="✅ ¡Perfecto! Tu cita quedó confirmada.\n\n📍 Recuerda llegar 10 minutos antes..."
                                value={config.confirmation_message || ''}
                                onChange={(e) => setConfig((prev) => ({ ...prev, confirmation_message: e.target.value }))}
                                style={{
                                    width: '100%',
                                    minHeight: '118px',
                                    padding: '10px 12px',
                                    borderRadius: '10px',
                                    border: '1px solid #cbd5e1',
                                    fontSize: '0.86rem',
                                    lineHeight: 1.45,
                                    backgroundColor: 'white',
                                    resize: 'vertical'
                                }}
                            />
                        </div>

                        {/* Vista previa estilo WhatsApp */}
                        <div>
                            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginBottom: '6px' }}>
                                Vista previa WhatsApp
                            </div>
                            <div style={{
                                backgroundColor: '#efeae2',
                                borderRadius: '10px',
                                padding: '12px',
                                border: '1px solid #d6d3cd'
                            }}>
                                <div style={{
                                    backgroundColor: '#d9fdd3',
                                    borderRadius: '10px',
                                    padding: '8px',
                                    boxShadow: '0 1px 1px rgba(0,0,0,0.08)',
                                    maxWidth: '100%',
                                    overflow: 'hidden'
                                }}>
                                    {config.confirmation_image_url && (
                                        <img
                                            src={config.confirmation_image_url}
                                            alt="Vista previa confirmación"
                                            style={{
                                                width: '100%',
                                                maxHeight: '160px',
                                                objectFit: 'cover',
                                                borderRadius: '8px',
                                                marginBottom: config.confirmation_message ? '8px' : 0,
                                                display: 'block'
                                            }}
                                        />
                                    )}
                                    <div style={{
                                        fontSize: '0.82rem',
                                        color: '#111b21',
                                        whiteSpace: 'pre-wrap',
                                        wordBreak: 'break-word',
                                        lineHeight: 1.4
                                    }}>
                                        {config.confirmation_message || (config.confirmation_image_url ? '' : 'Escribe aquí tu mensaje para ver cómo le llegará a la clienta...')}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                        <button
                            onClick={handleSave}
                            disabled={saving}
                            style={{
                                padding: '8px 16px',
                                borderRadius: '8px',
                                border: 'none',
                                backgroundColor: '#10b981',
                                color: 'white',
                                fontSize: '0.84rem',
                                fontWeight: 600,
                                cursor: saving ? 'not-allowed' : 'pointer'
                            }}
                        >
                            {saving ? 'Guardando...' : 'Guardar configuración'}
                        </button>
                        <button
                            onClick={() => handleSendNow(false)}
                            disabled={sending || !config.template_name || appointments.length === 0}
                            style={{
                                padding: '8px 14px',
                                borderRadius: '8px',
                                border: '1px solid #10b981',
                                backgroundColor: 'white',
                                color: '#059669',
                                fontSize: '0.84rem',
                                fontWeight: 600,
                                cursor: (sending || !config.template_name || appointments.length === 0) ? 'not-allowed' : 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px'
                            }}
                        >
                            <Send size={14} />
                            {sending ? 'Enviando...' : `Enviar ahora (${withPhoneCount})`}
                        </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <input
                            type="text"
                            placeholder="Tu WhatsApp para prueba (573...)"
                            value={testPhone}
                            onChange={(e) => setTestPhone(e.target.value)}
                            style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem', width: '205px' }}
                        />
                        <button
                            onClick={() => handleSendNow(true)}
                            disabled={sending || !config.template_name || !testPhone.trim()}
                            style={{
                                padding: '7px 12px',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#f8fafc',
                                color: '#1e293b',
                                fontSize: '0.82rem',
                                fontWeight: 600,
                                cursor: (sending || !config.template_name || !testPhone.trim()) ? 'not-allowed' : 'pointer'
                            }}
                        >
                            Probar
                        </button>
                    </div>
                </div>

                {notice.text && (
                    <div style={{
                        padding: '8px 12px',
                        borderRadius: '8px',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        backgroundColor: notice.type === 'err' ? '#fef2f2' : '#f0fdf4',
                        color: notice.type === 'err' ? '#dc2626' : '#166534',
                        border: `1px solid ${notice.type === 'err' ? '#fecaca' : '#bbf7d0'}`
                    }}>
                        {notice.type === 'err' ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
                        {notice.text}
                    </div>
                )}
            </div>

            {/* Tomorrow Appointments Table */}
            <div style={{
                backgroundColor: 'white',
                borderRadius: '12px',
                border: '1px solid #e2e8f0',
                boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                flexShrink: 0
            }}>
                <div style={{
                    padding: '12px 16px',
                    borderBottom: '1px solid #e2e8f0',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px'
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#1e293b' }}>
                            {reminderType === 'post_care'
                                ? `Clientas atendidas hoy (${appointments.length})`
                                : `Clientas agendadas para mañana (${appointments.length})`}
                        </span>
                        <span style={{ fontSize: '0.76rem', fontWeight: 600, padding: '2px 8px', borderRadius: '999px', backgroundColor: '#dcfce7', color: '#166534' }}>
                            Con WhatsApp: {withPhoneCount}
                        </span>
                        {withoutPhoneCount > 0 && (
                            <span style={{ fontSize: '0.76rem', fontWeight: 600, padding: '2px 8px', borderRadius: '999px', backgroundColor: '#fef9c3', color: '#854d0e' }}>
                                Sin teléfono: {withoutPhoneCount}
                            </span>
                        )}
                    </div>
                    <button
                        onClick={() => fetchPreviewAppointments()}
                        disabled={loadingAppts}
                        style={{
                            padding: '6px 12px',
                            borderRadius: '8px',
                            border: '1px solid #cbd5e1',
                            backgroundColor: 'white',
                            color: '#334155',
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            cursor: loadingAppts ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px'
                        }}
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingAppts ? 'animate-spin' : ''}`} />
                        Actualizar agenda
                    </button>
                </div>

                {apptsError ? (
                    <div style={{ padding: '20px', color: '#dc2626', fontSize: '0.85rem' }}>{apptsError}</div>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                            <thead>
                                <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                                    <th style={{ padding: '10px 14px', fontSize: '0.75rem', fontWeight: 600, color: '#64748b' }}>Hora</th>
                                    <th style={{ padding: '10px 14px', fontSize: '0.75rem', fontWeight: 600, color: '#64748b' }}>Clienta</th>
                                    <th style={{ padding: '10px 14px', fontSize: '0.75rem', fontWeight: 600, color: '#64748b' }}>Servicio</th>
                                    <th style={{ padding: '10px 14px', fontSize: '0.75rem', fontWeight: 600, color: '#64748b' }}>Conversación</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loadingAppts ? (
                                    <tr>
                                        <td colSpan={4} style={{ padding: '24px', textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
                                            Consultando agenda de mañana en Lizto...
                                        </td>
                                    </tr>
                                ) : appointments.length === 0 ? (
                                    <tr>
                                        <td colSpan={4} style={{ padding: '24px', textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
                                            {reminderType === 'post_care'
                                                ? 'No hay citas registradas en Lizto para hoy.'
                                                : 'No hay citas agendadas en Lizto para mañana.'}
                                        </td>
                                    </tr>
                                ) : (
                                    appointments.map((appt) => (
                                        <tr key={appt.reservation_id || `${appt.customer_id}_${appt.start_time}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                            <td style={{ padding: '10px 14px', fontSize: '0.84rem', fontWeight: 600, color: '#1e293b', whiteSpace: 'nowrap' }}>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                                    <Clock size={13} color="#64748b" />
                                                    {formatTime12h(appt.start_time)}
                                                </span>
                                            </td>
                                            <td style={{ padding: '10px 14px', fontSize: '0.84rem', fontWeight: 600, color: '#0f172a' }}>
                                                {appt.customer_name}
                                            </td>
                                            <td style={{ padding: '10px 14px', fontSize: '0.82rem', color: '#475569' }}>
                                                {appt.service_name || '-'}
                                            </td>
                                            <td style={{ padding: '10px 14px', fontSize: '0.82rem' }}>
                                                {appt.cellphone ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => onOpenConversation && onOpenConversation(appt.cellphone, appt.customer_name)}
                                                        style={{
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            gap: '5px',
                                                            padding: '5px 10px',
                                                            borderRadius: '8px',
                                                            border: '1px solid #a7f3d0',
                                                            backgroundColor: '#ecfdf5',
                                                            color: '#065f46',
                                                            fontSize: '0.78rem',
                                                            fontWeight: 600,
                                                            cursor: 'pointer'
                                                        }}
                                                    >
                                                        <MessageSquare size={13} />
                                                        Abrir conversación
                                                    </button>
                                                ) : (
                                                    <span style={{ color: '#dc2626', fontSize: '0.78rem', fontWeight: 500 }}>
                                                        Sin teléfono
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};

export default RemindersDashboard;
