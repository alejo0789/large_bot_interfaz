import React, { useState, useEffect, useCallback } from 'react';
import { X, Calendar, ChevronLeft, ChevronRight, RefreshCw, AlertCircle, Building2 } from 'lucide-react';
import apiFetch from '../../utils/api';
import { DayScheduleGrid } from './ScheduleModal';

const getColombiaTodayIso = () => {
    try {
        return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    } catch (_) {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
};

const addDaysIso = (isoDate, delta) => {
    const [y, m, d] = String(isoDate || getColombiaTodayIso()).split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
    return dt.toISOString().slice(0, 10);
};

const LiztoAgendaModal = ({ isOpen, onClose, inline = false, onSelectSlot }) => {
    const [date, setDate] = useState(() => getColombiaTodayIso());
    const [locations, setLocations] = useState([]);
    const [locationId, setLocationId] = useState('');
    const [specialists, setSpecialists] = useState([]);
    const [loading, setLoading] = useState(false);
    const [statusLoading, setStatusLoading] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [panelWidth, setPanelWidth] = useState(() => {
        try {
            const saved = Number(localStorage.getItem('lizto_agenda_panel_width'));
            if (Number.isFinite(saved) && saved >= 320 && saved <= 1100) return saved;
        } catch (_) {}
        return 480;
    });
    const [isResizing, setIsResizing] = useState(false);

    const handleStartResize = useCallback((e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = panelWidth;
        setIsResizing(true);
        const prevUserSelect = document.body.style.userSelect;
        document.body.style.userSelect = 'none';

        const onMouseMove = (moveEv) => {
            const maxAllowed = Math.max(360, Math.floor(window.innerWidth * 0.72));
            const next = Math.min(maxAllowed, Math.max(300, startWidth + (startX - moveEv.clientX)));
            setPanelWidth(next);
        };

        const onMouseUp = () => {
            setIsResizing(false);
            document.body.style.userSelect = prevUserSelect;
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            setPanelWidth((cur) => {
                try {
                    localStorage.setItem('lizto_agenda_panel_width', String(cur));
                } catch (_) {}
                return cur;
            });
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    }, [panelWidth]);

    const fetchAvailability = useCallback(async (targetDate, targetLoc) => {
        if (!targetDate || !targetLoc) return;
        setLoading(true);
        setErrorMsg('');
        try {
            const params = new URLSearchParams({
                date: targetDate,
                time: '09:00',
                duration_minutes: '60',
                location_id: String(targetLoc)
            });
            const res = await apiFetch(`/api/lizto/calendar/availability?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) {
                setErrorMsg(json.error || json.detail || 'No se pudo consultar la agenda de Lizto.');
                setSpecialists([]);
                return;
            }
            const list = Array.isArray(json.staff)
                ? json.staff
                : (Array.isArray(json.items) ? json.items : []);
            setSpecialists(list);
        } catch (err) {
            setErrorMsg(err.message || 'Error consultando disponibilidad en Lizto.');
            setSpecialists([]);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        (async () => {
            setStatusLoading(true);
            setErrorMsg('');
            try {
                const res = await apiFetch('/api/lizto/status');
                const json = await res.json();
                if (cancelled) return;
                if (!res.ok || !json.configured) {
                    setErrorMsg('Primero conecta tu cuenta de Lizto en Reportes Lizto.');
                    setLocations([]);
                    setLocationId('');
                    return;
                }
                const locs = Array.isArray(json.locations) ? json.locations : [];
                setLocations(locs);
                const defLoc = String(json.default_location_id || locs[0]?.id || '');
                setLocationId(defLoc);
            } catch (err) {
                if (!cancelled) setErrorMsg(err.message || 'No se pudo conectar con Lizto.');
            } finally {
                if (!cancelled) setStatusLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen || !locationId || !date) return;
        fetchAvailability(date, locationId);
    }, [isOpen, locationId, date, fetchAvailability]);

    if (!isOpen) return null;

    const todayIso = getColombiaTodayIso();
    const tomorrowIso = addDaysIso(todayIso, 1);

    const panelCard = (
        <div
            onClick={(e) => e.stopPropagation()}
            style={{
                position: 'relative',
                backgroundColor: '#ffffff',
                borderRadius: inline ? 0 : '12px',
                borderLeft: inline ? '1px solid #e2e8f0' : 'none',
                width: inline ? `${panelWidth}px` : '100%',
                minWidth: inline ? '300px' : undefined,
                maxWidth: inline ? '72vw' : '960px',
                height: inline ? '100%' : undefined,
                maxHeight: inline ? '100%' : '86vh',
                flexShrink: inline ? 0 : undefined,
                display: 'flex',
                flexDirection: 'column',
                boxShadow: inline ? '-4px 0 18px rgba(15, 23, 42, 0.06)' : '0 24px 50px rgba(15, 23, 42, 0.25)',
                overflow: 'hidden'
            }}
        >
            {inline && (
                <div
                    onMouseDown={handleStartResize}
                    onDoubleClick={() => {
                        setPanelWidth(480);
                        try { localStorage.setItem('lizto_agenda_panel_width', '480'); } catch (_) {}
                    }}
                    title="Arrastra para ampliar o reducir el panel (doble clic para restablecer)"
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: '7px',
                        cursor: 'col-resize',
                        zIndex: 20,
                        backgroundColor: isResizing ? 'rgba(79, 70, 229, 0.25)' : 'transparent',
                        transition: 'background-color 0.15s'
                    }}
                    onMouseEnter={(e) => {
                        if (!isResizing) e.currentTarget.style.backgroundColor = 'rgba(79, 70, 229, 0.14)';
                    }}
                    onMouseLeave={(e) => {
                        if (!isResizing) e.currentTarget.style.backgroundColor = 'transparent';
                    }}
                />
            )}
                {/* Compact Single-Row Top Bar */}
                <div style={{
                    padding: '8px 12px',
                    borderBottom: '1px solid #e2e8f0',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '6px',
                    backgroundColor: '#f8fafc'
                }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginRight: '4px' }}>
                        <Calendar size={16} color="#4f46e5" />
                        <span style={{ fontSize: '13.5px', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>
                            Agenda Lizto
                        </span>
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                        <button
                            type="button"
                            onClick={() => setDate((d) => addDaysIso(d, -1))}
                            style={{
                                height: 28,
                                width: 28,
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#ffffff',
                                color: '#334155',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}
                            title="Día anterior"
                        >
                            <ChevronLeft size={14} />
                        </button>
                        <input
                            type="date"
                            value={date}
                            onChange={(e) => setDate(e.target.value)}
                            style={{
                                height: 28,
                                padding: '0 8px',
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                fontSize: '12.5px',
                                fontWeight: 600,
                                color: '#0f172a'
                            }}
                        />
                        <button
                            type="button"
                            onClick={() => setDate((d) => addDaysIso(d, 1))}
                            style={{
                                height: 28,
                                width: 28,
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#ffffff',
                                color: '#334155',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}
                            title="Día siguiente"
                        >
                            <ChevronRight size={14} />
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={() => setDate(todayIso)}
                        style={{
                            height: 26,
                            padding: '0 9px',
                            borderRadius: '999px',
                            border: `1px solid ${date === todayIso ? '#4f46e5' : '#cbd5e1'}`,
                            backgroundColor: date === todayIso ? '#eef2ff' : '#ffffff',
                            color: date === todayIso ? '#4338ca' : '#475569',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            cursor: 'pointer'
                        }}
                    >
                        Hoy
                    </button>
                    <button
                        type="button"
                        onClick={() => setDate(tomorrowIso)}
                        style={{
                            height: 26,
                            padding: '0 9px',
                            borderRadius: '999px',
                            border: `1px solid ${date === tomorrowIso ? '#4f46e5' : '#cbd5e1'}`,
                            backgroundColor: date === tomorrowIso ? '#eef2ff' : '#ffffff',
                            color: date === tomorrowIso ? '#4338ca' : '#475569',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            cursor: 'pointer'
                        }}
                    >
                        Mañana
                    </button>

                    {locations.length > 1 && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            <Building2 size={13} color="#64748b" />
                            <select
                                value={locationId}
                                onChange={(e) => setLocationId(e.target.value)}
                                style={{
                                    height: 28,
                                    padding: '0 6px',
                                    borderRadius: '6px',
                                    border: '1px solid #cbd5e1',
                                    fontSize: '12px',
                                    color: '#0f172a',
                                    maxWidth: 165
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

                    <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <button
                            type="button"
                            onClick={() => fetchAvailability(date, locationId)}
                            disabled={loading || !locationId}
                            style={{
                                height: 28,
                                padding: '0 10px',
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#ffffff',
                                color: '#334155',
                                fontSize: '12px',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px'
                            }}
                        >
                            <RefreshCw size={13} className={loading ? 'spin' : ''} />
                            Actualizar
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            style={{
                                border: 'none',
                                background: 'transparent',
                                color: '#64748b',
                                cursor: 'pointer',
                                padding: '4px',
                                borderRadius: '6px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}
                            title="Cerrar"
                        >
                            <X size={16} />
                        </button>
                    </div>
                </div>

                {/* Body */}
                <div style={{ padding: '8px 12px', flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                    {errorMsg && (
                        <div style={{
                            padding: '10px 12px',
                            borderRadius: '8px',
                            backgroundColor: '#fef2f2',
                            border: '1px solid #fecaca',
                            color: '#991b1b',
                            fontSize: '13px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            marginBottom: '10px'
                        }}>
                            <AlertCircle size={16} />
                            <span>{errorMsg}</span>
                        </div>
                    )}

                    {(statusLoading || loading) ? (
                        <div style={{ padding: '48px 16px', textAlign: 'center', color: '#64748b', fontSize: '13.5px' }}>
                            <RefreshCw size={22} className="spin" style={{ marginBottom: 8 }} />
                            <div>Consultando agenda en Lizto...</div>
                        </div>
                    ) : specialists.length > 0 ? (
                        <DayScheduleGrid
                            date={date}
                            specialists={specialists}
                            selectedStaffId=""
                            selectedTime=""
                            selectedDuration={60}
                            onPickSlot={onSelectSlot ? (sid, slotTime) => onSelectSlot({
                                date,
                                time: slotTime,
                                specialistId: String(sid),
                                locationId
                            }) : undefined}
                        />
                    ) : !errorMsg ? (
                        <div style={{ padding: '48px 16px', textAlign: 'center', color: '#64748b', fontSize: '13.5px' }}>
                            No hay especialistas activos configurados para este día.
                        </div>
                    ) : null}
                </div>
            </div>
    );

    if (inline) return panelCard;

    return (
        <div
            onClick={onClose}
            style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(15, 23, 42, 0.5)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 9999,
                padding: '14px'
            }}
        >
            {panelCard}
        </div>
    );
};

export default LiztoAgendaModal;
