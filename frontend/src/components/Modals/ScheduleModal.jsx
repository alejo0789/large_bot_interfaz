import React, { useState, useEffect, useCallback } from 'react';
import { X, Calendar, Search, Loader2, CheckCircle2, AlertCircle, UserPlus, UserCheck, Shuffle, RotateCcw } from 'lucide-react';
import { motion, useDragControls } from 'framer-motion';
import apiFetch from '../../utils/api';

// Helper functions for parsing natural text into standard API formats
const monthMap = {
    enero: '01', ene: '01',
    febrero: '02', feb: '02',
    marzo: '03', mar: '03',
    abril: '04', abr: '04',
    mayo: '05', may: '05',
    junio: '06', jun: '06',
    julio: '07', jul: '07',
    agosto: '08', ago: '08',
    septiembre: '09', setiembre: '09', sept: '09', sep: '09',
    octubre: '10', oct: '10',
    noviembre: '11', nov: '11',
    diciembre: '12', dic: '12'
};

const monthPattern = Object.keys(monthMap).sort((a, b) => b.length - a.length).join('|');

const parseDateText = (text) => {
    if (!text) return '';
    const lowerText = text.toLowerCase();

    const isoMatch = text.match(/(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/);
    if (isoMatch) return isoMatch[0];

    const slashMatch = text.match(/(0?[1-9]|[12]\d|3[01])[/-](0?[1-9]|1[0-2])[/-](\d{4})/);
    if (slashMatch) {
        const d = slashMatch[1].padStart(2, '0');
        const m = slashMatch[2].padStart(2, '0');
        const y = slashMatch[3];
        return `${y}-${m}-${d}`;
    }

    const match = lowerText.match(new RegExp(`(\\d{1,2})\\s*(?:de)?\\s*(${monthPattern})\\b(?:\\s*(?:de|del)?\\s*(\\d{4}))?`));
    if (match) {
        const d = match[1].padStart(2, '0');
        const m = monthMap[match[2]];
        const y = match[3] || new Date().getFullYear();
        return `${y}-${m}-${d}`;
    }
    return '';
};

const parseTimeText = (text) => {
    if (!text) return '';

    const strictMatch = text.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (strictMatch) return strictMatch[0];

    const match = text.toLowerCase().match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|hrs|horas)?/);
    if (match) {
        let h = parseInt(match[1], 10);
        const m = match[2] || '00';
        const modifier = match[3];
        if (modifier === 'pm' && h < 12) h += 12;
        if (modifier === 'am' && h === 12) h = 0;
        return `${h.toString().padStart(2, '0')}:${m}`;
    }
    return '';
};

const splitName = (fullName) => {
    const cleaned = String(fullName || '').trim().replace(/\s+/g, ' ');
    if (!cleaned) return { first_name: '', last_name: '' };
    const parts = cleaned.split(' ');
    if (parts.length === 1) return { first_name: parts[0], last_name: '.' };
    return { first_name: parts[0], last_name: parts.slice(1).join(' ') };
};

const inputStyle = {
    width: '100%',
    padding: '8px 10px',
    border: '1px solid #d1d5db',
    borderRadius: '6px',
    fontSize: '13.5px',
    boxSizing: 'border-box',
    outline: 'none'
};

const labelStyle = {
    display: 'block',
    fontSize: '12px',
    fontWeight: 600,
    color: '#374151',
    marginBottom: '4px'
};

const timeToMinutes = (hhmm) => {
    const parts = String(hhmm || '').split(':');
    if (parts.length < 2) return 0;
    return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
};

const GRID_START_HOUR = 7;
const GRID_END_HOUR = 20;
const HOUR_HEIGHT = 44; // px per hour
const GRID_HOURS = Array.from({ length: GRID_END_HOUR - GRID_START_HOUR }, (_, i) => GRID_START_HOUR + i);

