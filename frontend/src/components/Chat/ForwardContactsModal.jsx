import React, { useState, useEffect } from 'react';
import { Search, Users, CheckCircle, X, Send, RotateCw } from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { useTenant } from '../../hooks/useTenant';

const ForwardContactsModal = ({ isOpen, onClose, onSend, messagesToForward }) => {
    const { currentTenant } = useTenant();
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedPhones, setSelectedPhones] = useState([]);
    const [isSending, setIsSending] = useState(false);
    const [contacts, setContacts] = useState([]);
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        setSearchQuery('');
        setSelectedPhones([]);
        setContacts([]);
        setPage(1);
        setHasMore(false);
        setError('');
    }, [isOpen, currentTenant?.slug]);

    useEffect(() => {
        if (!isOpen) return;
        let active = true;
        const controller = new AbortController();
        setIsLoading(true);
        setError('');
        if (page === 1) {
            setContacts([]);
            setHasMore(false);
        }
        const timer = setTimeout(async () => {
            try {
                const params = new URLSearchParams({ page: String(page), limit: '100' });
                if (searchQuery.trim()) params.set('search', searchQuery.trim());
                const response = await apiFetch(`/api/conversations?${params}`, { signal: controller.signal });
                if (!response.ok) throw new Error('No se pudieron cargar los contactos. Intenta de nuevo.');
                const result = await response.json();
                if (!active) return;
                const incoming = (Array.isArray(result) ? result : result.data || [])
                    .filter(contact => contact?.contact?.phone);
                setContacts(previous => {
                    const unique = new Map((page === 1 ? [] : previous).map(c => [c.contact.phone, c]));
                    incoming.forEach(c => unique.set(c.contact.phone, c));
                    return [...unique.values()];
                });
                setHasMore(Boolean(result.pagination?.hasNext));
            } catch (err) {
                if (active && err.name !== 'AbortError') setError(err.message);
            } finally {
                if (active) setIsLoading(false);
            }
        }, searchQuery.trim() ? 250 : 0);
        return () => {
            active = false;
            clearTimeout(timer);
            controller.abort();
        };
    }, [isOpen, currentTenant?.slug, searchQuery, page, retry]);

    const togglePhone = (phone) => {
        setSelectedPhones(prev => 
            prev.includes(phone) ? prev.filter(p => p !== phone) : [...prev, phone]
        );
    };

    const handleSend = async () => {
        if (selectedPhones.length === 0 || messagesToForward.length === 0) return;
        setIsSending(true);
        try {
            await onSend(selectedPhones, messagesToForward);
            onClose();
        } catch (error) {
            alert('Error al reenviar mensajes: ' + error.message);
        } finally {
            setIsSending(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div style={{
            position: 'fixed',
            top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999999,
            padding: '20px'
        }}>
            <div style={{
                background: 'white',
                borderRadius: '16px',
                width: '100%',
                maxWidth: '400px',
                display: 'flex',
                flexDirection: 'column',
                maxHeight: '90vh',
                boxShadow: '0 20px 40px rgba(0,0,0,0.2)'
            }}>
                {/* Header */}
                <div style={{ padding: '16px 20px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#111827' }}>
                        Reenviar a...
                    </h2>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280' }}>
                        <X size={20} />
                    </button>
                </div>

                {/* Search */}
                <div style={{ padding: '12px 20px', borderBottom: '1px solid #e5e7eb' }}>
                    <div style={{ position: 'relative' }}>
                        <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#9ca3af' }} />
                        <input 
                            value={searchQuery}
                            onChange={e => {
                                setSearchQuery(e.target.value);
                                setPage(1);
                            }}
                            disabled={isSending}
                            aria-label="Buscar contacto por nombre o teléfono"
                            placeholder="Buscar contacto..."
                            style={{ width: '100%', padding: '10px 12px 10px 36px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', outline: 'none', boxSizing: 'border-box' }}
                        />
                    </div>
                </div>

                {/* List */}
                <div style={{ flex: 1, overflowY: 'auto', padding: '0' }}>
                    {error && (
                        <div role="alert" style={{ padding: '12px 20px', color: '#b91c1c' }}>
                            {error} <button type="button" onClick={() => setRetry(value => value + 1)}>Reintentar</button>
                        </div>
                    )}
                    {!isLoading && !error && contacts.length === 0 ? (
                        <div style={{ padding: '30px', textAlign: 'center', color: '#9ca3af', fontSize: '14px' }}>
                            <Users size={32} style={{ margin: '0 auto 8px', opacity: 0.3, display: 'block' }} />
                            No se encontraron contactos
                        </div>
                    ) : (
                        contacts.map(c => {
                            const phone = c.contact?.phone;
                            const name = c.contact?.name || phone;
                            const isSelected = selectedPhones.includes(phone);
                            return (
                                <div 
                                    key={phone} 
                                    role="checkbox"
                                    aria-checked={isSelected}
                                    aria-label={`${name} ${phone}`}
                                    aria-disabled={isSending}
                                    tabIndex={isSending ? -1 : 0}
                                    onClick={() => !isSending && togglePhone(phone)}
                                    onKeyDown={e => {
                                        if (!isSending && (e.key === ' ' || e.key === 'Enter')) {
                                            e.preventDefault();
                                            togglePhone(phone);
                                        }
                                    }}
                                    style={{ 
                                        display: 'flex', 
                                        alignItems: 'center', 
                                        gap: '12px', 
                                        padding: '12px 20px', 
                                        borderBottom: '1px solid #f9fafb', 
                                        cursor: 'pointer',
                                        background: isSelected ? '#f0fdf4' : 'white'
                                    }}
                                >
                                    <div style={{ 
                                        width: '20px', height: '20px', borderRadius: '4px', 
                                        border: isSelected ? 'none' : '2px solid #d1d5db', 
                                        background: isSelected ? '#25d366' : 'white', 
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 
                                    }}>
                                        {isSelected && <CheckCircle size={16} color="white" />}
                                    </div>
                                    <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: 'linear-gradient(135deg,#25d366,#128c7e)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: 700, fontSize: '14px', flexShrink: 0 }}>
                                        {name.charAt(0).toUpperCase()}
                                    </div>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ fontWeight: 600, fontSize: '14px', color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
                                        <div style={{ fontSize: '12px', color: '#6b7280' }}>{phone}</div>
                                    </div>
                                </div>
                            );
                        })
                    )}
                    {isLoading && <div role="status" style={{ padding: '16px', textAlign: 'center', color: '#6b7280' }}>Buscando contactos...</div>}
                    {hasMore && !isLoading && !error && (
                        <button type="button" onClick={() => setPage(value => value + 1)} disabled={isSending}
                            style={{ display: 'block', margin: '12px auto', padding: '8px 16px', cursor: 'pointer' }}>
                            Cargar más contactos
                        </button>
                    )}
                </div>

                {/* Footer */}
                <div style={{ padding: '16px 20px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottomLeftRadius: '16px', borderBottomRightRadius: '16px' }}>
                    <span style={{ fontSize: '13px', color: '#4b5563', fontWeight: 600 }}>
                        {selectedPhones.length} seleccionado{selectedPhones.length !== 1 && 's'}
                    </span>
                    <button 
                        onClick={handleSend}
                        disabled={selectedPhones.length === 0 || isSending}
                        style={{ 
                            padding: '10px 20px', 
                            borderRadius: '8px', 
                            border: 'none', 
                            background: selectedPhones.length > 0 ? '#25d366' : '#d1d5db', 
                            color: 'white', 
                            fontSize: '14px', 
                            fontWeight: 700, 
                            cursor: selectedPhones.length > 0 && !isSending ? 'pointer' : 'not-allowed',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px'
                        }}
                    >
                        {isSending ? <RotateCw size={16} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={16} />}
                        {isSending ? 'Enviando...' : 'Reenviar'}
                    </button>
                </div>
            </div>
            <style>{`@keyframes spin { 100% { transform: rotate(360deg); } }`}</style>
        </div>
    );
};

export default ForwardContactsModal;
