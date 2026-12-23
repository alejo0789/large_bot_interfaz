import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { CheckCheck, Check, Clock, Download, FileText, Image as ImageIcon, Mic, Forward, Reply, Trash2, Smile, MoreHorizontal, ChevronDown, ChevronUp, Copy, Edit2, Calendar, Loader2 } from 'lucide-react';
import EmojiPicker from 'emoji-picker-react';
import { formatTime } from '../../utils/dateUtils';
import apiFetch from '../../utils/api';
import { transcribeAudioInBrowser } from '../../utils/audioTranscriber';

/**
 * Message bubble component with media support, reactions, and actions
 */
const MessageBubble = React.memo(({ message, onForward, onReact, onDelete, onReply, onEdit, onSchedule, onPhoneClick, onQuoteClick, onVerifyPayment, isVerifying, isForwardSelectionMode, isSelectedForForward, onToggleMessageSelection }) => {
    const { text, timestamp, status, id, reactions = [], edited } = message;
    const rawSender = message.sender || message.sender_type || 'customer';
    const sender = String(rawSender).toLowerCase().trim();

    const media_type = message.media_type || message.mediaType;
    let media_url = message.media_url || message.mediaUrl;

    // Fix localhost URLs for mobile/remote access
    if (media_url && typeof media_url === 'string' && media_url.includes('localhost') && window.location.hostname !== 'localhost') {
        media_url = media_url.replace('localhost', window.location.hostname);
    }

    const [imageError, setImageError] = useState(false);
    const [showFullImage, setShowFullImage] = useState(false);
    const [showMenu, setShowMenu] = useState(false);
    const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });
    const [transcription, setTranscription] = useState(message.transcription || '');
    const [showTranscription, setShowTranscription] = useState(Boolean(message.transcription));
    const [transcribing, setTranscribing] = useState(false);
    const [transcribeProgress, setTranscribeProgress] = useState(null);
    const [transcribeError, setTranscribeError] = useState('');
    const menuRef = useRef(null);

    useEffect(() => {
        if (message.transcription) {
            setTranscription(message.transcription);
        }
    }, [message.transcription]);

    const handleTranscribeAudio = async () => {
        if (transcription) {
            setShowTranscription((prev) => !prev);
            return;
        }
        if (!media_url || transcribing) return;
        setTranscribing(true);
        setTranscribeProgress(null);
        setTranscribeError('');
        try {
            const textResult = await transcribeAudioInBrowser(media_url, (pct) => {
                setTranscribeProgress(pct);
            });
            setTranscription(textResult);
            setShowTranscription(true);

            // Cache in PostgreSQL in background so other advisors see it instantly
            if (id) {
                apiFetch(`/api/messages/${encodeURIComponent(id)}/transcription`, {
                    method: 'PUT',
                    body: JSON.stringify({ transcription: textResult })
                }).catch(() => {});
            }
        } catch (err) {
            setTranscribeError(err.message || 'Error al transcribir en el navegador');
        } finally {
            setTranscribing(false);
            setTranscribeProgress(null);
        }
    };

    // Identify if message is outgoing (from the business/bot)
    // Be broad to catch variations in naming (agent, bot, system, me, ai, etc.)
    const isBot = sender.includes('bot') || sender.includes('ai');
    const isAgent = sender.includes('agent') || sender.includes('agente') || sender === 'me' || sender === 'yo';
    const isSystem = sender.includes('system') || sender.includes('sistema') || sender.includes('admin');

    const isOutgoing = isAgent || isBot || isSystem;

    const getMessageClass = () => {
        let classes = ['message'];
        if (isOutgoing) classes.push('outgoing');
        else classes.push('incoming');

        if (isAgent) classes.push('agent');
        if (isBot) classes.push('bot');
        if (isSystem) classes.push('system');

        // Add deleted class if status is deleted or text matches placeholder
        if (status === 'deleted' || text === '🚫 Mensaje eliminado') {
            classes.push('deleted');
        }

        return classes.join(' ');
    };

    // New: Check if message is deleted
    const isDeleted = status === 'deleted' || text === '🚫 Mensaje eliminado';



    const getStatusIcon = () => {
        if (!isOutgoing) return null;

        switch (status) {
            case 'sending':
                return <Clock className="w-3 h-3" style={{ opacity: 0.7 }} />;
            case 'sent':
                return <Check className="w-3 h-3" style={{ opacity: 0.7 }} />;
            case 'delivered':
                return <CheckCheck className="w-3 h-3" style={{ opacity: 0.7 }} />;
            case 'read':
                return <CheckCheck className="w-3 h-3" style={{ color: '#34B7F1' }} />;
            case 'failed':
            case 'error':
                return <span style={{ color: '#EF4444', fontSize: '12px', fontWeight: 'bold' }}>❌</span>;
            default:
                return <Check className="w-3 h-3" style={{ opacity: 0.7 }} />;
        }
    };

    // Handle Context Menu (Right Click / Long Press)
    const handleContextMenu = (e) => {
        e.preventDefault();
        // Calculate position - prefer centered above/below but keep in viewport
        const x = e.clientX;
        const y = e.clientY;
        setMenuPosition({ x, y });
        setShowMenu(true);
    };

    // Close menu on outside click
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (menuRef.current && !menuRef.current.contains(event.target)) {
                setShowMenu(false);
            }
        };

        if (showMenu) {
            document.addEventListener('mousedown', handleClickOutside);
            document.addEventListener('touchstart', handleClickOutside); // For mobile
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('touchstart', handleClickOutside);
        };
    }, [showMenu]);

    const handleReactionClick = (emoji) => {
        if (onReact) onReact(message, emoji);
        setShowMenu(false);
    };

    const handleDeleteClick = () => {
        if (onDelete) {
            onDelete(message);
        }
        setShowMenu(false);
    };

    const handleEditClick = () => {
        if (onEdit) {
            onEdit(message);
        }
        setShowMenu(false);
    };

    // Render media content based on type
    const renderMedia = () => {
        if (!media_url) return null;

        const isSending = status === 'sending';
        const isFailed = status === 'failed';

        switch (media_type) {
            case 'image':
                return (
                    <div
                        style={{
                            cursor: isSending || isFailed || isVerifying ? 'default' : 'pointer',
                            marginBottom: text ? 'var(--space-2)' : 0,
                            position: 'relative',
                            display: 'block',
                            width: '100%',
                            maxWidth: '100%',
                            borderRadius: 'var(--radius-md)',
                            overflow: 'hidden',
                            boxSizing: 'border-box'
                        }}
                        onClick={(e) => {
                            e.stopPropagation();
                            if (isVerifying) return; // Block modal preview while verifying
                            // Allow opening even if "sending" as long as we have a URL (optimistic)
                            if (!isFailed) setShowFullImage(true);
                        }}
                    >
                        {!imageError ? (
                            <>
                                <img
                                    src={media_url}
                                    alt="Imagen"
                                    onError={() => setImageError(true)}
                                    style={{
                                        maxWidth: '100%',
                                        width: '100%',
                                        maxHeight: '300px',
                                        borderRadius: 'var(--radius-md)',
                                        objectFit: 'cover',
                                        display: 'block',
                                        filter: isSending ? 'brightness(0.6)' : isFailed ? 'brightness(0.5) sepia(1) hue-rotate(-30deg)' : isVerifying ? 'brightness(0.5)' : 'none',
                                        transition: 'filter 0.2s ease',
                                        boxSizing: 'border-box',
                                        cursor: isVerifying ? 'default' : 'pointer' // Explicit cursor on image
                                    }}
                                />
                                {isVerifying && (
                                    <div style={{
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        right: 0,
                                        bottom: 0,
                                        backgroundColor: 'rgba(0, 0, 0, 0.6)',
                                        backdropFilter: 'blur(3px)',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '8px',
                                        color: 'white',
                                        zIndex: 10
                                    }}>
                                        <div style={{
                                            width: '24px',
                                            height: '24px',
                                            border: '3px solid rgba(255, 255, 255, 0.2)',
                                            borderTop: '3px solid #11ab9c',
                                            borderRadius: '50%',
                                            animation: 'verify-spin 1s linear infinite'
                                        }} />
                                        <span style={{ fontSize: '11px', fontWeight: 500 }}>Verificando pago...</span>
                                    </div>
                                )}
                            </>
                        ) : (
                            <div style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'var(--space-2)',
                                padding: 'var(--space-3)',
                                backgroundColor: 'rgba(0,0,0,0.1)',
                                borderRadius: 'var(--radius-md)'
                            }}>
                                <ImageIcon className="w-5 h-5" />
                                <span>Imagen no disponible</span>
                            </div>
                        )}

                        {/* Sending overlay */}
                        {isSending && (
                            <div style={{
                                position: 'absolute',
                                inset: 0,
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '6px'
                            }}>
                                <div style={{
                                    width: '28px',
                                    height: '28px',
                                    border: '3px solid rgba(255,255,255,0.3)',
                                    borderTopColor: 'white',
                                    borderRadius: '50%',
                                    animation: 'spin 0.8s linear infinite'
                                }} />
                                <span style={{ color: 'white', fontSize: '11px', fontWeight: 600, textShadow: '0 1px 2px rgba(0,0,0,0.5)' }}>
                                    Enviando...
                                </span>
                                <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
                            </div>
                        )}

                        {/* Failed overlay */}
                        {isFailed && (
                            <div style={{
                                position: 'absolute',
                                inset: 0,
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '4px'
                            }}>
                                <span style={{ fontSize: '22px' }}>⚠️</span>
                                <span style={{ color: 'white', fontSize: '11px', fontWeight: 600, textShadow: '0 1px 2px rgba(0,0,0,0.8)', textAlign: 'center', padding: '0 8px' }}>
                                    Error al enviar
                                </span>
                            </div>
                        )}
                    </div>
                );

            case 'video':
                return (
                    <div style={{ marginBottom: text ? 'var(--space-2)' : 0 }}>
                        <video
                            controls
                            style={{
                                maxWidth: '100%',
                                maxHeight: '300px',
                                borderRadius: 'var(--radius-md)'
                            }}
                        >
                            <source src={media_url} />
                            Tu navegador no soporta video.
                        </video>
                    </div>
                );

            case 'audio':
                return (
                    <div style={{
                        marginBottom: text ? 'var(--space-2)' : 0,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        backgroundColor: 'rgba(0,0,0,0.05)',
                        padding: 'var(--space-2)',
                        borderRadius: 'var(--radius-md)'
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            <Mic className="w-5 h-5" style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                            <audio controls style={{ flex: 1, height: '36px' }}>
                                <source src={media_url} />
                            </audio>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    handleTranscribeAudio();
                                }}
                                disabled={transcribing}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px',
                                    padding: '3px 9px',
                                    borderRadius: '999px',
                                    border: '1px solid rgba(0,0,0,0.12)',
                                    backgroundColor: 'rgba(255,255,255,0.85)',
                                    color: '#0f766e',
                                    fontSize: '0.73rem',
                                    fontWeight: 600,
                                    cursor: transcribing ? 'wait' : 'pointer'
                                }}
                            >
                                {transcribing ? (
                                    <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        {transcribeProgress !== null
                                            ? (transcribeProgress >= 100
                                                ? 'Iniciando motor WebGPU...'
                                                : `Cargando modelo (${transcribeProgress}%)...`)
                                            : 'Transcribiendo...'}
                                    </>
                                ) : transcription ? (
                                    <>
                                        <FileText className="w-3.5 h-3.5" />
                                        {showTranscription ? 'Ocultar transcripción' : 'Ver transcripción'}
                                        {showTranscription ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                    </>
                                ) : (
                                    <>
                                        <FileText className="w-3.5 h-3.5" />
                                        Transcribir audio
                                    </>
                                )}
                            </button>
                        </div>

                        {transcribeError && (
                            <div style={{ fontSize: '0.74rem', color: '#b91c1c', padding: '2px 4px' }}>
                                {transcribeError}
                            </div>
                        )}

                        {showTranscription && transcription && (
                            <div style={{
                                fontSize: '0.82rem',
                                lineHeight: 1.45,
                                color: '#1e293b',
                                backgroundColor: 'rgba(255,255,255,0.85)',
                                borderLeft: '3px solid #0d9488',
                                borderRadius: '6px',
                                padding: '7px 10px',
                                whiteSpace: 'pre-wrap'
                            }}>
                                {transcription}
                            </div>
                        )}
                    </div>
                );

            case 'document':
            default:
                if (media_url) {
                    const fileName = media_url.split('/').pop() || 'file';
                    return (
                        <a
                            href={media_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'var(--space-2)',
                                padding: 'var(--space-2) var(--space-3)',
                                backgroundColor: 'rgba(0,0,0,0.05)',
                                borderRadius: 'var(--radius-md)',
                                textDecoration: 'none',
                                color: 'inherit',
                                marginBottom: text ? 'var(--space-2)' : 0
                            }}
                        >
                            <FileText className="w-5 h-5" style={{ color: 'var(--color-primary)' }} />
                            <span style={{
                                flex: 1,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                fontSize: 'var(--font-size-sm)'
                            }}>
                                {fileName}
                            </span>
                            <Download className="w-4 h-4" style={{ opacity: 0.6 }} />
                        </a>
                    );
                }
                return null;
        }
    };

    // Updated formatter to handle bold, newlines, URLs, and phone numbers explicitly
    const formatText = (content) => {
        if (!content) return content;

        // Convert to string just in case
        const textStr = String(content);

        // Handle bold: **text**
        const boldParts = textStr.split(/(\*\*.*?\*\*)/g);

        // Regex for URLs, wa.me links, or 10-15 digit phone numbers with optional + and spaces/dashes
        const urlAndPhoneRegex = /((?:https?:\/\/[^\s]+)|(?:wa\.me\/[^\s]+)|(?:(?:(?:\+|00)?\d{1,3}[\s-]?)?(?:\d[\s-]*){8,14}\d))/g;

        return boldParts.map((part, i) => {
            if (part.startsWith('**') && part.endsWith('**')) {
                return <strong key={`b-${i}`}>{part.slice(2, -2)}</strong>;
            }

            // For non-bold parts, handle newlines, urls, and phones
            const lineParts = part.split('\n');
            return lineParts.map((line, j) => {
                const chunks = line.split(urlAndPhoneRegex);

                const processedChunks = chunks.map((chunk, k) => {
                    if (!chunk) return null;

                    if (chunk.match(/^(https?:\/\/|wa\.me)/)) {
                        const href = chunk.startsWith('wa.me') ? `https://${chunk}` : chunk;
                        return (
                            <a
                                key={`link-${k}`}
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ color: 'var(--color-primary)', textDecoration: 'underline' }}
                                onClick={(e) => e.stopPropagation()}
                            >
                                {chunk}
                            </a>
                        );
                    }

                    if (chunk.match(/^(?:(?:\+|00)?\d{1,3}[\s-]?)?(?:\d[\s-]*){8,14}\d$/)) {
                        // Extract just the numbers
                        const cleanNum = chunk.replace(/\D/g, '');
                        // Check if it looks like a valid phone number length (10 to 15 digits)
                        if (cleanNum.length >= 10 && cleanNum.length <= 15) {
                            return (
                                <a
                                    key={`wa-${k}`}
                                    href={`https://wa.me/${cleanNum}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ color: 'var(--color-primary)', textDecoration: 'underline', cursor: 'pointer', wordBreak: 'break-all' }}
                                    onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        if (onPhoneClick) {
                                            // Call internal logic handler
                                            onPhoneClick(`+${cleanNum}`);
                                        } else {
                                            // Fallback to wa.me external tab
                                            window.open(`https://wa.me/${cleanNum}`, '_blank');
                                        }
                                    }}
                                >
                                    {chunk}
                                </a>
                            );
                        }
                    }

                    return chunk;
                });

                return (
                    <React.Fragment key={`l-${i}-${j}`}>
                        <span style={{ wordBreak: 'break-all' }}>{processedChunks}</span>
                        {j < lineParts.length - 1 && <br />}
                    </React.Fragment>
                );
            });
        });
    };

    // Memoize expensive text formatting - only recalculates when text changes
    const formattedText = useMemo(() => formatText(text), [text]);

    // Memoize message class name
    const messageClassName = useMemo(() => getMessageClass(), [isOutgoing, isAgent, isBot, isSystem, status, text]);

    const handleMenuButton = (e) => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        setMenuPosition({
            x: rect.left,
            y: rect.bottom + 5
        });
        setShowMenu(true);
    };

    if (isDeleted) {
        return (
            <div className={messageClassName} style={{ userSelect: 'none' }}>
                <div className="message-container">
                    <div className="message-bubble" style={{
                        fontStyle: 'italic',
                        color: 'var(--color-gray-500)',
                        backgroundColor: isOutgoing ? '#e0f2fe' : '#f3f4f6', // Lighter bg for deleted
                        border: '1px dashed var(--color-gray-300)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '8px 12px'
                    }}>
                        <span style={{ fontSize: '14px' }}>🚫 Este mensaje fue eliminado</span>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <>
            <div
                className={messageClassName}
                onContextMenu={isForwardSelectionMode ? undefined : handleContextMenu}
                onClick={isForwardSelectionMode ? () => onToggleMessageSelection(message) : undefined}
                style={{ 
                    userSelect: 'none',
                    cursor: isForwardSelectionMode ? 'pointer' : 'default',
                    opacity: isForwardSelectionMode && !isSelectedForForward ? 0.8 : 1,
                    transition: 'all 0.2s',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    position: 'relative'
                }} // Prevent text selection on long press for better UX on mobile
            >
                {/* Native Checkbox for Forward Selection */}
                {isForwardSelectionMode && (
                    <div style={{
                        flexShrink: 0,
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'center',
                        order: isOutgoing ? 1 : -1,
                        padding: '0 4px'
                    }}>
                        <div style={{
                            width: '20px',
                            height: '20px',
                            borderRadius: '4px',
                            border: isSelectedForForward ? 'none' : '2px solid #d1d5db',
                            backgroundColor: isSelectedForForward ? '#25d366' : 'white',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'all 0.2s',
                            boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                        }}>
                            {isSelectedForForward && (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12"></polyline>
                                </svg>
                            )}
                        </div>
                    </div>
                )}
                <div className="message-container" style={{ position: 'relative' }}>
                    <div className="message-bubble" style={{
                        padding: media_url ? 'var(--space-1)' : 'var(--space-2) var(--space-3)',
                        paddingLeft: '32px', // Space for the chevron button on the left
                        overflow: 'visible', // Allow reactions to pop out
                        position: 'relative',
                        minWidth: '80px',
                        maxWidth: '100%',
                        width: 'fit-content',
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-all',
                        boxSizing: 'border-box'
                    }}>
                        {/* Menu Chevron - Visible on bubble hover or swipe */}
                        {!isForwardSelectionMode && (
                            <button
                                onClick={handleMenuButton}
                            className="menu-chevron"
                            style={{
                                position: 'absolute',
                                top: '4px',
                                left: '4px', // Position on left
                                right: 'auto',
                                background: 'rgba(255,255,255,0.8)',
                                border: 'none',
                                borderRadius: '50%',
                                width: '24px',
                                height: '24px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                zIndex: 20,
                                padding: 0,
                                opacity: 0, // Hidden by default on desktop until hover
                                transition: 'opacity 0.2s',
                                color: 'var(--color-gray-600)',
                                boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
                            }}
                        >
                            <ChevronDown size={14} />
                        </button>
                        )}

                        {(message.sender_name || message.agent_name) && (
                            <div style={{
                                fontSize: '10px',
                                fontWeight: '700',
                                color: isOutgoing ? 'var(--color-info)' : 'var(--color-primary)',
                                textAlign: isOutgoing ? 'right' : 'left',
                                marginBottom: '4px',
                                paddingRight: (isOutgoing && media_url) ? '4px' : '0',
                                paddingLeft: (!isOutgoing && media_url) ? '4px' : '0',
                                paddingTop: media_url ? '4px' : '0',
                                overflowWrap: 'anywhere',
                                maxWidth: '100%'
                            }}>
                                {message.sender_name || message.agent_name}
                            </div>
                        )}

                        {/* Reply Preview in Bubble */}
                         {message.replyTo && (
                            <div 
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onQuoteClick && onQuoteClick(message.replyTo);
                                }}
                                title={message.replyTo.text || 'Mensaje original'}
                                style={{
                                    backgroundColor: 'rgba(0,0,0,0.06)',
                                    borderLeft: '3px solid var(--color-primary)',
                                    borderRadius: '4px',
                                    padding: '6px 8px',
                                    marginBottom: '6px',
                                    fontSize: '11px',
                                    color: 'var(--color-gray-600)',
                                    overflow: 'hidden',
                                    cursor: 'pointer',
                                    maxWidth: '100%',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    transition: 'background-color 0.2s',
                                    userSelect: 'none'
                                }}
                                onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(0,0,0,0.1)'}
                                onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'rgba(0,0,0,0.06)'}
                            >
                                <p style={{
                                    fontWeight: 'bold',
                                    color: 'var(--color-primary)',
                                    marginBottom: '1px',
                                    fontSize: '10px',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    width: '100%'
                                }}>
                                    {message.replyTo.sender || 'Mensaje'}
                                </p>
                                <p style={{
                                    margin: 0,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    display: '-webkit-box',
                                    WebkitLineClamp: 3,
                                    WebkitBoxOrient: 'vertical',
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                    width: '100%',
                                    fontStyle: message.replyTo.text ? 'normal' : 'italic',
                                    opacity: message.replyTo.text ? 1 : 0.6
                                }}>
                                    {message.replyTo.text || '📎 Archivo multimedia'}
                                </p>
                            </div>
                        )}

                        {renderMedia()}
                        {
                            text && (
                                <p className="message-text" style={{
                                    padding: media_url ? 'var(--space-1) var(--space-2)' : undefined,
                                    fontSize: media_type ? 'var(--font-size-sm)' : undefined,
                                    overflowWrap: 'anywhere',
                                    wordWrap: 'break-word',
                                    wordBreak: 'break-all',
                                    whiteSpace: 'pre-wrap',
                                    maxWidth: '100%',
                                    boxSizing: 'border-box',
                                    overflow: 'hidden',
                                    userSelect: 'text' // Allow text selection inside bubble
                                }}>
                                    {formattedText}
                                </p>
                            )
                        }

                        <div className="message-meta" style={{
                            padding: media_url ? '0 var(--space-2) var(--space-1)' : undefined
                        }}>
                            {edited && (
                                <span className="message-edited" style={{
                                    fontSize: '9px',
                                    fontStyle: 'italic',
                                    opacity: 0.7,
                                    marginRight: '4px'
                                }}>
                                    Editado
                                </span>
                            )}
                            <span className="message-time">{message.rawTimestamp ? formatTime(message.rawTimestamp) : timestamp}</span>
                            {isOutgoing && (
                                <span className="message-status">
                                    {getStatusIcon()}
                                </span>
                            )}
                        </div>

                        {/* Reactions Display */}
                        {
                            Array.isArray(reactions) && reactions.length > 0 && (
                                <div style={{
                                    position: 'absolute',
                                    bottom: '-12px',
                                    left: '-8px', // Position on the left, slightly outside
                                    right: 'auto', // Reset right
                                    background: 'white',
                                    borderRadius: '12px',
                                    padding: '2px 4px',
                                    boxShadow: '0 1px 2px rgba(0,0,0,0.1)',
                                    fontSize: '12px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '2px',
                                    zIndex: 10, // Increased z-index
                                    border: '1px solid #e5e7eb',
                                    whiteSpace: 'nowrap' // Prevent wrapping
                                }}>
                                    {reactions.map((r, idx) => (
                                        <span key={idx} title={r?.by || ''}>{r?.emoji || ''}</span>
                                    ))}
                                </div>
                            )
                        }
                    </div >

                    {/* Forward Button */}
                    {
                        onForward && !isForwardSelectionMode && (
                            <button
                                className="forward-btn"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onForward(message);
                                }}
                                title="Reenviar mensaje"
                                style={{
                                    position: 'absolute',
                                    top: '50%',
                                    transform: 'translateY(-50%)',
                                    right: isOutgoing ? '100%' : 'auto',
                                    left: isOutgoing ? 'auto' : '100%',
                                    marginLeft: isOutgoing ? '0' : '8px',
                                    marginRight: isOutgoing ? '8px' : '0',
                                    background: 'white',
                                    border: '1px solid var(--color-gray-200)',
                                    borderRadius: '50%',
                                    cursor: 'pointer',
                                    color: 'var(--color-gray-500)',
                                    padding: '6px',
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    zIndex: 10,
                                    opacity: 0,
                                    transition: 'opacity 0.2s',
                                    pointerEvents: 'none'
                                }}
                                onMouseEnter={(e) => {
                                    e.currentTarget.style.color = 'var(--color-primary)';
                                    e.currentTarget.style.backgroundColor = 'var(--color-gray-50)';
                                }}
                                onMouseLeave={(e) => {
                                    e.currentTarget.style.color = 'var(--color-gray-500)';
                                    e.currentTarget.style.backgroundColor = 'white';
                                }}
                            >
                                <Forward className="w-3 h-3" />
                            </button>
                        )
                    }
                </div >


            </div >

            {/* Context Menu Modal - RENDERED VIA PORTAL TO BODY */}
            {
                showMenu && createPortal(
                    <div
                        className="modal-overlay"
                        style={{ alignItems: 'flex-start', paddingTop: '0', background: 'rgba(0,0,0,0.1)', zIndex: 999998 }}
                        onClick={() => setShowMenu(false)}
                    >
                        <div
                            ref={menuRef}
                            style={{
                                position: 'fixed',
                                top: Math.min(window.innerHeight - 320, Math.max(10, menuPosition.y)),
                                left: Math.min(window.innerWidth - 300, Math.max(10, menuPosition.x)),
                                background: 'white',
                                borderRadius: '12px',
                                boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
                                padding: '8px',
                                zIndex: 3000,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '8px',
                                animation: 'fadeIn 0.2s ease'
                            }}
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Reaction Bar */}
                            <div style={{
                                display: 'flex',
                                gap: '8px',
                                padding: '4px',
                                borderBottom: '1px solid #f3f4f6',
                                marginBottom: '4px'
                            }}>
                                {['👍', '❤️', '😂', '😮', '😢', '😡'].map(emoji => (
                                    <button
                                        key={emoji}
                                        onClick={() => handleReactionClick(emoji)}
                                        style={{
                                            fontSize: '20px',
                                            background: 'none',
                                            border: 'none',
                                            cursor: 'pointer',
                                            padding: '4px',
                                            borderRadius: '50%',
                                            transition: 'transform 0.1s'
                                        }}
                                        onMouseEnter={(e) => e.currentTarget.style.transform = 'scale(1.2)'}
                                        onMouseLeave={(e) => e.currentTarget.style.transform = 'scale(1)'}
                                    >
                                        {emoji}
                                    </button>
                                ))}
                            </div>

                            {/* Actions */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                {text && (
                                    <button
                                        onClick={() => {
                                            navigator.clipboard.writeText(text);
                                            setShowMenu(false);
                                        }}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                            padding: '8px 12px',
                                            border: 'none',
                                            background: 'none',
                                            width: '100%',
                                            textAlign: 'left',
                                            fontSize: '14px',
                                            color: '#4b5563',
                                            cursor: 'pointer',
                                            borderRadius: '6px'
                                        }}
                                        onMouseEnter={(e) => e.currentTarget.style.background = '#f3f4f6'}
                                        onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                    >
                                        <Copy className="w-4 h-4" />
                                        Copiar texto
                                    </button>
                                )}
                                {isOutgoing && !isDeleted && text && !media_url && (
                                    <button
                                        onClick={handleEditClick}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                            padding: '8px 12px',
                                            border: 'none',
                                            background: 'none',
                                            width: '100%',
                                            textAlign: 'left',
                                            fontSize: '14px',
                                            color: '#4b5563',
                                            cursor: 'pointer',
                                            borderRadius: '6px'
                                        }}
                                        onMouseEnter={(e) => e.currentTarget.style.background = '#f3f4f6'}
                                        onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                    >
                                        <Edit2 className="w-4 h-4" />
                                        Editar mensaje
                                    </button>
                                )}

                                <button
                                    onClick={() => {
                                        onReply && onReply(message);
                                        setShowMenu(false);
                                    }}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        padding: '8px 12px',
                                        border: 'none',
                                        background: 'none',
                                        width: '100%',
                                        textAlign: 'left',
                                        fontSize: '14px',
                                        color: '#4b5563',
                                        cursor: 'pointer',
                                        borderRadius: '6px'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.background = '#f3f4f6'}
                                    onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                >
                                    <Reply className="w-4 h-4" />
                                    Responder
                                </button>

                                <button
                                    onClick={() => {
                                        onSchedule && onSchedule(message);
                                        setShowMenu(false);
                                    }}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        padding: '8px 12px',
                                        border: 'none',
                                        background: 'none',
                                        width: '100%',
                                        textAlign: 'left',
                                        fontSize: '14px',
                                        color: '#4b5563',
                                        cursor: 'pointer',
                                        borderRadius: '6px'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.background = '#f3f4f6'}
                                    onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                >
                                    <Calendar className="w-4 h-4" />
                                    Agendar
                                </button>

                                <button
                                    onClick={() => {
                                        onForward && onForward(message);
                                        setShowMenu(false);
                                    }}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        padding: '8px 12px',
                                        border: 'none',
                                        background: 'none',
                                        width: '100%',
                                        textAlign: 'left',
                                        fontSize: '14px',
                                        color: '#4b5563',
                                        cursor: 'pointer',
                                        borderRadius: '6px'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.background = '#f3f4f6'}
                                    onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                >
                                    <Forward className="w-4 h-4" />
                                    Reenviar
                                </button>

                                {media_type === 'image' && onVerifyPayment && !isDeleted && (
                                    <button
                                        onClick={() => {
                                            onVerifyPayment(message);
                                            setShowMenu(false);
                                        }}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                            padding: '8px 12px',
                                            border: 'none',
                                            background: 'none',
                                            width: '100%',
                                            textAlign: 'left',
                                            fontSize: '14px',
                                            color: 'var(--color-primary)',
                                            cursor: 'pointer',
                                            borderRadius: '6px',
                                            fontWeight: 600
                                        }}
                                        onMouseEnter={(e) => e.currentTarget.style.background = 'rgba(7,94,84,0.08)'}
                                        onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                    >
                                        <CheckCheck className="w-4 h-4" />
                                        Verificar Pago
                                    </button>
                                )}

                                <button
                                    onClick={handleDeleteClick}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        padding: '8px 12px',
                                        border: 'none',
                                        background: 'none',
                                        width: '100%',
                                        textAlign: 'left',
                                        fontSize: '14px',
                                        color: '#ef4444',
                                        cursor: 'pointer',
                                        borderRadius: '6px'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.background = '#fee2e2'}
                                    onMouseLeave={(e) => e.currentTarget.style.background = 'none'}
                                >
                                    <Trash2 className="w-4 h-4" />
                                    Eliminar mensaje
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body
                )
            }

            {/* Full screen image modal - RENDERED VIA PORTAL TO BODY */}
            {
                showFullImage && String(media_type || '').toLowerCase() === 'image' && createPortal(
                    <div
                        style={{
                            position: 'fixed',
                            inset: 0,
                            backgroundColor: 'rgba(0,0,0,0.95)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            zIndex: 999999, // Extremely high to be above everything
                            cursor: 'pointer',
                            pointerEvents: 'auto'
                        }}
                        onClick={(e) => {
                            e.stopPropagation();
                            setShowFullImage(false);
                        }}
                    >
                        <img
                            src={media_url}
                            alt="Imagen completa"
                            style={{
                                maxWidth: '95%',
                                maxHeight: '95%',
                                objectFit: 'contain',
                                boxShadow: '0 0 50px rgba(0,0,0,0.8)',
                                pointerEvents: 'auto'
                            }}
                        />
                        <button
                            style={{
                                position: 'absolute',
                                top: '20px',
                                right: '20px',
                                background: 'white',
                                border: 'none',
                                borderRadius: '50%',
                                width: '44px',
                                height: '44px',
                                cursor: 'pointer',
                                fontSize: '28px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                boxShadow: '0 4px 15px rgba(0,0,0,0.4)',
                                zIndex: 1000000,
                                color: '#1f2937'
                            }}
                            onClick={(e) => {
                                e.stopPropagation();
                                setShowFullImage(false);
                            }}
                        >
                            &times;
                        </button>
                    </div>,
                    document.body
                )
            }
        </>
    );
}, (prevProps, nextProps) => {
    // Only re-render if the message data has changed or isVerifying/forward selection status has changed
    const pm = prevProps.message;
    const nm = nextProps.message;
    return (
        prevProps.isVerifying === nextProps.isVerifying &&
        prevProps.isForwardSelectionMode === nextProps.isForwardSelectionMode &&
        prevProps.isSelectedForForward === nextProps.isSelectedForForward &&
        pm.id === nm.id &&
        pm.timestamp === nm.timestamp &&
        pm.rawTimestamp === nm.rawTimestamp &&
        pm.status === nm.status &&
        pm.text === nm.text &&
        pm.media_url === nm.media_url &&
        pm.edited === nm.edited &&
        JSON.stringify(pm.reactions) === JSON.stringify(nm.reactions)
    );
});

export default MessageBubble;

