import React, { useState, useEffect } from 'react';
import {
    Camera,
    CreditCard,
    FileText,
    Award,
    CheckCircle2,
    Upload,
    AlertCircle,
    Sparkles,
    ExternalLink
} from 'lucide-react';
import { API_URL } from '../../utils/api';

const DOC_INPUTS = [
    {
        key: 'photo',
        col: 'photo_url',
        label: 'Foto de perfil',
        hint: 'Tómate una foto o elige una de tu galería',
        accept: 'image/*',
        icon: Camera
    },
    {
        key: 'id_card',
        col: 'id_card_url',
        label: 'Cédula',
        hint: 'Foto legible o PDF de tu documento',
        accept: 'image/*,.pdf',
        icon: CreditCard
    },
    {
        key: 'cv',
        col: 'cv_url',
        label: 'Hoja de vida',
        hint: 'Archivo PDF, Word o foto',
        accept: '.pdf,.doc,.docx,image/*',
        icon: FileText
    },
    {
        key: 'diploma',
        col: 'diploma_url',
        label: 'Diploma de especialista',
        hint: 'Certificado o título (PDF o foto)',
        accept: 'image/*,.pdf',
        icon: Award
    }
];

const SpecialistPublicForm = ({ token }) => {
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [successMsg, setSuccessMsg] = useState('');
    const [sedeName, setSedeName] = useState('');

    const [profile, setProfile] = useState({
        name: '',
        phone: '',
        email: '',
        document_number: '',
        specialty: '',
        hire_date: '',
        photo_url: null,
        id_card_url: null,
        cv_url: null,
        diploma_url: null
    });

    const [files, setFiles] = useState({});
    const [photoPreview, setPhotoPreview] = useState(null);

    useEffect(() => {
        let active = true;
        async function fetchForm() {
            setLoading(true);
            setErrorMsg('');
            try {
                const res = await fetch(`${API_URL}/api/public/specialists/form/${encodeURIComponent(token)}`);
                const json = await res.json();
                if (!res.ok) {
                    throw new Error(json.error || 'Enlace inválido o expirado.');
                }
                if (!active) return;
                const s = json.specialist || {};
                setSedeName(s.sede_name || '');
                setProfile({
                    name: s.name || '',
                    phone: s.phone || '',
                    email: s.email || '',
                    document_number: s.document_number || '',
                    specialty: s.specialty || '',
                    hire_date: s.hire_date || '',
                    photo_url: s.photo_url || null,
                    id_card_url: s.id_card_url || null,
                    cv_url: s.cv_url || null,
                    diploma_url: s.diploma_url || null
                });
            } catch (err) {
                if (active) setErrorMsg(err.message);
            } finally {
                if (active) setLoading(false);
            }
        }
        fetchForm();
        return () => {
            active = false;
        };
    }, [token]);

    const handleFileChange = (key, file) => {
        if (!file) return;
        setFiles((prev) => ({ ...prev, [key]: file }));
        if (key === 'photo') {
            const reader = new FileReader();
            reader.onload = () => setPhotoPreview(reader.result);
            reader.readAsDataURL(file);
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!profile.name.trim()) {
            setErrorMsg('Por favor ingresa tu nombre completo.');
            return;
        }
        setSaving(true);
        setErrorMsg('');
        setSuccessMsg('');
        try {
            const fd = new FormData();
            fd.append('name', profile.name.trim());
            fd.append('phone', profile.phone.trim());
            fd.append('email', profile.email.trim());
            fd.append('document_number', profile.document_number.trim());
            fd.append('specialty', profile.specialty.trim());
            if (profile.hire_date) {
                fd.append('hire_date', profile.hire_date);
            }
            for (const [key, file] of Object.entries(files)) {
                if (file) fd.append(key, file);
            }

            const res = await fetch(`${API_URL}/api/public/specialists/form/${encodeURIComponent(token)}`, {
                method: 'POST',
                body: fd
            });
            const json = await res.json();
            if (!res.ok) {
                throw new Error(json.error || 'No se pudo guardar la información.');
            }
            const s = json.specialist || {};
            setProfile((prev) => ({
                ...prev,
                ...s
            }));
            setFiles({});
            setPhotoPreview(null);
            setSuccessMsg('¡Gracias! Tu información y documentos se guardaron correctamente.');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setSaving(false);
        }
    };

    if (loading) {
        return (
            <div style={styles.page}>
                <div style={styles.card}>
                    <p style={{ textAlign: 'center', color: '#475569', margin: '32px 0' }}>
                        Cargando tu formulario...
                    </p>
                </div>
            </div>
        );
    }

    if (errorMsg && !profile.name) {
        return (
            <div style={styles.page}>
                <div style={styles.card}>
                    <div style={{ textAlign: 'center', padding: '24px 8px' }}>
                        <AlertCircle size={42} color="#dc2626" style={{ margin: '0 auto 12px' }} />
                        <h2 style={{ margin: '0 0 8px', color: '#0f172a', fontSize: '1.2rem' }}>
                            Enlace no disponible
                        </h2>
                        <p style={{ margin: 0, color: '#64748b', fontSize: '0.95rem' }}>{errorMsg}</p>
                    </div>
                </div>
            </div>
        );
    }

    const avatarSrc = photoPreview || profile.photo_url;

    return (
        <div style={styles.page}>
            <div style={styles.card}>
                {/* Header */}
                <div style={styles.header}>
                    <div style={styles.sedePill}>
                        <Sparkles size={14} />
                        <span>{sedeName || 'Sede'}</span>
                    </div>
                    <h1 style={styles.title}>Registro de Especialista</h1>
                    <p style={styles.subtitle}>
                        Completa tus datos y sube tus documentos directamente desde tu celular.
                    </p>
                </div>

                {successMsg && (
                    <div style={styles.successBox}>
                        <CheckCircle2 size={20} style={{ flexShrink: 0 }} />
                        <span>{successMsg}</span>
                    </div>
                )}

                {errorMsg && (
                    <div style={styles.errorBox}>
                        <AlertCircle size={20} style={{ flexShrink: 0 }} />
                        <span>{errorMsg}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} style={styles.form}>
                    {/* Avatar preview */}
                    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '6px' }}>
                        <div style={styles.avatarCircle}>
                            {avatarSrc ? (
                                <img src={avatarSrc} alt="Foto de perfil" style={styles.avatarImg} />
                            ) : (
                                <Camera size={32} color="#0d9488" />
                            )}
                        </div>
                    </div>

                    <div style={styles.field}>
                        <label style={styles.label}>Nombre completo *</label>
                        <input
                            type="text"
                            required
                            value={profile.name}
                            onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                            style={styles.input}
                            placeholder="Tu nombre y apellidos"
                        />
                    </div>

                    <div style={styles.field}>
                        <label style={styles.label}>Teléfono / WhatsApp *</label>
                        <input
                            type="tel"
                            value={profile.phone}
                            onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                            style={styles.input}
                            placeholder="Ej. 300 123 4567"
                        />
                    </div>

                    <div style={styles.field}>
                        <label style={styles.label}>Número de cédula</label>
                        <input
                            type="text"
                            value={profile.document_number}
                            onChange={(e) => setProfile({ ...profile, document_number: e.target.value })}
                            style={styles.input}
                            placeholder="Tu número de documento"
                        />
                    </div>

                    <div style={styles.field}>
                        <label style={styles.label}>Especialidad / Cargo</label>
                        <input
                            type="text"
                            value={profile.specialty}
                            onChange={(e) => setProfile({ ...profile, specialty: e.target.value })}
                            style={styles.input}
                            placeholder="Ej. Cosmetóloga, Esteticista..."
                        />
                    </div>

                    <div style={styles.field}>
                        <label style={styles.label}>Fecha de ingreso</label>
                        <input
                            type="date"
                            value={profile.hire_date}
                            onChange={(e) => setProfile({ ...profile, hire_date: e.target.value })}
                            style={styles.input}
                        />
                    </div>

                    <div style={styles.field}>
                        <label style={styles.label}>Correo electrónico</label>
                        <input
                            type="email"
                            value={profile.email}
                            onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                            style={styles.input}
                            placeholder="tucorreo@ejemplo.com"
                        />
                    </div>

                    <div style={{ marginTop: '6px' }}>
                        <h2 style={{ margin: '0 0 10px', fontSize: '1rem', fontWeight: 700, color: '#0f172a' }}>
                            Documentos requeridos
                        </h2>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                            {DOC_INPUTS.map((doc) => {
                                const Icon = doc.icon;
                                const selectedFile = files[doc.key];
                                const existingUrl = profile[doc.col];
                                const isDone = Boolean(selectedFile || existingUrl);

                                return (
                                    <label
                                        key={doc.key}
                                        style={{
                                            ...styles.docCard,
                                            borderColor: isDone ? '#86efac' : '#cbd5e1',
                                            background: isDone ? '#f0fdf4' : '#f8fafc'
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                            <div style={styles.docIcon}>
                                                <Icon size={20} color={isDone ? '#15803d' : '#0d9488'} />
                                            </div>
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                <div style={{ fontWeight: 700, fontSize: '0.93rem', color: '#0f172a' }}>
                                                    {doc.label}
                                                </div>
                                                <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                                                    {selectedFile
                                                        ? `Listo para subir: ${selectedFile.name}`
                                                        : existingUrl
                                                            ? 'Ya cargado (toca para reemplazar)'
                                                            : doc.hint}
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                {existingUrl && !selectedFile && (
                                                    <a
                                                        href={existingUrl}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        onClick={(e) => e.stopPropagation()}
                                                        style={styles.viewBtn}
                                                        title="Ver documento actual"
                                                    >
                                                        <ExternalLink size={15} />
                                                    </a>
                                                )}
                                                <span style={styles.uploadBadge}>
                                                    <Upload size={14} />
                                                    {isDone ? 'Cambiar' : 'Subir'}
                                                </span>
                                            </div>
                                        </div>
                                        <input
                                            type="file"
                                            accept={doc.accept}
                                            style={{ display: 'none' }}
                                            onChange={(e) => handleFileChange(doc.key, e.target.files?.[0])}
                                        />
                                    </label>
                                );
                            })}
                        </div>
                    </div>

                    <button type="submit" disabled={saving} style={styles.submitBtn}>
                        {saving ? 'Guardando información...' : 'Guardar y enviar información'}
                    </button>
                </form>
            </div>
        </div>
    );
};

const styles = {
    page: {
        minHeight: '100vh',
        background: 'linear-gradient(160deg, #f0fdfa 0%, #f8fafc 50%, #e2e8f0 100%)',
        padding: '20px 14px 40px',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-start',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    },
    card: {
        width: '100%',
        maxWidth: '520px',
        background: '#ffffff',
        borderRadius: '20px',
        padding: '24px 20px',
        boxShadow: '0 14px 40px rgba(15, 23, 42, 0.09)',
        border: '1px solid #e2e8f0'
    },
    header: {
        textAlign: 'center',
        marginBottom: '18px'
    },
    sedePill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '5px 12px',
        borderRadius: '999px',
        background: '#ccfbf1',
        color: '#0f766e',
        fontSize: '0.78rem',
        fontWeight: 700,
        marginBottom: '10px'
    },
    title: {
        margin: 0,
        fontSize: '1.35rem',
        fontWeight: 800,
        color: '#0f172a'
    },
    subtitle: {
        margin: '6px 0 0',
        fontSize: '0.88rem',
        color: '#64748b',
        lineHeight: 1.4
    },
    successBox: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        background: '#dcfce7',
        color: '#166534',
        border: '1px solid #86efac',
        borderRadius: '12px',
        padding: '12px 14px',
        fontSize: '0.88rem',
        fontWeight: 600,
        marginBottom: '16px'
    },
    errorBox: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        background: '#fee2e2',
        color: '#991b1b',
        border: '1px solid #fecaca',
        borderRadius: '12px',
        padding: '12px 14px',
        fontSize: '0.88rem',
        fontWeight: 600,
        marginBottom: '16px'
    },
    form: {
        display: 'flex',
        flexDirection: 'column',
        gap: '14px'
    },
    avatarCircle: {
        width: '92px',
        height: '92px',
        borderRadius: '50%',
        background: '#f0fdfa',
        border: '3px solid #99f6e4',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
    },
    avatarImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover'
    },
    field: {
        display: 'flex',
        flexDirection: 'column',
        gap: '5px'
    },
    label: {
        fontSize: '0.82rem',
        fontWeight: 600,
        color: '#334155'
    },
    input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '11px 13px',
        borderRadius: '11px',
        border: '1px solid #cbd5e1',
        fontSize: '0.95rem',
        background: '#f8fafc',
        outline: 'none'
    },
    docCard: {
        display: 'block',
        border: '1.5px dashed #cbd5e1',
        borderRadius: '14px',
        padding: '13px',
        cursor: 'pointer'
    },
    docIcon: {
        width: '40px',
        height: '40px',
        borderRadius: '10px',
        background: '#ffffff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: '1px solid #e2e8f0',
        flexShrink: 0
    },
    uploadBadge: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        padding: '6px 10px',
        borderRadius: '8px',
        background: '#0d9488',
        color: '#ffffff',
        fontSize: '0.78rem',
        fontWeight: 600
    },
    viewBtn: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '30px',
        height: '30px',
        borderRadius: '8px',
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        color: '#334155'
    },
    submitBtn: {
        marginTop: '8px',
        width: '100%',
        padding: '14px',
        borderRadius: '12px',
        border: 'none',
        background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
        color: '#ffffff',
        fontSize: '1rem',
        fontWeight: 700,
        cursor: 'pointer',
        boxShadow: '0 6px 18px rgba(13, 148, 136, 0.28)'
    }
};

export default SpecialistPublicForm;
