import React from 'react';
import { MessageSquare, Brain, Settings, X, LogOut, Send, LayoutDashboard, Menu, ShieldCheck, FileText, FileSpreadsheet, Megaphone, CircleDollarSign, BellRing, BarChart3, LayoutGrid, ArrowLeft, Globe, Package, Users } from 'lucide-react';
import { hasPermission } from '../../utils/permissions';

const NavRail = ({ activeTab, onTabChange, isMobile, isOpen, onClose, onOpen, onLogout, onBulkMessage, isCollapsed, onToggleCollapse, user, isOfficialTenant }) => {
    const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'SEDE_ADMIN';
    const isSuperAdmin = user?.role === 'SUPER_ADMIN';

    const handleGoToTenants = () => {
        localStorage.removeItem('current_tenant');
        window.location.reload();
    };

    // Mobile Drawer Style
    if (isMobile) {
        return (
            <>

                {/* Backdrop */}
                {isOpen && (
                    <div
                        style={{
                            position: 'fixed',
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            backgroundColor: 'rgba(0,0,0,0.5)',
                            zIndex: 4900,
                            backdropFilter: 'blur(3px)',
                            WebkitBackdropFilter: 'blur(3px)'
                        }}
                        onClick={onClose}
                    />
                )}

                {/* Drawer */}
                <div
                    style={{
                        position: 'fixed',
                        top: 0,
                        left: 0,
                        bottom: 0,
                        width: '300px',
                        zIndex: 5000,
                        backgroundColor: 'white',
                        display: isOpen ? 'flex' : 'none',
                        flexDirection: 'column',
                        overflow: 'hidden',
                        boxShadow: '15px 0 35px rgba(0,0,0,0.15)'
                    }}
                >
                    {/* Drawer Header */}
                    <div style={{
                        padding: '24px 20px',
                        background: 'var(--gradient-premium)',
                        color: 'white',
                        position: 'relative'
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                            <div style={{
                                width: '48px',
                                height: '48px',
                                backgroundColor: 'rgba(255,255,255,0.2)',
                                borderRadius: '14px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                backdropFilter: 'blur(10px)',
                                border: '1px solid rgba(255,255,255,0.3)',
                                flexShrink: 0
                            }}>
                                <Brain style={{ color: 'white', width: '24px', height: '24px' }} />
                            </div>
                            <div>
                                <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, letterSpacing: '-0.025em' }}>
                                    Large Chat
                                </h2>
                                <p style={{ fontSize: '0.75rem', opacity: 0.8, marginTop: '2px', fontWeight: 500 }}>
                                    Panel de Control
                                </p>
                            </div>
                        </div>

                        <button
                            onClick={onClose}
                            style={{
                                position: 'absolute',
                                top: '15px',
                                right: '15px',
                                background: 'rgba(255,255,255,0.2)',
                                border: 'none',
                                borderRadius: '8px',
                                width: '32px',
                                height: '32px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                zIndex: 10
                            }}
                        >
                            <X className="w-4 h-4 text-white" />
                        </button>
                    </div>

                    <nav style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        flex: 1,
                        minHeight: 0,
                        padding: '24px 12px',
                        overflowY: 'auto',
                        overflowX: 'hidden',
                        WebkitOverflowScrolling: 'touch',
                        overscrollBehaviorY: 'contain'
                    }}>
                        <div style={{ padding: '0 12px 12px 12px', fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-gray-400)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                            Navegación
                        </div>

                        {isSuperAdmin && (
                            <NavButton
                                icon={<ArrowLeft />}
                                label="Volver a Sedes"
                                active={false}
                                onClick={() => { handleGoToTenants(); onClose(); }}
                                fullWidth
                                adminStyle
                            />
                        )}

                        <NavButton
                            icon={<MessageSquare />}
                            label="Chats"
                            active={activeTab === 'chat'}
                            onClick={() => { onTabChange('chat'); onClose(); }}
                            fullWidth
                        />
                        {hasPermission(user, 'ai') && (
                            <NavButton
                                icon={<Brain />}
                                label="Cerebro IA"
                                active={activeTab === 'ai'}
                                onClick={() => { onTabChange('ai'); onClose(); }}
                                fullWidth
                            />
                        )}
                        {hasPermission(user, 'dashboard') && (
                            <NavButton
                                icon={<LayoutDashboard />}
                                label="Dashboard"
                                active={activeTab === 'dashboard'}
                                onClick={() => { onTabChange('dashboard'); onClose(); }}
                                fullWidth
                            />
                        )}
                        {hasPermission(user, 'lizto_reports') && (
                            <NavButton
                                icon={<FileSpreadsheet />}
                                label="Reportes Lizto"
                                active={activeTab === 'lizto_reports'}
                                onClick={() => { onTabChange('lizto_reports'); onClose(); }}
                                fullWidth
                            />
                        )}
                        {(hasPermission(user, 'inventory_relevo') || hasPermission(user, 'inventory_bodega')) && (
                            <NavButton
                                icon={<Package />}
                                label="Inventario"
                                active={activeTab === 'inventory'}
                                onClick={() => { onTabChange('inventory'); onClose(); }}
                                fullWidth
                            />
                        )}
                        {hasPermission(user, 'specialists') && (
                            <NavButton
                                icon={<Users />}
                                label="Especialistas"
                                active={activeTab === 'specialists'}
                                onClick={() => { onTabChange('specialists'); onClose(); }}
                                fullWidth
                            />
                        )}
                        {hasPermission(user, 'bulk') && (
                            <NavButton
                                icon={<Send />}
                                label="Envío Masivo"
                                active={false}
                                onClick={() => { onTabChange('bulk'); onClose(); }}
                                fullWidth
                            />
                        )}
                        {isOfficialTenant && hasPermission(user, 'wa_templates') && (
                            <>
                                <div style={{ marginTop: '16px', padding: '0 12px 8px 12px', fontSize: '0.75rem', fontWeight: 700, color: '#059669', textTransform: 'uppercase', letterSpacing: '0.05em' }}>API Oficial</div>
                                <NavButton icon={<FileText />} label="Plantillas" active={activeTab === 'wa-templates'} onClick={() => { onTabChange('wa-templates'); onClose(); }} fullWidth officialStyle />
                                <NavButton icon={<Megaphone />} label="Masivo Oficial" active={activeTab === 'wa-bulk'} onClick={() => { onTabChange('wa-bulk'); onClose(); }} fullWidth officialStyle />
                                <NavButton icon={<BarChart3 />} label="Seguimiento" active={activeTab === 'bulk-tracking'} onClick={() => { onTabChange('bulk-tracking'); onClose(); }} fullWidth officialStyle />
                            </>
                        )}

                        {(isAdmin || hasPermission(user, 'payments_dashboard') || hasPermission(user, 'reminders')) && (
                            <div style={{ marginTop: '24px', padding: '0 12px 12px 12px', fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-gray-400)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                Administración
                            </div>
                        )}
                        {isAdmin && (
                            <NavButton
                                icon={<ShieldCheck />}
                                label="Usuarios"
                                active={activeTab === 'admin'}
                                onClick={() => { onTabChange('admin'); onClose(); }}
                                fullWidth
                                adminStyle
                            />
                        )}
                        {(isAdmin || hasPermission(user, 'payments_dashboard')) && (
                            <NavButton
                                icon={<CircleDollarSign />}
                                label="Dashboard Pagos"
                                active={activeTab === 'payments_dashboard'}
                                onClick={() => { onTabChange('payments_dashboard'); onClose(); }}
                                fullWidth
                                adminStyle
                            />
                        )}
                        {(isAdmin || hasPermission(user, 'reminders')) && (
                            <NavButton
                                icon={<BellRing />}
                                label="Recordatorios"
                                active={activeTab === 'reminders'}
                                onClick={() => { onTabChange('reminders'); onClose(); }}
                                fullWidth
                                adminStyle
                            />
                        )}

                        <div style={{ marginTop: isAdmin ? '8px' : '24px', padding: '0 12px 12px 12px', fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-gray-400)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                            Ajustes
                        </div>
                        <NavButton
                            icon={<Settings />}
                            label="Configuración"
                            active={activeTab === 'settings'}
                            onClick={() => { onTabChange('settings'); onClose(); }}
                            fullWidth
                        />
                    </nav>

                    {/* Drawer Footer */}
                    <div style={{
                        padding: '20px',
                        borderTop: '1px solid rgba(0,0,0,0.05)',
                        backgroundColor: 'rgba(0,0,0,0.02)'
                    }}>
                        <button
                            onClick={() => { onLogout(); onClose(); }}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px',
                                width: '100%',
                                padding: '14px 16px',
                                borderRadius: '16px',
                                border: 'none',
                                backgroundColor: '#fee2e2',
                                color: '#b91c1c',
                                cursor: 'pointer',
                                fontWeight: 700,
                                fontSize: '0.95rem',
                                transition: 'all 0.3s ease',
                                boxShadow: '0 4px 6px rgba(185, 28, 28, 0.1)'
                            }}
                            onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#fecaca'}
                            onMouseLeave={(e) => e.currentTarget.style.backgroundColor = '#fee2e2'}
                        >
                            <LogOut className="w-5 h-5" />
                            <span>Cerrar Sesión</span>
                        </button>
                    </div>
                </div>
            </>
        );
    }

    // Desktop Rail Style
    return (
        <div style={{
            width: isCollapsed ? '0px' : '72px',
            backgroundColor: 'white',
            borderRight: isCollapsed ? 'none' : '1px solid #e5e7eb',
            display: 'flex',
            transition: 'width 0.3s ease, border-right 0.3s ease',
            flexDirection: 'column',
            alignItems: 'center',
            paddingTop: '24px',
            zIndex: 100,
            position: 'relative',
        }}>
            <div style={{
                opacity: isCollapsed ? 0 : 1,
                visibility: isCollapsed ? 'hidden' : 'visible',
                transition: 'opacity 0.2s ease',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '16px',
                width: '100%',
                height: '100%',
                minHeight: 0,
                overflowY: 'auto',
                overflowX: 'hidden',
                scrollbarWidth: 'thin',
                WebkitOverflowScrolling: 'touch',
                overscrollBehaviorY: 'contain'
            }}>
                {isSuperAdmin && (
                    <NavButton
                        icon={<ArrowLeft />}
                        label="Sedes"
                        active={false}
                        onClick={handleGoToTenants}
                        adminStyle
                    />
                )}
                <NavButton
                    icon={<MessageSquare />}
                    label="Chat"
                    active={activeTab === 'chat'}
                    onClick={() => onTabChange('chat')}
                />
                {hasPermission(user, 'ai') && (
                    <NavButton
                        icon={<Brain />}
                        label="IA"
                        active={activeTab === 'ai'}
                        onClick={() => onTabChange('ai')}
                    />
                )}
                {hasPermission(user, 'dashboard') && (
                    <NavButton
                        icon={<LayoutDashboard />}
                        label="Panel"
                        active={activeTab === 'dashboard'}
                        onClick={() => onTabChange('dashboard')}
                    />
                )}
                {hasPermission(user, 'lizto_reports') && (
                    <NavButton
                        icon={<FileSpreadsheet />}
                        label="Lizto"
                        active={activeTab === 'lizto_reports'}
                        onClick={() => onTabChange('lizto_reports')}
                    />
                )}
                {(hasPermission(user, 'inventory_relevo') || hasPermission(user, 'inventory_bodega')) && (
                    <NavButton
                        icon={<Package />}
                        label="Inventario"
                        active={activeTab === 'inventory'}
                        onClick={() => onTabChange('inventory')}
                    />
                )}
                {hasPermission(user, 'specialists') && (
                    <NavButton
                        icon={<Users />}
                        label="Especialistas"
                        active={activeTab === 'specialists'}
                        onClick={() => onTabChange('specialists')}
                    />
                )}
                {hasPermission(user, 'bulk') && (
                    <NavButton
                        icon={<Send />}
                        label="Masivos"
                        active={false}
                        onClick={() => onTabChange('bulk')}
                    />
                )}
                {isOfficialTenant && hasPermission(user, 'wa_templates') && (
                    <>
                        <NavButton icon={<FileText />} label="Plantillas" active={activeTab === 'wa-templates'} onClick={() => onTabChange('wa-templates')} officialStyle />
                        <NavButton icon={<Megaphone />} label="Masivo" active={activeTab === 'wa-bulk'} onClick={() => onTabChange('wa-bulk')} officialStyle />
                        <NavButton icon={<BarChart3 />} label="Seguim." active={activeTab === 'bulk-tracking'} onClick={() => onTabChange('bulk-tracking')} officialStyle />
                    </>
                )}

                {isAdmin && (
                    <NavButton
                        icon={<ShieldCheck />}
                        label="Admin"
                        active={activeTab === 'admin'}
                        onClick={() => onTabChange('admin')}
                        adminStyle
                    />
                )}
                {(isAdmin || hasPermission(user, 'payments_dashboard')) && (
                    <NavButton
                        icon={<CircleDollarSign />}
                        label="Pagos"
                        active={activeTab === 'payments_dashboard'}
                        onClick={() => onTabChange('payments_dashboard')}
                        adminStyle
                    />
                )}
                {(isAdmin || hasPermission(user, 'reminders')) && (
                    <NavButton
                        icon={<BellRing />}
                        label="Recordatorios"
                        active={activeTab === 'reminders'}
                        onClick={() => onTabChange('reminders')}
                        adminStyle
                    />
                )}

                <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '24px' }}>
                    <NavButton
                        icon={<Settings />}
                        label="Config"
                        active={activeTab === 'settings'}
                        onClick={() => onTabChange('settings')}
                    />
                    <NavButton
                        icon={<LogOut />}
                        label="Salir"
                        active={false}
                        onClick={onLogout}
                    />
                </div>
            </div>
        </div>
    );
};

