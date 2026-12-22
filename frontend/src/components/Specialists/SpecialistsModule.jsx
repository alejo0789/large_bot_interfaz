import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    Users,
    RefreshCw,
    Plus,
    Search,
    Phone,
    Mail,
    Calendar,
    Clock,
    FileText,
    Award,
    CreditCard,
    Camera,
    Copy,
    Check,
    ExternalLink,
    Upload,
    Trash2,
    Edit3,
    Send,
    ArrowLeft,
    RotateCcw,
    X,
    CheckCircle2,
    AlertCircle,
    Eye
} from 'lucide-react';
import apiFetch from '../../utils/api';
import { useTenant } from '../../hooks/useTenant';
import './SpecialistsModule.css';

const REQUIRED_DOCS = [
    { key: 'photo', col: 'photo_url', label: 'Foto de la persona', desc: 'Foto tipo perfil o rostro visible', accept: 'image/*', icon: Camera },
    { key: 'id_card', col: 'id_card_url', label: 'Cédula', desc: 'Documento de identidad (PDF o foto)', accept: 'image/*,.pdf', icon: CreditCard },
    { key: 'cv', col: 'cv_url', label: 'Hoja de vida', desc: 'Currículum actualizado (PDF o Word)', accept: '.pdf,.doc,.docx,image/*', icon: FileText },
    { key: 'diploma', col: 'diploma_url', label: 'Diploma especialista', desc: 'Título o certificado de especialidad', accept: 'image/*,.pdf', icon: Award }
];

function computeTenure(hireDateStr) {
    if (!hireDateStr) return null;
    const raw = String(hireDateStr).slice(0, 10);
    const [y, m, d] = raw.split('-').map(Number);
    if (!y || !m || !d) return null;

    const start = new Date(y, m - 1, d);
    const now = new Date();
    if (start > now) return 'Próximo ingreso';

    let years = now.getFullYear() - start.getFullYear();
    let months = now.getMonth() - start.getMonth();
    let days = now.getDate() - start.getDate();

    if (days < 0) {
        months -= 1;
        const prevMonth = new Date(now.getFullYear(), now.getMonth(), 0);
        days += prevMonth.getDate();
    }
    if (months < 0) {
        years -= 1;
        months += 12;
    }

    const parts = [];
    if (years > 0) parts.push(`${years} ${years === 1 ? 'año' : 'años'}`);
    if (months > 0) parts.push(`${months} ${months === 1 ? 'mes' : 'meses'}`);
    if (years === 0 && months === 0) parts.push(`${days} ${days === 1 ? 'día' : 'días'}`);
    return parts.join(', ');
}

function formatDateEs(dateStr) {
    if (!dateStr) return 'No registrada';
    const raw = String(dateStr).slice(0, 10);
    const [y, m, d] = raw.split('-');
    if (!y || !m || !d) return raw;
    return `${d}/${m}/${y}`;
}

function countDocs(spec) {
    if (!spec) return 0;
    return REQUIRED_DOCS.reduce((acc, doc) => acc + (spec[doc.col] ? 1 : 0), 0);
}

function getInitials(name) {
    return String(name || 'E')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() || '')
        .join('');
}