export const DayScheduleGrid = ({ date, specialists, selectedStaffId, selectedTime, selectedDuration, onPickSlot }) => {
    const [pendingSlot, setPendingSlot] = useState(null);
    useEffect(() => { setPendingSlot(null); }, [date]);

    const totalHeight = GRID_HOURS.length * HOUR_HEIGHT;
    const reqStartMin = selectedTime ? timeToMinutes(selectedTime) : -1;
    const reqEndMin = reqStartMin >= 0 ? reqStartMin + Math.max(15, selectedDuration || 60) : -1;
    const pendStartMin = pendingSlot?.time ? timeToMinutes(pendingSlot.time) : -1;
    const pendEndMin = pendStartMin >= 0 ? pendStartMin + Math.max(15, selectedDuration || 60) : -1;

    return (
        <div style={{
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            border: '1px solid #e2e8f0',
            borderRadius: '10px',
            background: '#ffffff',
            overflow: 'hidden',
            height: '100%',
            maxHeight: '72vh'
        }}>
            <div style={{
                padding: '10px 12px',
                borderBottom: '1px solid #e2e8f0',
                background: '#f8fafc',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                flexShrink: 0
            }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a' }}>
                    📅 Agenda del día · {date}
                </div>
                <div style={{ display: 'flex', gap: '10px', fontSize: '11px', color: '#475569', flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 3, background: '#dbeafe', border: '1px solid #60a5fa' }} />
                        Cita
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 3, background: '#fee2e2', border: '1px solid #f87171' }} />
                        Bloqueo
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 3, background: '#ede9fe', border: '1px solid #7c3aed' }} />
                        Tu cita
                    </span>
                </div>
            </div>

            <div style={{ overflow: 'auto', flex: 1, position: 'relative' }}>
                <div style={{ display: 'inline-flex', minWidth: '100%' }}>
                    {/* Time axis */}
                    <div style={{
                        position: 'sticky',
                        left: 0,
                        zIndex: 5,
                        background: '#f8fafc',
                        borderRight: '1px solid #e2e8f0',
                        width: 52,
                        flexShrink: 0
                    }}>
                        <div style={{
                            position: 'sticky',
                            top: 0,
                            zIndex: 6,
                            height: 44,
                            background: '#f8fafc',
                            borderBottom: '1px solid #e2e8f0'
                        }} />
                        <div style={{ position: 'relative', height: totalHeight }}>
                            {GRID_HOURS.map((h) => (
                                <div
                                    key={h}
                                    style={{
                                        height: HOUR_HEIGHT,
                                        fontSize: '11px',
                                        color: '#64748b',
                                        fontWeight: 600,
                                        textAlign: 'right',
                                        paddingRight: 6,
                                        paddingTop: 2,
                                        boxSizing: 'border-box',
                                        borderBottom: '1px solid #f1f5f9'
                                    }}
                                >
                                    {String(h).padStart(2, '0')}:00
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Specialist columns */}
                    {specialists.map((esp) => {
                        const isSelectedCol = String(esp.id) === String(selectedStaffId);
                        const isPendingCol = pendingSlot && String(esp.id) === String(pendingSlot.staffId);
                        const firstName = String(esp.full_name || '').split(' ')[0];
                        return (
                            <div
                                key={esp.id}
                                style={{
                                    width: 118,
                                    minWidth: 118,
                                    flex: '1 0 118px',
                                    borderRight: '1px solid #e2e8f0',
                                    display: 'flex',
                                    flexDirection: 'column'
                                }}
                            >
                                {/* Sticky column header */}
                                <div
                                    title={esp.full_name}
                                    style={{
                                        position: 'sticky',
                                        top: 0,
                                        zIndex: 4,
                                        height: 44,
                                        padding: '4px 6px',
                                        boxSizing: 'border-box',
                                        borderBottom: '1px solid #e2e8f0',
                                        background: isSelectedCol ? '#ede9fe' : (esp.available ? '#f0fdf4' : '#fef2f2'),
                                        color: isSelectedCol ? '#5b21b6' : (esp.available ? '#166534' : '#991b1b'),
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        textAlign: 'center',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        lineHeight: 1.15
                                    }}
                                >
                                    <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {firstName}
                                    </span>
                                    <span style={{ fontSize: '9.5px', fontWeight: 600, opacity: 0.85 }}>
                                        {esp.available ? 'Libre' : 'Ocupado'}
                                    </span>
                                </div>

                                {/* Hour slots + absolute event blocks */}
                                <div style={{ position: 'relative', height: totalHeight, background: '#ffffff' }}>
                                    {GRID_HOURS.map((h) => {
                                        const slotTime = `${String(h).padStart(2, '0')}:00`;
                                        return (
                                            <div
                                                key={h}
                                                title={`Preseleccionar ${esp.full_name} a las ${slotTime}`}
                                                onClick={() => setPendingSlot({ staffId: esp.id, staffName: esp.full_name, time: slotTime })}
                                                style={{
                                                    height: HOUR_HEIGHT,
                                                    borderBottom: '1px solid #f1f5f9',
                                                    boxSizing: 'border-box',
                                                    cursor: 'pointer'
                                                }}
                                                onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f3ff'; }}
                                                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                            />
                                        );
                                    })}

                                    {/* Confirmed / initial selected slot (purple) */}
                                    {isSelectedCol && reqStartMin >= GRID_START_HOUR * 60 && reqEndMin > reqStartMin && (
                                        <div
                                            style={{
                                                position: 'absolute',
                                                left: 2,
                                                right: 2,
                                                top: ((reqStartMin - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT,
                                                height: Math.max(16, ((Math.min(reqEndMin, GRID_END_HOUR * 60) - reqStartMin) / 60) * HOUR_HEIGHT),
                                                background: 'rgba(124, 58, 237, 0.2)',
                                                border: '2px solid #7c3aed',
                                                borderRadius: 6,
                                                pointerEvents: 'none',
                                                zIndex: 2,
                                                padding: '2px 4px',
                                                boxSizing: 'border-box',
                                                fontSize: '9.5px',
                                                fontWeight: 700,
                                                color: '#5b21b6',
                                                overflow: 'hidden'
                                            }}
                                        >
                                            Tu cita ({selectedTime})
                                        </div>
                                    )}

                                    {/* Pending clicked slot (gray until confirmed) */}
                                    {isPendingCol && pendStartMin >= GRID_START_HOUR * 60 && pendEndMin > pendStartMin && (
                                        <div
                                            style={{
                                                position: 'absolute',
                                                left: 2,
                                                right: 2,
                                                top: ((pendStartMin - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT,
                                                height: Math.max(
                                                    selectedTime && pendingSlot.time !== selectedTime ? 72 : 52,
                                                    ((Math.min(pendEndMin, GRID_END_HOUR * 60) - pendStartMin) / 60) * HOUR_HEIGHT
                                                ),
                                                background: 'rgba(241, 245, 249, 0.96)',
                                                border: '2px dashed #64748b',
                                                borderRadius: 6,
                                                pointerEvents: 'auto',
                                                zIndex: 5,
                                                padding: '3px 4px',
                                                boxSizing: 'border-box',
                                                fontSize: '9.5px',
                                                fontWeight: 700,
                                                color: '#1e293b',
                                                overflow: 'hidden',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                justifyContent: 'flex-start',
                                                gap: '4px',
                                                boxShadow: '0 4px 10px rgba(15,23,42,0.16)'
                                            }}
                                        >
                                            <div style={{ lineHeight: 1.15 }}>
                                                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                    {firstName} · <span style={{ color: '#475569' }}>{pendingSlot.time}</span>
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onPickSlot(pendingSlot.staffId, pendingSlot.time);
                                                    setPendingSlot(null);
                                                }}
                                                style={{
                                                    width: '100%',
                                                    padding: '3px 4px',
                                                    borderRadius: '4px',
                                                    border: 'none',
                                                    background: '#334155',
                                                    color: 'white',
                                                    fontSize: '9.5px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer'
                                                }}
                                            >
                                                Confirmar
                                            </button>
                                            {selectedTime && pendingSlot.time !== selectedTime && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onPickSlot(pendingSlot.staffId, selectedTime);
                                                        setPendingSlot(null);
                                                    }}
                                                    style={{
                                                        width: '100%',
                                                        padding: '2px 4px',
                                                        borderRadius: '4px',
                                                        border: '1px solid #94a3b8',
                                                        background: 'white',
                                                        color: '#334155',
                                                        fontSize: '8.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                        whiteSpace: 'nowrap',
                                                        overflow: 'hidden',
                                                        textOverflow: 'ellipsis'
                                                    }}
                                                >
                                                    Solicitada: {selectedTime}
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    {/* Existing events & blocks */}
                                    {(esp.events || []).map((ev, idx) => {
                                        const sMin = Math.max(GRID_START_HOUR * 60, timeToMinutes(ev.start));
                                        const eMin = Math.min(GRID_END_HOUR * 60, timeToMinutes(ev.end));
                                        if (eMin <= sMin) return null;
                                        const isBlock = ev.kind === 'block';
                                        const top = ((sMin - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT;
                                        const height = Math.max(18, ((eMin - sMin) / 60) * HOUR_HEIGHT - 1);
                                        return (
                                            <div
                                                key={idx}
                                                title={`${ev.start}–${ev.end} · ${ev.title}`}
                                                style={{
                                                    position: 'absolute',
                                                    left: 2,
                                                    right: 2,
                                                    top,
                                                    height,
                                                    borderRadius: 5,
                                                    padding: '2px 4px',
                                                    boxSizing: 'border-box',
                                                    background: isBlock ? '#fee2e2' : '#dbeafe',
                                                    border: `1px solid ${isBlock ? '#f87171' : '#60a5fa'}`,
                                                    color: isBlock ? '#991b1b' : '#1e40af',
                                                    fontSize: '9.5px',
                                                    lineHeight: 1.15,
                                                    overflow: 'hidden',
                                                    zIndex: 3
                                                }}
                                            >
                                                <div style={{ fontWeight: 700 }}>{ev.start}–{ev.end}</div>
                                                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                    {isBlock ? 'Bloqueo' : ev.title}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

const ScheduleModal = ({ isOpen, onClose, initialData, onSubmit }) => {
    const [formData, setFormData] = useState({
        nombre: '',
        cedula: '',
        telefono: '',
        correo: '',
        service_id: '',
        abono: 'si',
        valor: '20000',
        pay_method_id: '',
        voucher_category_id: '',
        fecha: '',
        hora: '',
        referencia: '',
        especialista_id: '',
        ignore_schedule: false
    });

    // Lizto connection & metadata
    const [liztoReady, setLiztoReady] = useState(true);
    const [loadingMeta, setLoadingMeta] = useState(false);
    const [locations, setLocations] = useState([]);
    const [locationId, setLocationId] = useState('');
    const [services, setServices] = useState([]);
    const [paymentMethods, setPaymentMethods] = useState([]);
    const [voucherCategories, setVoucherCategories] = useState([]);
    const [registerState, setRegisterState] = useState(null);
    const [datasheetTemplates, setDatasheetTemplates] = useState([]);
    const [selectedDatasheetId, setSelectedDatasheetId] = useState('');
    const [customerDatasheets, setCustomerDatasheets] = useState([]);
    const [showBankPicker, setShowBankPicker] = useState(false);
    const [bankPayments, setBankPayments] = useState([]);
    const [bankLoading, setBankLoading] = useState(false);
    const [bankSearch, setBankSearch] = useState('');
    const [includeYesterdayBank, setIncludeYesterdayBank] = useState(false);
    const [selectedBankPayment, setSelectedBankPayment] = useState(null);

    // Customer lookup
    const [customerSearching, setCustomerSearching] = useState(false);
    const [matchedCustomer, setMatchedCustomer] = useState(null);
    const [customerCandidates, setCustomerCandidates] = useState([]);
    const [customerLookupDone, setCustomerLookupDone] = useState(false);

    // Availability
    const [especialistas, setEspecialistas] = useState([]);
    const [showVerLibresGrid, setShowVerLibresGrid] = useState(false);
    const [isLoadingEspecialistas, setIsLoadingEspecialistas] = useState(false);

    // Status
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [infoMsg, setInfoMsg] = useState('');
    const [stepResults, setStepResults] = useState(null);
    const [bookingSuccess, setBookingSuccess] = useState(false);
    const [restoredDraft, setRestoredDraft] = useState(false);
    const [modalSize, setModalSize] = useState(null);
    const modalRef = React.useRef(null);
    const wasOpenRef = React.useRef(false);
    const lastSearchedCedulaRef = React.useRef('');
    const draftsRef = React.useRef({});
    const activeDraftKeyRef = React.useRef('');
    const dragControls = useDragControls();

    const findDefaultGarantiaDatasheetId = useCallback((items) => {
        if (!Array.isArray(items) || items.length === 0) return '';
        const norm = (s) => String(s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
        const exact = items.find((d) => {
            const t = norm(d.title);
            return t.includes('consentimiento') && t.includes('garantia');
        });
        const fallback = exact || items.find((d) => norm(d.title).includes('garantia'));
        return fallback ? String(fallback.id) : '';
    }, []);

    const buildInitialForm = useCallback((data) => {
        let extractedName = data?.contactName || '';
        let cedula = '';
        let telefono = '';
        let correo = '';
        let fechaText = '';
        let horaText = '';

        if (data?.messageText) {
            const messageText = String(data.messageText)
                .replace(/\*+/g, '')
                .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
            const extractValue = (pattern) => {
                const match = messageText.match(pattern);
                return match ? match[1].trim() : '';
            };

            const parsedNombre = extractValue(/Nombre(?:\s+Completo)?:\s*(.+)/i);
            const parsedCedula = extractValue(/C[eé]dula:\s*(.+)/i);
            const parsedTelefono = extractValue(/Tel[eé]fono:\s*(.+)/i);
            const parsedCorreo = extractValue(/Correo:\s*(.+)/i);
            const parsedFecha = extractValue(/Fecha(?:\s+de\s+tu\s+cita)?:\s*(.+)/i);
            const parsedHora = extractValue(/Hora(?:\s+de\s+tu\s+cita)?:\s*(.+)/i);

            const lines = messageText.split('\n').map((l) => l.trim()).filter(Boolean);
            const unlabeledLines = lines.filter(
                (l) => !/^(Nombre(?:\s+Completo)?|C[eé]dula|Tel[eé]fono|Correo|Fecha(?:\s+de\s+tu\s+cita)?|Hora(?:\s+de\s+tu\s+cita)?):/i.test(l)
            );
            const monthsFilter = Object.keys(monthMap);
            const isDateLine = (l) => monthsFilter.some((m) => l.toLowerCase().includes(m)) || /\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(l);
            const isTimeLine = (l) => /\b(am|pm)\b/i.test(l) || /^\d{1,2}:\d{2}/.test(l);

            const nameCandidate = unlabeledLines.find(
                (l) => !l.includes('@') && l.replace(/\D/g, '').length < 6 && !isDateLine(l) && !isTimeLine(l)
            );
            const digitLines = unlabeledLines.filter((l) => l.replace(/\D/g, '').length >= 7);
            const dateLine = unlabeledLines.find((l) => isDateLine(l));
            const timeLine = unlabeledLines.find((l) => isTimeLine(l) && l !== dateLine);
            const emailLine = unlabeledLines.find((l) => l.includes('@'));

            if (parsedNombre) {
                extractedName = parsedNombre;
            } else if (nameCandidate) {
                extractedName = nameCandidate.slice(0, 80);
            }

            cedula = parsedCedula || (digitLines.length >= 2 ? digitLines[0].replace(/\D/g, '').trim() : '');
            telefono = parsedTelefono || (
                digitLines.length >= 2
                    ? digitLines[1].replace(/\D/g, '').trim()
                    : (digitLines.length === 1 ? digitLines[0].replace(/\D/g, '').trim() : '')
            );
            correo = parsedCorreo || emailLine || '';
            fechaText = parsedFecha || dateLine || '';
            horaText = parsedHora || timeLine || '';
        }

        return {
            nombre: extractedName,
            cedula,
            telefono: telefono || String(data?.contactPhone || '').replace(/^57(?=\d{10}$)/, ''),
            correo,
            service_id: '',
            abono: 'si',
            valor: '20000',
            pay_method_id: '',
            voucher_category_id: '',
            fecha: data?.presetFecha || parseDateText(fechaText),
            hora: data?.presetHora || parseTimeText(horaText),
            referencia: '',
            especialista_id: data?.presetEspecialistaId ? String(data.presetEspecialistaId) : '',
            ignore_schedule: false
        };
    }, []);

    const searchCustomerInLizto = useCallback(async (query, locId) => {
        const q = String(query || '').trim();
        if (!q || !locId) return;
        setCustomerSearching(true);
        setCustomerCandidates([]);
        try {
            const params = new URLSearchParams({ q, location_id: String(locId), limit: '5' });
            const res = await apiFetch(`/api/lizto/customers/search?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) return;
            const items = json.items || [];
            setCustomerLookupDone(true);
            if (items.length === 1) {
                setMatchedCustomer(items[0]);
            } else if (items.length > 1) {
                // Exact ID or phone match if possible
                const cleanQ = q.replace(/\D/g, '');
                const exact = cleanQ
                    ? items.find((c) =>
                        String(c.identification || '').replace(/\D/g, '') === cleanQ ||
                        String(c.cellphone || '').replace(/\D/g, '').endsWith(cleanQ.slice(-10))
                    )
                    : null;
                if (exact) {
                    setMatchedCustomer(exact);
                } else {
                    setCustomerCandidates(items);
                    setMatchedCustomer(null);
                }
            } else {
                setMatchedCustomer(null);
            }
        } catch (err) {
            console.warn('Error buscando cliente en Lizto:', err);
        } finally {
            setCustomerSearching(false);
        }
    }, []);

    const loadLocationData = useCallback(async (locId, allowSessionReset = true) => {
        if (!locId) return;
        setLoadingMeta(true);
        try {
            const fetchServicesOnce = async (forceRefresh = false) => {
                const q = forceRefresh ? '&refresh=true' : '';
                const res = await apiFetch(`/api/lizto/services?location_id=${encodeURIComponent(locId)}${q}`);
                if (!res.ok) return null;
                const json = await res.json();
                return Array.isArray(json.items) ? json.items : [];
            };

            const [firstItems, billRes] = await Promise.all([
                fetchServicesOnce(false).catch(() => null),
                apiFetch(`/api/lizto/billing/meta?location_id=${encodeURIComponent(locId)}`)
            ]);

            let items = firstItems;
            let billJson = billRes.ok ? await billRes.json() : null;
            const pmsFirst = billJson?.payment_methods || [];

            if (allowSessionReset && ((!items || items.length === 0) || pmsFirst.length === 0)) {
                const refreshRes = await apiFetch('/api/lizto/refresh-session', {
                    method: 'POST',
                    body: JSON.stringify({ location_id: Number(locId) })
                }).catch(() => null);
                if (refreshRes?.ok) {
                    const [retriedItems, retriedBillRes] = await Promise.all([
                        fetchServicesOnce(true).catch(() => null),
                        apiFetch(`/api/lizto/billing/meta?location_id=${encodeURIComponent(locId)}`)
                    ]);
                    if (retriedItems && retriedItems.length > 0) items = retriedItems;
                    if (retriedBillRes?.ok) billJson = await retriedBillRes.json();
                }
            }

            if (items && items.length > 0) {
                setServices(items);
                const defaultCali = items.find((s) => String(s.name || '').toLowerCase().includes('corto/medio hasta la cintura'));
                const alisado = items.find((s) => String(s.name || '').toLowerCase().includes('alisado'));
                const picked = defaultCali || alisado || items[0];
                if (picked) {
                    setFormData((prev) => (prev.service_id ? prev : { ...prev, service_id: String(picked.id) }));
                }
            }
            if (billJson) {
                const pms = billJson.payment_methods || [];
                const vcs = billJson.voucher_categories || [];
                setPaymentMethods(pms);
                setVoucherCategories(vcs);
                setRegisterState(billJson.register_state || null);
                const defaultPm = pms.find((p) => /bancolombia|nequi|transfer|consign/i.test(p.name)) || pms[0];
                setFormData((prev) => ({
                    ...prev,
                    pay_method_id: prev.pay_method_id || (defaultPm ? String(defaultPm.id) : ''),
                    voucher_category_id: prev.voucher_category_id || (vcs[0] ? String(vcs[0].id) : '')
                }));
            }
        } catch (err) {
            console.warn('Error cargando metadata Lizto:', err);
        } finally {
            setLoadingMeta(false);
        }
    }, []);

    // Persist draft per conversation while modal is open and not yet submitted
    useEffect(() => {
        if (!isOpen || bookingSuccess || !activeDraftKeyRef.current) return;
        draftsRef.current[activeDraftKeyRef.current] = {
            formData,
            locationId,
            selectedDatasheetId,
            selectedBankPayment,
            matchedCustomer,
            especialistas
        };
    }, [isOpen, bookingSuccess, formData, locationId, selectedDatasheetId, selectedBankPayment, matchedCustomer, especialistas]);

    // Populate parsed fields & load Lizto status only when modal transitions closed -> open
    useEffect(() => {
        if (!isOpen) {
            wasOpenRef.current = false;
            return;
        }
        if (wasOpenRef.current || !initialData) return;
        wasOpenRef.current = true;

        const draftKey = String(initialData.conversationId || initialData.contactPhone || 'default');
        activeDraftKeyRef.current = draftKey;
        const savedDraft = draftsRef.current[draftKey];
        const parsedForm = buildInitialForm(initialData);

        const nextForm = savedDraft
            ? {
                ...savedDraft.formData,
                ...(initialData.presetFecha ? { fecha: initialData.presetFecha } : {}),
                ...(initialData.presetHora ? { hora: initialData.presetHora } : {}),
                ...(initialData.presetEspecialistaId ? { especialista_id: String(initialData.presetEspecialistaId) } : {})
            }
            : parsedForm;

        setFormData(nextForm);
        setEspecialistas(savedDraft?.especialistas || []);
        setShowVerLibresGrid(false);
        setErrorMsg('');
        setInfoMsg('');
        setStepResults(null);
        setBookingSuccess(false);
        setMatchedCustomer(savedDraft?.matchedCustomer || null);
        setCustomerCandidates([]);
        setCustomerLookupDone(Boolean(savedDraft?.matchedCustomer));
        setSelectedDatasheetId(savedDraft?.selectedDatasheetId || '');
        setCustomerDatasheets([]);
        setShowBankPicker(false);
        setBankPayments([]);
        setBankSearch('');
        setSelectedBankPayment(savedDraft?.selectedBankPayment || null);
        setRestoredDraft(Boolean(savedDraft));
        lastSearchedCedulaRef.current = String(nextForm.cedula || '').trim();

        (async () => {
            try {
                const res = await apiFetch('/api/lizto/status');
                const json = await res.json();
                if (!res.ok || !json.configured) {
                    setLiztoReady(false);
                    setErrorMsg('Primero conecta tu cuenta de Lizto en el módulo Reportes Lizto.');
                    return;
                }
                setLiztoReady(true);
                apiFetch('/api/lizto/datasheet-templates')
                    .then((r) => (r.ok ? r.json() : null))
                    .then((dsJson) => {
                        if (dsJson && Array.isArray(dsJson.items)) {
                            setDatasheetTemplates(dsJson.items);
                            if (!savedDraft) {
                                const defId = findDefaultGarantiaDatasheetId(dsJson.items);
                                if (defId) setSelectedDatasheetId(defId);
                            }
                        }
                    })
                    .catch(() => {});
                const locs = json.locations || [];
                setLocations(locs);
                const defLoc = String(
                    initialData.presetLocationId ||
                    savedDraft?.locationId ||
                    json.default_location_id ||
                    locs[0]?.id ||
                    ''
                );
                setLocationId(defLoc);
                if (defLoc) {
                    await loadLocationData(defLoc);
                    if (initialData.presetFecha && initialData.presetHora) {
                        try {
                            const avParams = new URLSearchParams({
                                date: initialData.presetFecha,
                                time: initialData.presetHora,
                                duration_minutes: '60',
                                location_id: defLoc
                            });
                            const avRes = await apiFetch(`/api/lizto/calendar/availability?${avParams.toString()}`);
                            if (avRes.ok) {
                                const avJson = await avRes.json();
                                setEspecialistas(Array.isArray(avJson.staff) ? avJson.staff : []);
                            }
                        } catch (_) {}
                    }
                    if (!savedDraft?.matchedCustomer) {
                        const lookupQ = nextForm.cedula || nextForm.telefono || initialData.contactPhone || nextForm.nombre;
                        if (lookupQ) {
                            searchCustomerInLizto(lookupQ, defLoc);
                        }
                    }
                }
            } catch (err) {
                setLiztoReady(false);
                setErrorMsg(err.message || 'No se pudo conectar con Lizto.');
            }
        })();
    }, [isOpen, initialData, buildInitialForm, loadLocationData, searchCustomerInLizto]);

    useEffect(() => {
        if (!matchedCustomer?.id) {
            setCustomerDatasheets([]);
            return;
        }
        let cancelled = false;
        apiFetch(`/api/lizto/customers/${encodeURIComponent(matchedCustomer.id)}/datasheets`)
            .then((r) => (r.ok ? r.json() : null))
            .then((json) => {
                if (!cancelled && json && Array.isArray(json.items)) {
                    setCustomerDatasheets(json.items);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [matchedCustomer?.id]);

    useEffect(() => {
        if (!isOpen || !liztoReady || !locationId) return;
        const cleanCedula = String(formData.cedula || '').trim();
        if (cleanCedula.length < 5) return;
        if (cleanCedula === lastSearchedCedulaRef.current) return;

        const timer = setTimeout(() => {
            lastSearchedCedulaRef.current = cleanCedula;
            searchCustomerInLizto(cleanCedula, locationId);
        }, 550);

        return () => clearTimeout(timer);
    }, [isOpen, liztoReady, locationId, formData.cedula, searchCustomerInLizto]);

    const handleChange = (e) => {
        const { name, value, type, checked } = e.target;
        setFormData((prev) => ({
            ...prev,
            [name]: type === 'checkbox' ? checked : value
        }));
    };

    const selectedService = services.find((s) => String(s.id) === String(formData.service_id));
    const selectedPayMethod = paymentMethods.find((pm) => String(pm.id) === String(formData.pay_method_id));
    const requiresPaymentCode = formData.abono === 'si' && selectedPayMethod && /bancolombia|nequi/i.test(selectedPayMethod.name || '');

    const consultarDisponibilidad = async () => {
        if (!formData.fecha || !formData.hora) {
            setErrorMsg('Selecciona fecha y hora para consultar disponibilidad.');
            return;
        }
        if (!locationId) {
            setErrorMsg('Selecciona una sede de Lizto.');
            return;
        }

        setErrorMsg('');
        setInfoMsg('');
        setIsLoadingEspecialistas(true);
        setEspecialistas([]);

        try {
            const duration = selectedService?.duration_minutes || 60;
            const params = new URLSearchParams({
                date: formData.fecha,
                time: formData.hora,
                duration_minutes: String(duration),
                location_id: String(locationId)
            });
            const res = await apiFetch(`/api/lizto/calendar/availability?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) {
                throw new Error(json.error || 'Error consultando disponibilidad en Lizto.');
            }
            const list = json.staff || [];
            setEspecialistas(list);
            setShowVerLibresGrid(true);
            const firstFree = list.find((s) => s.available) || list[0];
            if (firstFree) {
                setFormData((prev) => ({ ...prev, especialista_id: String(firstFree.id) }));
            }
            const freeCount = list.filter((s) => s.available).length;
            setInfoMsg(`${freeCount} especialista${freeCount !== 1 ? 's' : ''} libre${freeCount !== 1 ? 's' : ''} en este horario.`);
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setIsLoadingEspecialistas(false);
        }
    };

    const searchBankPayments = useCallback(async (overrideSearch = bankSearch, overrideYesterday = includeYesterdayBank) => {
        const amt = Number(formData.valor || 20000);
        setBankLoading(true);
        try {
            const q = new URLSearchParams({
                amount: String(amt > 0 ? amt : 20000),
                include_yesterday: overrideYesterday ? 'true' : 'false'
            });
            if (overrideSearch && overrideSearch.trim()) {
                q.set('search', overrideSearch.trim());
            }
            const res = await apiFetch(`/api/payments/available-for-deposit?${q.toString()}`);
            const json = await res.json().catch(() => ({}));
            if (res.ok && Array.isArray(json.items)) {
                setBankPayments(json.items);
            } else {
                setBankPayments([]);
            }
        } catch (_) {
            setBankPayments([]);
        } finally {
            setBankLoading(false);
        }
    }, [formData.valor, bankSearch, includeYesterdayBank]);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!liztoReady) return;
        if (!formData.nombre.trim()) {
            setErrorMsg('El nombre del cliente es obligatorio.');
            return;
        }
        if (!matchedCustomer?.id && !formData.cedula.trim() && !formData.telefono.trim()) {
            setErrorMsg('Para crear un cliente nuevo en Lizto debes ingresar su Cédula o Celular.');
            return;
        }
        if (!formData.service_id) {
            setErrorMsg('Selecciona un servicio.');
            return;
        }
        if (!formData.fecha || !formData.hora) {
            setErrorMsg('Selecciona fecha y hora.');
            return;
        }
        if (!formData.especialista_id) {
            setErrorMsg('Consulta disponibilidad y selecciona un especialista.');
            return;
        }
        if (requiresPaymentCode && !formData.referencia.trim()) {
            setErrorMsg(`Para abonos con ${selectedPayMethod.name} debes ingresar el código de aprobación / referencia de pago.`);
            return;
        }

        setIsSubmitting(true);
        setErrorMsg('');
        setInfoMsg('');
        const progress = { customer: null, reservation: null, deposit: null, depositError: null };

        try {
            // 1. Resolve or create customer in Lizto
            let customerId = matchedCustomer?.id || null;
            if (!customerId) {
                const { first_name, last_name } = splitName(formData.nombre);
                const cRes = await apiFetch('/api/lizto/customers', {
                    method: 'POST',
                    body: JSON.stringify({
                        first_name,
                        last_name,
                        identification: formData.cedula,
                        cellphone: formData.telefono,
                        email: formData.correo,
                        location_id: Number(locationId)
                    })
                });
                const cJson = await cRes.json();
                if (!cRes.ok || !cJson.customer?.id) {
                    throw new Error(cJson.error || 'No se pudo crear el cliente en Lizto.');
                }
                customerId = cJson.customer.id;
                setMatchedCustomer(cJson.customer);
                progress.customer = `Cliente creado (#${customerId})`;
            } else {
                progress.customer = `Cliente existente (#${customerId})`;
            }

            // 2. Create reservation in Lizto
            const rRes = await apiFetch('/api/lizto/reservations', {
                method: 'POST',
                body: JSON.stringify({
                    customer_id: Number(customerId),
                    staff_id: Number(formData.especialista_id),
                    service_id: Number(formData.service_id),
                    date: formData.fecha,
                    time: formData.hora,
                    duration_minutes: selectedService?.duration_minutes || 60,
                    price_id: selectedService?.price_id || null,
                    price_value: selectedService?.price || 0,
                    note: formData.referencia,
                    ignore_schedule: Boolean(formData.ignore_schedule),
                    location_id: Number(locationId)
                })
            });
            const rJson = await rRes.json();
            if (!rRes.ok) {
                throw new Error(rJson.error || 'No se pudo crear la cita en Lizto.');
            }
            const resId = rJson.reservation?.id;
            progress.reservation = resId ? `Cita creada (#${resId})` : 'Cita creada';

            // 3. Optional deposit / abono
            if (formData.abono === 'si' && parseFloat(formData.valor) > 0 && formData.pay_method_id) {
                try {
                    const dRes = await apiFetch('/api/lizto/vouchers/deposit', {
                        method: 'POST',
                        body: JSON.stringify({
                            customer_id: Number(customerId),
                            amount: parseFloat(formData.valor),
                            pay_method_id: Number(formData.pay_method_id),
                            voucher_category_id: formData.voucher_category_id ? Number(formData.voucher_category_id) : null,
                            note: formData.referencia || `Abono cita ${formData.fecha} ${formData.hora}`,
                            payment_verification_code: requiresPaymentCode ? formData.referencia.trim() : '',
                            location_id: Number(locationId),
                            register_closed: Boolean(registerState && registerState.is_open === false),
                            register_date: registerState?.date || null,
                            pay_method_name: selectedPayMethod?.name || '',
                            customer_name: formData.nombre || ''
                        })
                    });
                    const dJson = await dRes.json();
                    if (!dRes.ok) {
                        progress.depositError = dJson.error || 'No se pudo registrar el abono automáticamente.';
                    } else {
                        const doc = dJson.transaction?.full_consecutive || dJson.transaction?.id;
                        progress.deposit = doc ? `Abono registrado (${doc})` : 'Abono registrado';
                        if (selectedBankPayment?.id) {
                            apiFetch(`/api/payments/${selectedBankPayment.id}/allocate`, {
                                method: 'POST',
                                body: JSON.stringify({
                                    amount: Number(formData.valor || 20000),
                                    customer_name: formData.nombre,
                                    customer_phone: formData.telefono,
                                    lizto_transaction_id: doc ? String(doc) : null
                                })
                            }).catch(() => {});
                        }
                    }
                } catch (depErr) {
                    progress.depositError = depErr.message;
                }
            }

            setStepResults(progress);

            // Build confirmation message for chat input
            const dateParts = formData.fecha.split('-');
            const dateObj = new Date(parseInt(dateParts[0], 10), parseInt(dateParts[1], 10) - 1, parseInt(dateParts[2], 10));
            const dias = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
            const meses = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
            const diaStr = dias[dateObj.getDay()];
            const mesStr = meses[dateObj.getMonth()];

            let [hh, mm] = formData.hora.split(':');
            let hInt = parseInt(hh, 10);
            const ampm = hInt >= 12 ? 'PM' : 'AM';
            if (hInt > 12) hInt -= 12;
            if (hInt === 0) hInt = 12;
            const hStr = `${hInt.toString().padStart(2, '0')}:${mm} ${ampm}`;

            const locName = locations.find((l) => String(l.id) === String(locationId))?.name || 'Sede Principal';
            const selectedDatasheet = datasheetTemplates.find(
                (d) => String(d.id) === String(selectedDatasheetId)
            );
            let finalFichaUrl = '';
            if (selectedDatasheet) {
                try {
                    const dsRes = await apiFetch('/api/lizto/datasheet-templates/send', {
                        method: 'POST',
                        body: JSON.stringify({
                            template_id: Number(selectedDatasheet.id),
                            customer_id: Number(customerId),
                            location_id: Number(locationId),
                            destination: formData.telefono || matchedCustomer?.cellphone || ''
                        })
                    });
                    const dsJson = await dsRes.json().catch(() => ({}));
                    if (dsRes.ok && dsJson.short_url) {
                        finalFichaUrl = dsJson.short_url;
                        progress.ficha = `Enlace personalizado generado (${selectedDatasheet.title})`;
                    } else {
                        finalFichaUrl = selectedDatasheet.short_url || '';
                        progress.fichaError = dsJson.error || 'No se pudo generar enlace personalizado; se usó el enlace general.';
                    }
                } catch (dsErr) {
                    finalFichaUrl = selectedDatasheet.short_url || '';
                    progress.fichaError = dsErr.message;
                }
                setStepResults({ ...progress });
            }
            const fichaSuffix = finalFichaUrl
                ? `\n\n📋 Por favor diligencia tu ficha técnica: ${finalFichaUrl}`
                : '';
            const scheduleDetails = `Hola ${formData.nombre}, te escribimos de CLUB DE ALISADOS LARGE SAS. Tu reserva ha sido agendada para el día: 📅 ${diaStr} ${dateParts[2]} de ${mesStr} - ${dateParts[0]} ⏰ Hora: ${hStr} 📍 Sede ${locName}.${fichaSuffix}`;

            if (onSubmit) {
                onSubmit(scheduleDetails, formData);
            }

            // Clear saved draft for this conversation and show success screen
            if (activeDraftKeyRef.current) {
                delete draftsRef.current[activeDraftKeyRef.current];
            }
            setRestoredDraft(false);
            setBookingSuccess(true);
        } catch (error) {
            setErrorMsg(error.message);
            setStepResults(progress);
        } finally {
            setIsSubmitting(false);
        }
    };

    const showCalendarPanel = showVerLibresGrid && especialistas.length > 0 && !bookingSuccess;

    useEffect(() => {
        setModalSize(null);
    }, [showCalendarPanel, isOpen]);

    const startResize = useCallback((edge, e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = modalRef.current?.getBoundingClientRect();
        if (!rect) return;
        const startX = e.clientX;
        const startY = e.clientY;
        const startW = rect.width;
        const startH = rect.height;

        const onMove = (ev) => {
            const maxW = Math.round(window.innerWidth * 0.96);
            const maxH = Math.round(window.innerHeight * 0.95);
            setModalSize({
                width: edge === 'bottom' ? startW : Math.min(maxW, Math.max(420, Math.round(startW + (ev.clientX - startX)))),
                height: edge === 'right' ? startH : Math.min(maxH, Math.max(320, Math.round(startH + (ev.clientY - startY))))
            });
        };
        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    }, []);

    if (!isOpen) return null;

    return (
        <div
            className="modal-overlay"
            style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'transparent',
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 9999,
                padding: '12px'
            }}
        >
            <motion.div
                ref={modalRef}
                key={showCalendarPanel ? 'expanded' : 'compact'}
                className="modal-content"
                drag
                dragControls={dragControls}
                dragListener={false}
                dragMomentum={false}
                onPointerDown={(e) => {
                    if (!e.target.closest('input, select, textarea, button, a, label, [data-resize-handle]')) {
                        dragControls.start(e);
                    }
                }}
                style={{
                    position: 'relative',
                    background: 'white',
                    borderRadius: '12px',
                    border: '1px solid #cbd5e1',
                    width: modalSize?.width ? `${modalSize.width}px` : '100%',
                    height: modalSize?.height ? `${modalSize.height}px` : 'auto',
                    pointerEvents: 'auto',
                    maxWidth: modalSize?.width ? '96vw' : (showCalendarPanel ? '1140px' : '540px'),
                    padding: '20px',
                    maxHeight: modalSize?.height ? '95vh' : '88vh',
                    overflowY: 'auto',
                    boxShadow: '0px 22px 50px rgba(15,23,42,0.28)',
                    transition: modalSize ? 'none' : 'max-width 0.2s ease'
                }}
            >
                <div
                    data-resize-handle="right"
                    onPointerDown={(e) => startResize('right', e)}
                    title="Arrastra para ampliar el ancho"
                    style={{ position: 'absolute', top: 12, bottom: 16, right: 0, width: 8, cursor: 'ew-resize', zIndex: 20 }}
                />
                <div
                    data-resize-handle="bottom"
                    onPointerDown={(e) => startResize('bottom', e)}
                    title="Arrastra para ampliar el alto"
                    style={{ position: 'absolute', left: 12, right: 16, bottom: 0, height: 8, cursor: 'ns-resize', zIndex: 20 }}
                />
                <div
                    data-resize-handle="corner"
                    onPointerDown={(e) => startResize('corner', e)}
                    title="Arrastra para ampliar"
                    style={{ position: 'absolute', right: 0, bottom: 0, width: 16, height: 16, cursor: 'nwse-resize', zIndex: 21 }}
                />
                <div
                    style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: '14px',
                        cursor: 'grab',
                        userSelect: 'none'
                    }}
                >
                    <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px', fontSize: '17px' }}>
                        <Calendar size={20} color="#4f46e5" />
                        Agendar en Lizto
                        {restoredDraft && (
                            <span style={{ fontSize: '11px', fontWeight: 600, background: '#eef2ff', color: '#4338ca', padding: '2px 7px', borderRadius: '999px' }}>
                                Borrador guardado
                            </span>
                        )}
                    </h3>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {restoredDraft && !bookingSuccess && (
                            <button
                                type="button"
                                title="Limpiar borrador y recargar datos del mensaje"
                                onClick={() => {
                                    if (activeDraftKeyRef.current) {
                                        delete draftsRef.current[activeDraftKeyRef.current];
                                    }
                                    const fresh = buildInitialForm(initialData);
                                    setFormData(fresh);
                                    setSelectedDatasheetId(findDefaultGarantiaDatasheetId(datasheetTemplates));
                                    setSelectedBankPayment(null);
                                    setRestoredDraft(false);
                                }}
                                style={{
                                    background: '#f8fafc',
                                    border: '1px solid #e2e8f0',
                                    borderRadius: '6px',
                                    padding: '4px 8px',
                                    fontSize: '11.5px',
                                    color: '#475569',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                }}
                            >
                                <RotateCcw size={12} /> Limpiar
                            </button>
                        )}
                        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}>
                            <X size={20} />
                        </button>
                    </div>
                </div>

                {errorMsg && (
                    <div style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', padding: '10px 12px', borderRadius: '8px', fontSize: '13px', marginBottom: '12px', display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                        <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>{errorMsg}</span>
                    </div>
                )}

                {infoMsg && (
                    <div style={{ background: '#eef2ff', color: '#4338ca', border: '1px solid #c7d2fe', padding: '9px 12px', borderRadius: '8px', fontSize: '12.5px', marginBottom: '12px' }}>
                        {infoMsg}
                    </div>
                )}

                {stepResults && !bookingSuccess && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '10px 12px', borderRadius: '8px', fontSize: '12.5px', marginBottom: '12px', color: '#166534' }}>
                        {stepResults.customer && <div>✅ {stepResults.customer}</div>}
                        {stepResults.reservation && <div>✅ {stepResults.reservation}</div>}
                        {stepResults.deposit && <div>✅ {stepResults.deposit}</div>}
                        {stepResults.depositError && (
                            <div style={{ color: '#b91c1c', marginTop: 4 }}>
                                ⚠️ Cita creada, pero el abono falló: {stepResults.depositError}
                            </div>
                        )}
                    </div>
                )}

                {bookingSuccess ? (
                    <div style={{ textAlign: 'center', padding: '18px 8px 8px' }}>
                        <div style={{
                            width: 60,
                            height: 60,
                            borderRadius: '50%',
                            background: '#dcfce7',
                            color: '#16a34a',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            margin: '0 auto 14px'
                        }}>
                            <CheckCircle2 size={32} />
                        </div>
                        <h4 style={{ margin: '0 0 8px', fontSize: 19, fontWeight: 700, color: '#14532d' }}>
                            ¡Agendado exitoso!
                        </h4>
                        <div style={{
                            background: '#f0fdf4',
                            border: '1px solid #bbf7d0',
                            borderRadius: 10,
                            padding: '12px 14px',
                            fontSize: 13.5,
                            color: '#166534',
                            textAlign: 'left',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            marginBottom: 14
                        }}>
                            {stepResults?.customer && <div>✅ {stepResults.customer}</div>}
                            {stepResults?.reservation && <div>✅ {stepResults.reservation}</div>}
                            {stepResults?.deposit && <div>✅ {stepResults.deposit}</div>}
                            {stepResults?.depositError && (
                                <div style={{
                                    marginTop: 6,
                                    padding: '8px 10px',
                                    borderRadius: 6,
                                    background: '#fffbeb',
                                    border: '1px solid #fde68a',
                                    color: '#92400e',
                                    fontSize: 12.5
                                }}>
                                    ⚠️ El abono no se pudo registrar automáticamente: {stepResults.depositError}
                                </div>
                            )}
                        </div>
                        <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 18px' }}>
                            El mensaje de confirmación ya quedó listo en el cuadro de texto del chat.
                        </p>
                        <button
                            type="button"
                            onClick={onClose}
                            style={{
                                width: '100%',
                                padding: '11px 18px',
                                borderRadius: 8,
                                border: 'none',
                                background: 'linear-gradient(135deg, #16a34a, #15803d)',
                                color: 'white',
                                cursor: 'pointer',
                                fontWeight: 700,
                                fontSize: 14.5
                            }}
                        >
                            Cerrar
                        </button>
                    </div>
                ) : (
                <div style={{
                    display: 'grid',
                    gridTemplateColumns: showCalendarPanel ? 'minmax(350px, 420px) minmax(0, 1fr)' : '1fr',
                    gap: '16px',
                    alignItems: 'start'
                }}>
                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {locations.length > 1 && (
                        <div>
                            <label style={labelStyle}>Sede Lizto</label>
                            <select
                                value={locationId}
                                onChange={(e) => {
                                    const next = e.target.value;
                                    setLocationId(next);
                                    setEspecialistas([]);
                                    setFormData((prev) => ({ ...prev, especialista_id: '', service_id: '' }));
                                    loadLocationData(next);
                                }}
                                style={inputStyle}
                            >
                                {locations.map((loc) => (
                                    <option key={loc.id} value={String(loc.id)}>
                                        {loc.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Customer status & lookup */}
                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: 8 }}>
                            <div style={{ fontSize: '12.5px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, color: matchedCustomer ? '#15803d' : '#475569' }}>
                                {customerSearching ? (
                                    <><Loader2 size={14} className="spin" /> Buscando cliente en Lizto...</>
                                ) : matchedCustomer ? (
                                    <><UserCheck size={14} /> Cliente en Lizto: {matchedCustomer.full_name}</>
                                ) : customerLookupDone ? (
                                    <><UserPlus size={14} /> Se creará cliente nuevo en Lizto</>
                                ) : (
                                    'Datos del cliente'
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={() => searchCustomerInLizto(formData.cedula || formData.telefono || formData.nombre, locationId)}
                                disabled={!liztoReady || customerSearching}
                                style={{ fontSize: '11.5px', padding: '3px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', background: 'white', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                                <Search size={12} /> Buscar
                            </button>
                        </div>

                        {customerCandidates.length > 0 && (
                            <div style={{ marginBottom: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                <div style={{ fontSize: '11px', color: '#64748b' }}>Posibles coincidencias (elige una):</div>
                                {customerCandidates.map((cand) => (
                                    <button
                                        key={cand.id}
                                        type="button"
                                        onClick={() => {
                                            setMatchedCustomer(cand);
                                            setCustomerCandidates([]);
                                            setFormData((prev) => ({
                                                ...prev,
                                                nombre: cand.full_name || prev.nombre,
                                                cedula: cand.identification || prev.cedula,
                                                telefono: cand.cellphone || prev.telefono,
                                                correo: cand.email || prev.correo
                                            }));
                                        }}
                                        style={{ textAlign: 'left', padding: '5px 8px', borderRadius: '6px', border: '1px solid #c7d2fe', background: '#eef2ff', fontSize: '12px', cursor: 'pointer' }}
                                    >
                                        <strong>{cand.full_name}</strong> · ID: {cand.identification || '—'} · Cel: {cand.cellphone || '—'}
                                    </button>
                                ))}
                            </div>
                        )}

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                            <div style={{ gridColumn: '1 / -1' }}>
                                <label style={labelStyle}>Nombre Completo *</label>
                                <input name="nombre" value={formData.nombre} onChange={handleChange} required style={inputStyle} />
                            </div>
                            <div>
                                <label style={labelStyle}>Cédula</label>
                                <input name="cedula" value={formData.cedula} onChange={handleChange} style={inputStyle} />
                            </div>
                            <div>
                                <label style={labelStyle}>Celular</label>
                                <input name="telefono" value={formData.telefono} onChange={handleChange} style={inputStyle} />
                            </div>
                            <div style={{ gridColumn: '1 / -1' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                    <label style={{ ...labelStyle, marginBottom: 0 }}>Correo</label>
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: '#475569', cursor: 'pointer', fontWeight: 600 }}>
                                        <input
                                            type="checkbox"
                                            checked={formData.correo.trim().toLowerCase() === 'sincorreo@gmail.com'}
                                            onChange={(e) => {
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    correo: e.target.checked
                                                        ? 'sincorreo@gmail.com'
                                                        : (prev.correo.trim().toLowerCase() === 'sincorreo@gmail.com' ? '' : prev.correo)
                                                }));
                                            }}
                                        />
                                        Sin correo
                                    </label>
                                </div>
                                <input type="email" name="correo" value={formData.correo} onChange={handleChange} style={inputStyle} />
                            </div>
                        </div>
                    </div>

                    {/* Service */}
                    <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label style={labelStyle}>
                                Servicio {loadingMeta ? '(cargando...)' : selectedService ? `· ${selectedService.duration_minutes} min` : ''}
                            </label>
                            {!loadingMeta && services.length === 0 && liztoReady && locationId && (
                                <button
                                    type="button"
                                    onClick={() => loadLocationData(locationId)}
                                    style={{ border: 'none', background: 'none', color: '#4f46e5', fontSize: '12px', fontWeight: 600, cursor: 'pointer', padding: 0, marginBottom: '4px' }}
                                >
                                    Reintentar cargar servicios
                                </button>
                            )}
                        </div>
                        <select name="service_id" value={formData.service_id} onChange={handleChange} required style={inputStyle}>
                            <option value="">Selecciona un servicio...</option>
                            {services.map((s) => (
                                <option key={s.id} value={String(s.id)}>
                                    {s.name} ({s.duration_minutes} min{s.price ? ` · $${s.price.toLocaleString('es-CO')}` : ''})
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Date, time & availability */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '8px', alignItems: 'end' }}>
                        <div>
                            <label style={labelStyle}>Fecha *</label>
                            <input type="date" name="fecha" value={formData.fecha} onChange={handleChange} required style={inputStyle} />
                        </div>
                        <div>
                            <label style={labelStyle}>Hora *</label>
                            <input type="time" name="hora" value={formData.hora} onChange={handleChange} required style={inputStyle} />
                        </div>
                        <button
                            type="button"
                            onClick={consultarDisponibilidad}
                            disabled={!liztoReady || isLoadingEspecialistas}
                            style={{ height: '36px', padding: '0 12px', borderRadius: '6px', border: 'none', background: '#4f46e5', color: 'white', fontWeight: 600, fontSize: '13px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                        >
                            {isLoadingEspecialistas ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
                            Ver libres
                        </button>
                    </div>

                    {/* Specialist */}
                    <div>
                        <label style={labelStyle}>Especialista *</label>
                        <select name="especialista_id" value={formData.especialista_id} onChange={handleChange} required style={inputStyle}>
                            <option value="">
                                {especialistas.length ? 'Selecciona especialista...' : 'Haz clic en "Ver libres" primero'}
                            </option>
                            {especialistas.map((esp) => (
                                <option key={esp.id} value={String(esp.id)}>
                                    {esp.available ? '✅ ' : '⛔ '}
                                    {esp.full_name}
                                    {!esp.available && esp.conflicts?.length ? ` (${esp.conflicts[0]})` : ''}
                                </option>
                            ))}
                        </select>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12px', color: '#64748b', marginTop: 4, cursor: 'pointer' }}>
                            <input type="checkbox" name="ignore_schedule" checked={formData.ignore_schedule} onChange={handleChange} />
                            Ignorar horario/disponibilidad (forzar cita)
                        </label>
                    </div>

                    {/* Deposit / Abono */}
                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: formData.abono === 'si' ? '8px' : 0 }}>
                            <label style={{ ...labelStyle, marginBottom: 0 }}>¿Registrar abono en Lizto?</label>
                            <select name="abono" value={formData.abono} onChange={handleChange} style={{ ...inputStyle, width: '100px', padding: '5px 8px' }}>
                                <option value="si">Sí</option>
                                <option value="no">No</option>
                            </select>
                        </div>

                        {formData.abono === 'si' && (
                            <>
                                {registerState && !registerState.is_open && (
                                    <div style={{ fontSize: '11.5px', color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', padding: '6px 8px', borderRadius: '6px', marginBottom: '8px' }}>
                                        ⚠️ La caja de esta sede figura como cerrada en Lizto. La cita se creará igual, pero el abono podría requerir abrir caja.
                                    </div>
                                )}
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                                    <div>
                                        <label style={labelStyle}>Valor (COP)</label>
                                        <input type="number" name="valor" value={formData.valor} onChange={handleChange} min="0" style={inputStyle} />
                                    </div>
                                    <div>
                                        <label style={labelStyle}>Método de pago</label>
                                        <select name="pay_method_id" value={formData.pay_method_id} onChange={handleChange} style={inputStyle}>
                                            <option value="">Selecciona...</option>
                                            {paymentMethods.map((pm) => (
                                                <option key={pm.id} value={String(pm.id)}>
                                                    {pm.name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    {voucherCategories.length > 0 && (
                                        <div style={{ gridColumn: '1 / -1' }}>
                                            <label style={labelStyle}>Categoría de abono / bono</label>
                                            <select name="voucher_category_id" value={formData.voucher_category_id} onChange={handleChange} style={inputStyle}>
                                                {voucherCategories.map((vc) => (
                                                    <option key={vc.id} value={String(vc.id)}>
                                                        {vc.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}
                    </div>

                    <div>
                        <label style={labelStyle}>
                            {requiresPaymentCode
                                ? `Código de aprobación / Referencia (${selectedPayMethod.name}) *`
                                : 'Nota / Referencia de pago'}
                        </label>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                            <input
                                name="referencia"
                                value={formData.referencia}
                                onChange={handleChange}
                                required={requiresPaymentCode}
                                placeholder={requiresPaymentCode ? 'Ingresa el código de aprobación del pago en Lizto' : 'Ej: Abono ref 1234'}
                                style={{
                                    ...inputStyle,
                                    flex: 1,
                                    ...(requiresPaymentCode && !formData.referencia.trim() ? { borderColor: '#f59e0b', backgroundColor: '#fffbeb' } : {})
                                }}
                            />
                            <button
                                type="button"
                                onClick={() => setFormData((prev) => ({
                                    ...prev,
                                    referencia: String(Math.floor(100000 + Math.random() * 900000))
                                }))}
                                title="Generar código de referencia aleatorio"
                                style={{
                                    height: '36px',
                                    padding: '0 10px',
                                    borderRadius: '6px',
                                    border: '1px solid #d1d5db',
                                    background: '#f8fafc',
                                    color: '#334155',
                                    fontWeight: 600,
                                    fontSize: '12.5px',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                <Shuffle size={14} />
                                Random
                            </button>
                            {formData.abono === 'si' && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        const next = !showBankPicker;
                                        setShowBankPicker(next);
                                        if (next) {
                                            setShowVerLibresGrid(false);
                                            searchBankPayments('');
                                        }
                                    }}
                                    title="Buscar ingreso en Bancolombia disponible para asociar"
                                    style={{
                                        height: '36px',
                                        padding: '0 10px',
                                        borderRadius: '6px',
                                        border: '1px solid #0f766e',
                                        background: showBankPicker ? '#0f766e' : '#f0fdfa',
                                        color: showBankPicker ? '#ffffff' : '#0f766e',
                                        fontWeight: 600,
                                        fontSize: '12.5px',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        whiteSpace: 'nowrap'
                                    }}
                                >
                                    <Search size={14} />
                                    Buscar abono
                                </button>
                            )}
                        </div>

                        {selectedBankPayment && (
                            <div style={{
                                marginTop: '6px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '8px',
                                padding: '6px 10px',
                                borderRadius: '6px',
                                backgroundColor: '#f0fdf4',
                                border: '1px solid #86efac',
                                fontSize: '12px',
                                color: '#166534'
                            }}>
                                <span>
                                    ✓ Asociado a <strong>{selectedBankPayment.payer_name}</strong> (${Number(selectedBankPayment.amount).toLocaleString('es-CO')}
                                    {selectedBankPayment.remaining_amount < selectedBankPayment.amount
                                        ? ` · quedan $${Number(selectedBankPayment.remaining_amount).toLocaleString('es-CO')}`
                                        : ''})
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setSelectedBankPayment(null)}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#166534', padding: 0 }}
                                    title="Quitar asociación"
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        )}

                        {showBankPicker && formData.abono === 'si' && (
                            <div style={{
                                marginTop: '8px',
                                border: '1px solid #cbd5e1',
                                borderRadius: '8px',
                                backgroundColor: '#ffffff',
                                padding: '8px',
                                maxHeight: '210px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px'
                            }}>
                                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                    <input
                                        type="text"
                                        value={bankSearch}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setBankSearch(val);
                                            searchBankPayments(val, includeYesterdayBank);
                                        }}
                                        placeholder="Filtrar por nombre o referencia..."
                                        style={{ ...inputStyle, padding: '5px 8px', fontSize: '12.5px', flex: 1 }}
                                    />
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11.5px', color: '#475569', whiteSpace: 'nowrap', cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={includeYesterdayBank}
                                            onChange={(e) => {
                                                const checked = e.target.checked;
                                                setIncludeYesterdayBank(checked);
                                                searchBankPayments(bankSearch, checked);
                                            }}
                                        />
                                        Incluir ayer
                                    </label>
                                </div>
                                <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                    {bankLoading ? (
                                        <div style={{ padding: '12px', textAlign: 'center', fontSize: '12px', color: '#64748b' }}>
                                            Buscando ingresos en el banco...
                                        </div>
                                    ) : bankPayments.length === 0 ? (
                                        <div style={{ padding: '12px', textAlign: 'center', fontSize: '12px', color: '#64748b' }}>
                                            No hay ingresos disponibles de ${Number(formData.valor || 20000).toLocaleString('es-CO')} o más.
                                        </div>
                                    ) : (
                                        bankPayments.map((bp) => {
                                            const isPicked = selectedBankPayment?.id === bp.id;
                                            const isShared = bp.amount > Number(formData.valor || 20000) || bp.allocated_total > 0;
                                            return (
                                                <button
                                                    key={bp.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedBankPayment(bp);
                                                        setShowBankPicker(false);
                                                        if (bp.reference && !formData.referencia.trim()) {
                                                            setFormData((prev) => ({ ...prev, referencia: bp.reference }));
                                                        }
                                                    }}
                                                    style={{
                                                        textAlign: 'left',
                                                        padding: '7px 9px',
                                                        borderRadius: '6px',
                                                        border: `1px solid ${isPicked ? '#0f766e' : '#e2e8f0'}`,
                                                        backgroundColor: isPicked ? '#f0fdfa' : '#f8fafc',
                                                        cursor: 'pointer',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: '8px'
                                                    }}
                                                >
                                                    <div style={{ minWidth: 0 }}>
                                                        <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                            {bp.payer_name}
                                                        </div>
                                                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                                                            {bp.payment_at ? new Date(bp.payment_at).toLocaleString('es-CO', { timeZone: 'America/Bogota', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}
                                                            {bp.reference ? ` · Ref: ${bp.reference}` : ''}
                                                            {bp.allocations?.length > 0 ? ` · Ya usado en: ${bp.allocations.map((a) => a.customer_name || 'Cliente').join(', ')}` : ''}
                                                        </div>
                                                    </div>
                                                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: isShared ? '#b45309' : '#15803d' }}>
                                                            ${Number(bp.remaining_amount).toLocaleString('es-CO')}
                                                        </div>
                                                        {isShared && (
                                                            <div style={{ fontSize: '10.5px', color: '#92400e' }}>
                                                                de ${Number(bp.amount).toLocaleString('es-CO')}
                                                            </div>
                                                        )}
                                                    </div>
                                                </button>
                                            );
                                        })
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    {datasheetTemplates.length > 0 && (
                        <div>
                            <label style={labelStyle}>Ficha Técnica a enviar en el mensaje (opcional)</label>
                            <select
                                value={selectedDatasheetId}
                                onChange={(e) => setSelectedDatasheetId(e.target.value)}
                                style={inputStyle}
                            >
                                <option value="">No enviar ficha técnica</option>
                                {datasheetTemplates.map((tpl) => {
                                    const hist = customerDatasheets.find(
                                        (h) => Number(h.template_id) === Number(tpl.id)
                                    );
                                    const statusTag = hist
                                        ? (hist.state === 'COMPLETE' ? ' — ✓ Ya diligenciada' : ' — En progreso')
                                        : '';
                                    return (
                                        <option key={tpl.id} value={String(tpl.id)}>
                                            {tpl.title}{statusTag}
                                        </option>
                                    );
                                })}
                            </select>
                            {selectedDatasheetId && (() => {
                                const picked = datasheetTemplates.find(
                                    (d) => String(d.id) === String(selectedDatasheetId)
                                );
                                return picked?.short_url ? (
                                    <div style={{ fontSize: '11.5px', color: '#0f766e', marginTop: '4px' }}>
                                        Se precargará en el mensaje: <strong>{picked.short_url}</strong>
                                    </div>
                                ) : null;
                            })()}
                        </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                        <button
                            type="button"
                            onClick={onClose}
                            style={{ padding: '9px 16px', borderRadius: '8px', border: '1px solid #d1d5db', background: 'white', cursor: 'pointer', fontWeight: 600, fontSize: '13.5px' }}
                        >
                            Cancelar
                        </button>
                        <button
                            type="submit"
                            disabled={!liztoReady || isSubmitting}
                            style={{
                                padding: '9px 18px',
                                borderRadius: '8px',
                                border: 'none',
                                background: (!liztoReady || isSubmitting) ? '#94a3b8' : 'linear-gradient(135deg, #4f46e5, #7c3aed)',
                                color: 'white',
                                cursor: (!liztoReady || isSubmitting) ? 'not-allowed' : 'pointer',
                                fontWeight: 700,
                                fontSize: '13.5px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px'
                            }}
                        >
                            {isSubmitting ? (
                                <><Loader2 size={15} className="spin" /> Agendando...</>
                            ) : (
                                <><CheckCircle2 size={15} /> Agendar en Lizto</>
                            )}
                        </button>
                    </div>
                </form>
                {showCalendarPanel && (
                    <DayScheduleGrid
                        date={formData.fecha}
                        specialists={especialistas}
                        selectedStaffId={formData.especialista_id}
                        selectedTime={formData.hora}
                        selectedDuration={selectedService?.duration_minutes || 60}
                        onPickSlot={(staffId, slotTime) => {
                            setFormData((prev) => ({
                                ...prev,
                                especialista_id: String(staffId),
                                hora: slotTime
                            }));
                            setShowVerLibresGrid(false);
                        }}
                    />
                )}
                </div>
                )}
            </motion.div>
        </div>
    );
};

export default ScheduleModal;