const NavButton = ({ icon, label, active, onClick, fullWidth, adminStyle, officialStyle }) => {
    const adminActiveColor = '#4f46e5';
    const adminBg = '#ede9fe';
    const officialActiveColor = '#059669';
    const officialBg = '#dcfce7';
    const getColor = () => {
        if (active) return adminStyle ? adminActiveColor : officialStyle ? officialActiveColor : 'var(--color-primary-dark)';
        return 'var(--color-gray-500)';
    };
    const getBg = () => {
        if (active) return adminStyle ? adminBg : officialStyle ? officialBg : 'var(--color-primary-light)';
        return 'transparent';
    };

    return (
        <button
            onClick={onClick}
            title={label}
            style={{
                display: 'flex',
                flexDirection: fullWidth ? 'row' : 'column',
                alignItems: 'center',
                justifyContent: fullWidth ? 'flex-start' : 'center',
                gap: fullWidth ? 'var(--space-3)' : '4px',
                padding: fullWidth ? '12px 16px' : '10px 0',
                width: fullWidth ? '100%' : '56px',
                borderRadius: 'var(--radius-md)',
                border: 'none',
                backgroundColor: getBg(),
                color: getColor(),
                cursor: 'pointer',
                transition: 'all 0.2s',
                fontSize: '0.75rem',
                fontWeight: 500
            }}
            onMouseEnter={(e) => {
                if (!active) {
                    e.currentTarget.style.backgroundColor = adminStyle ? '#f5f3ff' : 'var(--color-gray-100)';
                    e.currentTarget.style.color = adminStyle ? adminActiveColor : 'var(--color-gray-900)';
                }
            }}
            onMouseLeave={(e) => {
                if (!active) {
                    e.currentTarget.style.backgroundColor = 'transparent';
                    e.currentTarget.style.color = 'var(--color-gray-500)';
                }
            }}
        >
            {React.cloneElement(icon, {
                className: fullWidth ? 'w-5 h-5' : 'w-6 h-6',
                strokeWidth: active ? 2.5 : 2
            })}
            {(!fullWidth || label) && <span>{label}</span>}
        </button>
    );
};

export default NavRail;