function toWhatsAppDigits(phone) {
    const digits = String(phone || '').replace(/\D+/g, '');
    if (!digits) return '';
    if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`;
    return digits;
}

const SpecialistsModule = ({ isMobile, onNavigateTab }) => {
    const { currentTenant } = useTenant();
    const tenantName = currentTenant?.name || currentTenant?.slug || 'Sede';

    const [specialists, setSpecialists] = useState([]);
    const [loading, setLoading] = useState(true);
    const [syncing, setSyncing] = useState(false);
    const [selectedId, setSelectedId] = useState(null);
    const [search, setSearch] = useState('');
    const [filterMode, setFilterMode] = useState('all'); // all | complete | incomplete | active
    const [errorMsg, setErrorMsg] = useState('');
    const [infoMsg, setInfoMsg] = useState('');
    const [needsLiztoCreds, setNeedsLiztoCreds] = useState(false);

    // Modals & action state
    const [showFormModal, setShowFormModal] = useState(false);
    const [editingSpec, setEditingSpec] = useState(null);
    const [savingForm, setSavingForm] = useState(false);
    const [uploadingDocKey, setUploadingDocKey] = useState('');
    const [copiedLink, setCopiedLink] = useState(false);
    const [previewImage, setPreviewImage] = useState(null);

    const fileInputRefs = useRef({});

    const [formState, setFormState] = useState({
        name: '',
        phone: '',
        email: '',
        document_number: '',
        specialty: '',
        hire_date: '',
        notes: '',
        is_active: true
    });

    const loadSpecialists = useCallback(async () => {
        setLoading(true);
        setErrorMsg('');
        try {
            const res = await apiFetch('/api/specialists');
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Error cargando especialistas');
            const list = json.specialists || [];
            setSpecialists(list);
            setSelectedId((prev) => {
                if (prev && list.some((s) => s.id === prev)) return prev;
                return !isMobile && list[0] ? list[0].id : null;
            });
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setLoading(false);
        }
    }, [isMobile]);

    useEffect(() => {
        loadSpecialists();
    }, [loadSpecialists, currentTenant?.slug]);

    const handleSyncLizto = async () => {
        setSyncing(true);
        setErrorMsg('');
        setInfoMsg('');
        setNeedsLiztoCreds(false);
        try {
            const res = await apiFetch('/api/specialists/sync-lizto', {
                method: 'POST',
                body: JSON.stringify({})
            });
            const json = await res.json();
            if (!res.ok) {
                if (json.needs_credentials) setNeedsLiztoCreds(true);
                throw new Error(json.error || 'No se pudo sincronizar con Lizto');
            }
            setSpecialists(json.specialists || []);
            setInfoMsg(`Sincronización con Lizto completada: ${json.synced} especialistas actualizadas.`);
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setSyncing(false);
        }
    };

    const filteredSpecialists = useMemo(() => {
        const q = search.trim().toLowerCase();
        return specialists.filter((s) => {
            if (filterMode === 'complete' && countDocs(s) < REQUIRED_DOCS.length) return false;
            if (filterMode === 'incomplete' && countDocs(s) === REQUIRED_DOCS.length) return false;
            if (filterMode === 'active' && !s.is_active) return false;
            if (!q) return true;
            return (
                String(s.name || '').toLowerCase().includes(q) ||
                String(s.specialty || '').toLowerCase().includes(q) ||
                String(s.phone || '').toLowerCase().includes(q) ||
                String(s.document_number || '').toLowerCase().includes(q)
            );
        });
    }, [specialists, search, filterMode]);

    const selectedSpec = useMemo(
        () => specialists.find((s) => s.id === selectedId) || null,
        [specialists, selectedId]
    );

    const openCreateModal = () => {
        setEditingSpec(null);
        setFormState({
            name: '',
            phone: '',
            email: '',
            document_number: '',
            specialty: '',
            hire_date: '',
            notes: '',
            is_active: true
        });
        setShowFormModal(true);
    };

    const openEditModal = (spec) => {
        setEditingSpec(spec);
        setFormState({
            name: spec.name || '',
            phone: spec.phone || '',
            email: spec.email || '',
            document_number: spec.document_number || '',
            specialty: spec.specialty || '',
            hire_date: spec.hire_date ? String(spec.hire_date).slice(0, 10) : '',
            notes: spec.notes || '',
            is_active: spec.is_active !== false
        });
        setShowFormModal(true);
    };

    const handleSaveForm = async (e) => {
        e.preventDefault();
        if (!formState.name.trim()) return;
        setSavingForm(true);
        setErrorMsg('');
        try {
            const url = editingSpec ? `/api/specialists/${editingSpec.id}` : '/api/specialists';
            const method = editingSpec ? 'PUT' : 'POST';
            const res = await apiFetch(url, {
                method,
                body: JSON.stringify(formState)
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Error guardando especialista');
            const saved = json.specialist;
            setSpecialists((prev) => {
                const exists = prev.some((p) => p.id === saved.id);
                if (exists) return prev.map((p) => (p.id === saved.id ? saved : p));
                return [saved, ...prev];
            });
            setSelectedId(saved.id);
            setShowFormModal(false);
            setInfoMsg(editingSpec ? 'Especialista actualizada.' : 'Especialista agregada.');
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setSavingForm(false);
        }
    };

    const handleUploadDocument = async (specId, docKey, file) => {
        if (!file) return;
        setUploadingDocKey(docKey);
        setErrorMsg('');
        try {
            const fd = new FormData();
            fd.append(docKey, file);
            const res = await apiFetch(`/api/specialists/${specId}/documents`, {
                method: 'POST',
                body: fd
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Error subiendo documento');
            const updated = json.specialist;
            setSpecialists((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
            setInfoMsg('Documento guardado correctamente.');
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setUploadingDocKey('');
        }
    };

    const handleDeleteDocument = async (specId, docKey) => {
        if (!window.confirm('¿Seguro que deseas quitar este documento?')) return;
        setErrorMsg('');
        try {
            const res = await apiFetch(`/api/specialists/${specId}/documents/${docKey}`, {
                method: 'DELETE'
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Error eliminando documento');
            const updated = json.specialist;
            setSpecialists((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        } catch (err) {
            setErrorMsg(err.message);
        }
    };

    const handleRegenerateToken = async (specId) => {
        if (!window.confirm('Al regenerar el enlace, el anterior dejará de funcionar. ¿Continuar?')) return;
        try {
            const res = await apiFetch(`/api/specialists/${specId}/regenerate-token`, {
                method: 'POST'
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Error regenerando enlace');
            const updated = json.specialist;
            setSpecialists((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
            setInfoMsg('Nuevo enlace generado.');
        } catch (err) {
            setErrorMsg(err.message);
        }
    };

    const handleDeleteSpecialist = async (spec) => {
        if (!window.confirm(`¿Eliminar a ${spec.name} del directorio de especialistas?`)) return;
        try {
            const res = await apiFetch(`/api/specialists/${spec.id}`, { method: 'DELETE' });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Error eliminando especialista');
            setSpecialists((prev) => prev.filter((s) => s.id !== spec.id));
            setSelectedId(null);
            setInfoMsg('Especialista eliminada.');
        } catch (err) {
            setErrorMsg(err.message);
        }
    };

    const getFormUrl = (spec) => {
        if (!spec?.upload_token) return '';
        return `${window.location.origin}/especialista-registro/${spec.upload_token}`;
    };

    const handleCopyLink = async (spec) => {
        const url = getFormUrl(spec);
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            setCopiedLink(true);
            setTimeout(() => setCopiedLink(false), 2000);
        } catch {
            setInfoMsg(`Enlace: ${url}`);
        }
    };

    const handleSendWhatsAppLink = (spec) => {
        const url = getFormUrl(spec);
        const digits = toWhatsAppDigits(spec.phone);
        const text = `Hola ${spec.name}, por favor ingresa a este enlace desde tu celular para completar tus datos y subir tus documentos (foto, cédula, hoja de vida y diploma de especialista) en ${tenantName}: ${url}`;
        const waUrl = digits
            ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
            : `https://wa.me/?text=${encodeURIComponent(text)}`;
        window.open(waUrl, '_blank', 'noopener,noreferrer');
    };

    const showListMobile = !isMobile || !selectedSpec;
    const showDetailMobile = !isMobile || Boolean(selectedSpec);

    return (
        <div className="specialists-page">
            <header className="specialists-header">
                <div className="specialists-title-group">
                    <div className="specialists-icon-badge">
                        <Users size={22} />
                    </div>
                    <div>
                        <h1>Especialistas — {tenantName}</h1>
                        <p className="specialists-subtitle">
                            Directorio, antigüedad, documentos requeridos y enlace móvil de autogestión
                        </p>
                    </div>
                </div>

                <div className="specialists-actions">
                    <button
                        type="button"
                        className="spec-btn spec-btn-secondary"
                        onClick={handleSyncLizto}
                        disabled={syncing}
                    >
                        <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} />
                        {syncing ? 'Sincronizando...' : 'Sincronizar con Lizto'}
                    </button>
                    <button
                        type="button"
                        className="spec-btn spec-btn-primary"
                        onClick={openCreateModal}
                    >
                        <Plus size={16} />
                        Agregar especialista
                    </button>
                </div>
            </header>

            {errorMsg && (
                <div className="spec-banner spec-banner-error">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <AlertCircle size={16} />
                        <span>{errorMsg}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {needsLiztoCreds && onNavigateTab && (
                            <button
                                type="button"
                                className="spec-doc-btn"
                                onClick={() => onNavigateTab('lizto_reports')}
                            >
                                Ir a conectar Lizto
                            </button>
                        )}
                        <button type="button" onClick={() => setErrorMsg('')} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                            <X size={16} />
                        </button>
                    </div>
                </div>
            )}

            {infoMsg && (
                <div className="spec-banner spec-banner-info">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <CheckCircle2 size={16} />
                        <span>{infoMsg}</span>
                    </div>
                    <button type="button" onClick={() => setInfoMsg('')} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                        <X size={16} />
                    </button>
                </div>
            )}

            <div className="specialists-body">
                {/* Left List */}
                <aside className={`specialists-list-panel ${!showListMobile ? 'hidden-mobile' : ''}`}>
                    <div className="specialists-filters">
                        <div className="spec-search-box">
                            <Search size={16} />
                            <input
                                type="text"
                                placeholder="Buscar por nombre, teléfono o cédula..."
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                            />
                        </div>

                        <div className="spec-filter-pills">
                            {[
                                { id: 'all', label: `Todas (${specialists.length})` },
                                { id: 'complete', label: 'Docs completos' },
                                { id: 'incomplete', label: 'Docs pendientes' },
                                { id: 'active', label: 'Activas' }
                            ].map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    className={`spec-pill ${filterMode === p.id ? 'active' : ''}`}
                                    onClick={() => setFilterMode(p.id)}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="specialists-list-scroll">
                        {loading ? (
                            <div style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                                Cargando especialistas...
                            </div>
                        ) : filteredSpecialists.length === 0 ? (
                            <div style={{ padding: '28px 16px', textAlign: 'center', color: '#64748b', fontSize: '0.9rem' }}>
                                No hay especialistas registradas en esta vista. Usa <strong>Sincronizar con Lizto</strong> o <strong>Agregar especialista</strong>.
                            </div>
                        ) : (
                            filteredSpecialists.map((spec) => {
                                const docsCount = countDocs(spec);
                                const tenure = computeTenure(spec.hire_date);
                                const isSelected = selectedSpec?.id === spec.id;
                                return (
                                    <button
                                        key={spec.id}
                                        type="button"
                                        className={`specialist-card ${isSelected ? 'selected' : ''}`}
                                        onClick={() => setSelectedId(spec.id)}
                                    >
                                        <div className="spec-avatar">
                                            {spec.photo_url ? (
                                                <img src={spec.photo_url} alt={spec.name} />
                                            ) : (
                                                getInitials(spec.name)
                                            )}
                                        </div>
                                        <div className="spec-card-info">
                                            <div className="spec-card-name">{spec.name}</div>
                                            <div className="spec-card-meta">
                                                {spec.specialty || 'Especialista'} {spec.phone ? `• ${spec.phone}` : ''}
                                            </div>
                                            <div className="spec-card-badges">
                                                <span
                                                    className={`spec-badge ${
                                                        docsCount === 4
                                                            ? 'spec-badge-green'
                                                            : docsCount > 0
                                                                ? 'spec-badge-amber'
                                                                : 'spec-badge-red'
                                                    }`}
                                                >
                                                    {docsCount}/4 docs
                                                </span>
                                                {tenure && (
                                                    <span className="spec-badge spec-badge-teal">
                                                        {tenure}
                                                    </span>
                                                )}
                                                {!spec.is_active && (
                                                    <span className="spec-badge spec-badge-gray">Inactiva</span>
                                                )}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </aside>

                {/* Right Detail */}
                <main className={`specialists-detail-panel ${!showDetailMobile ? 'hidden-mobile' : ''}`}>
                    {!selectedSpec ? (
                        <div className="spec-empty-detail">
                            <Users size={48} strokeWidth={1.4} style={{ color: '#94a3b8', marginBottom: '12px' }} />
                            <h3 style={{ margin: '0 0 6px', color: '#0f172a' }}>Selecciona una especialista</h3>
                            <p style={{ margin: 0, maxWidth: '360px', fontSize: '0.9rem' }}>
                                Haz clic en cualquier especialista de la izquierda para ver su foto, antigüedad, documentos y su enlace de carga móvil.
                            </p>
                        </div>
                    ) : (
                        <>
                            {isMobile && (
                                <button
                                    type="button"
                                    className="spec-btn spec-btn-secondary"
                                    style={{ alignSelf: 'flex-start' }}
                                    onClick={() => setSelectedId(null)}
                                >
                                    <ArrowLeft size={16} />
                                    Volver al listado
                                </button>
                            )}

                            {/* Hero Card */}
                            <section className="spec-detail-hero">
                                <div className="spec-hero-left">
                                    <div
                                        className="spec-hero-photo"
                                        title={selectedSpec.photo_url ? 'Ver foto completa' : 'Sin foto'}
                                        onClick={() => {
                                            if (selectedSpec.photo_url) setPreviewImage(selectedSpec.photo_url);
                                        }}
                                    >
                                        {selectedSpec.photo_url ? (
                                            <img src={selectedSpec.photo_url} alt={selectedSpec.name} />
                                        ) : (
                                            getInitials(selectedSpec.name)
                                        )}
                                    </div>
                                    <div>
                                        <h2 className="spec-hero-title">{selectedSpec.name}</h2>
                                        <div className="spec-hero-sub">
                                            <span>{selectedSpec.specialty || 'Especialista'}</span>
                                            {selectedSpec.lizto_staff_id && (
                                                <span className="spec-badge spec-badge-teal">Lizto #{selectedSpec.lizto_staff_id}</span>
                                            )}
                                            <span className={`spec-badge ${selectedSpec.is_active ? 'spec-badge-green' : 'spec-badge-gray'}`}>
                                                {selectedSpec.is_active ? 'Activa' : 'Inactiva'}
                                            </span>
                                        </div>
                                        <div className="spec-tenure-pill">
                                            <Clock size={14} />
                                            <span>
                                                Tiempo con nosotros:{' '}
                                                {computeTenure(selectedSpec.hire_date) || 'Sin fecha de ingreso'}
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                    <button
                                        type="button"
                                        className="spec-btn spec-btn-secondary"
                                        onClick={() => openEditModal(selectedSpec)}
                                    >
                                        <Edit3 size={15} />
                                        Editar datos
                                    </button>
                                    {selectedSpec.phone && (
                                        <a
                                            className="spec-btn spec-btn-whatsapp"
                                            href={`https://wa.me/${toWhatsAppDigits(selectedSpec.phone)}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            style={{ textDecoration: 'none' }}
                                        >
                                            <Phone size={15} />
                                            WhatsApp
                                        </a>
                                    )}
                                    <button
                                        type="button"
                                        className="spec-btn spec-btn-danger"
                                        onClick={() => handleDeleteSpecialist(selectedSpec)}
                                    >
                                        <Trash2 size={15} />
                                    </button>
                                </div>
                            </section>

                            {/* Mobile Upload Link Card */}
                            <section className="spec-section-card">
                                <h3 className="spec-section-title">
                                    <span>Enlace web para que suba su información desde el celular</span>
                                    {selectedSpec.last_self_update_at && (
                                        <span className="spec-badge spec-badge-green">
                                            Actualizado por ella: {new Date(selectedSpec.last_self_update_at).toLocaleDateString('es-CO')}
                                        </span>
                                    )}
                                </h3>
                                <div className="spec-link-box">
                                    <span className="spec-link-url">{getFormUrl(selectedSpec)}</span>
                                    <button
                                        type="button"
                                        className="spec-btn spec-btn-secondary"
                                        onClick={() => handleCopyLink(selectedSpec)}
                                    >
                                        {copiedLink ? <Check size={15} /> : <Copy size={15} />}
                                        {copiedLink ? 'Copiado' : 'Copiar enlace'}
                                    </button>
                                    <button
                                        type="button"
                                        className="spec-btn spec-btn-whatsapp"
                                        onClick={() => handleSendWhatsAppLink(selectedSpec)}
                                    >
                                        <Send size={15} />
                                        Enviar por WhatsApp
                                    </button>
                                    <a
                                        href={getFormUrl(selectedSpec)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="spec-btn spec-btn-secondary"
                                        style={{ textDecoration: 'none' }}
                                    >
                                        <ExternalLink size={15} />
                                        Abrir
                                    </a>
                                    <button
                                        type="button"
                                        className="spec-btn spec-btn-secondary"
                                        onClick={() => handleRegenerateToken(selectedSpec.id)}
                                        title="Generar un nuevo enlace e invalidar el anterior"
                                    >
                                        <RotateCcw size={15} />
                                    </button>
                                </div>
                            </section>

                            {/* Personal Info Card */}
                            <section className="spec-section-card">
                                <h3 className="spec-section-title">
                                    <span>Información de la especialista</span>
                                </h3>
                                <div className="spec-info-grid">
                                    <div className="spec-info-item">
                                        <div className="spec-info-label">Teléfono / Celular</div>
                                        <div className="spec-info-value">{selectedSpec.phone || 'No registrado'}</div>
                                    </div>
                                    <div className="spec-info-item">
                                        <div className="spec-info-label">Cédula / Documento</div>
                                        <div className="spec-info-value">{selectedSpec.document_number || 'No registrado'}</div>
                                    </div>
                                    <div className="spec-info-item">
                                        <div className="spec-info-label">Correo electrónico</div>
                                        <div className="spec-info-value">{selectedSpec.email || 'No registrado'}</div>
                                    </div>
                                    <div className="spec-info-item">
                                        <div className="spec-info-label">Fecha de ingreso</div>
                                        <div className="spec-info-value">{formatDateEs(selectedSpec.hire_date)}</div>
                                    </div>
                                    <div className="spec-info-item">
                                        <div className="spec-info-label">Especialidad / Cargo</div>
                                        <div className="spec-info-value">{selectedSpec.specialty || 'No registrada'}</div>
                                    </div>
                                    <div className="spec-info-item">
                                        <div className="spec-info-label">Observaciones</div>
                                        <div className="spec-info-value">{selectedSpec.notes || '—'}</div>
                                    </div>
                                </div>
                            </section>

                            {/* Required Documents */}
                            <section className="spec-section-card">
                                <h3 className="spec-section-title">
                                    <span>Documentos requeridos ({countDocs(selectedSpec)}/4)</span>
                                </h3>
                                <div className="spec-docs-grid">
                                    {REQUIRED_DOCS.map((doc) => {
                                        const Icon = doc.icon;
                                        const url = selectedSpec[doc.col];
                                        const isImage = url && /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(url);
                                        const isUploading = uploadingDocKey === doc.key;

                                        return (
                                            <div key={doc.key} className={`spec-doc-card ${url ? 'uploaded' : ''}`}>
                                                <div>
                                                    <div className="spec-doc-top">
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                            <Icon size={18} style={{ color: url ? '#15803d' : '#64748b' }} />
                                                            <div>
                                                                <div className="spec-doc-name">{doc.label}</div>
                                                                <div className="spec-doc-desc">{doc.desc}</div>
                                                            </div>
                                                        </div>
                                                        <span className={`spec-badge ${url ? 'spec-badge-green' : 'spec-badge-amber'}`}>
                                                            {url ? 'Cargado' : 'Pendiente'}
                                                        </span>
                                                    </div>
                                                </div>

                                                <div className="spec-doc-actions">
                                                    {url && (
                                                        isImage ? (
                                                            <button
                                                                type="button"
                                                                className="spec-doc-btn"
                                                                onClick={() => setPreviewImage(url)}
                                                            >
                                                                <Eye size={14} />
                                                                Ver
                                                            </button>
                                                        ) : (
                                                            <a
                                                                href={url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                className="spec-doc-btn"
                                                            >
                                                                <ExternalLink size={14} />
                                                                Abrir
                                                            </a>
                                                        )
                                                    )}

                                                    <input
                                                        type="file"
                                                        accept={doc.accept}
                                                        style={{ display: 'none' }}
                                                        ref={(el) => {
                                                            fileInputRefs.current[doc.key] = el;
                                                        }}
                                                        onChange={(e) => {
                                                            const file = e.target.files?.[0];
                                                            if (file) handleUploadDocument(selectedSpec.id, doc.key, file);
                                                            e.target.value = '';
                                                        }}
                                                    />
                                                    <button
                                                        type="button"
                                                        className="spec-doc-btn"
                                                        disabled={isUploading}
                                                        onClick={() => fileInputRefs.current[doc.key]?.click()}
                                                    >
                                                        <Upload size={14} />
                                                        {isUploading ? 'Subiendo...' : (url ? 'Reemplazar' : 'Subir')}
                                                    </button>

                                                    {url && (
                                                        <button
                                                            type="button"
                                                            className="spec-doc-btn"
                                                            style={{ color: '#dc2626' }}
                                                            onClick={() => handleDeleteDocument(selectedSpec.id, doc.key)}
                                                        >
                                                            <Trash2 size={14} />
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </section>
                        </>
                    )}
                </main>
            </div>

            {/* Create/Edit Modal */}
            {showFormModal && (
                <div className="spec-modal-backdrop" onClick={() => setShowFormModal(false)}>
                    <div className="spec-modal" onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                            <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>
                                {editingSpec ? 'Editar especialista' : 'Agregar especialista'}
                            </h2>
                            <button type="button" onClick={() => setShowFormModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                                <X size={20} />
                            </button>
                        </div>

                        <form onSubmit={handleSaveForm}>
                            <div className="spec-form-grid">
                                <div className="spec-form-field full">
                                    <label>Nombre completo *</label>
                                    <input
                                        type="text"
                                        required
                                        value={formState.name}
                                        onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                                        placeholder="Ej. Laura Gómez"
                                    />
                                </div>
                                <div className="spec-form-field">
                                    <label>Teléfono / WhatsApp</label>
                                    <input
                                        type="text"
                                        value={formState.phone}
                                        onChange={(e) => setFormState({ ...formState, phone: e.target.value })}
                                        placeholder="300 123 4567"
                                    />
                                </div>
                                <div className="spec-form-field">
                                    <label>Cédula / Documento</label>
                                    <input
                                        type="text"
                                        value={formState.document_number}
                                        onChange={(e) => setFormState({ ...formState, document_number: e.target.value })}
                                        placeholder="1010123456"
                                    />
                                </div>
                                <div className="spec-form-field">
                                    <label>Especialidad / Cargo</label>
                                    <input
                                        type="text"
                                        value={formState.specialty}
                                        onChange={(e) => setFormState({ ...formState, specialty: e.target.value })}
                                        placeholder="Ej. Cosmetóloga"
                                    />
                                </div>
                                <div className="spec-form-field">
                                    <label>Fecha de ingreso</label>
                                    <input
                                        type="date"
                                        value={formState.hire_date}
                                        onChange={(e) => setFormState({ ...formState, hire_date: e.target.value })}
                                    />
                                </div>
                                <div className="spec-form-field full">
                                    <label>Correo electrónico</label>
                                    <input
                                        type="email"
                                        value={formState.email}
                                        onChange={(e) => setFormState({ ...formState, email: e.target.value })}
                                        placeholder="correo@ejemplo.com"
                                    />
                                </div>
                                <div className="spec-form-field full">
                                    <label>Observaciones</label>
                                    <textarea
                                        rows={3}
                                        value={formState.notes}
                                        onChange={(e) => setFormState({ ...formState, notes: e.target.value })}
                                        placeholder="Notas internas..."
                                    />
                                </div>
                                <div className="spec-form-field full">
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={formState.is_active}
                                            onChange={(e) => setFormState({ ...formState, is_active: e.target.checked })}
                                        />
                                        Especialista activa en la sede
                                    </label>
                                </div>
                            </div>

                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '18px' }}>
                                <button type="button" className="spec-btn spec-btn-secondary" onClick={() => setShowFormModal(false)}>
                                    Cancelar
                                </button>
                                <button type="submit" className="spec-btn spec-btn-primary" disabled={savingForm}>
                                    {savingForm ? 'Guardando...' : 'Guardar'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Image Preview Lightbox */}
            {previewImage && (
                <div className="spec-modal-backdrop" onClick={() => setPreviewImage(null)}>
                    <div
                        style={{ position: 'relative', maxWidth: '90vw', maxHeight: '90vh' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            onClick={() => setPreviewImage(null)}
                            style={{
                                position: 'absolute',
                                top: '-14px',
                                right: '-14px',
                                width: '34px',
                                height: '34px',
                                borderRadius: '50%',
                                border: 'none',
                                background: '#ffffff',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                boxShadow: '0 4px 12px rgba(0,0,0,0.25)'
                            }}
                        >
                            <X size={18} />
                        </button>
                        <img
                            src={previewImage}
                            alt="Vista previa"
                            style={{ maxWidth: '90vw', maxHeight: '85vh', borderRadius: '12px', display: 'block' }}
                        />
                    </div>
                </div>
            )}
        </div>
    );
};

export default SpecialistsModule;
