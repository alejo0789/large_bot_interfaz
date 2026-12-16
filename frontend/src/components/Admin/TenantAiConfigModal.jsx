import React, { useState, useEffect } from 'react';
import { Bot, X, Save, Link2, RotateCw, MessageSquare, Cpu, DollarSign, Sparkles } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { API_URL } from '../../utils/api';

const MODEL_OPTIONS = [
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-5-mini'
];

const TenantAiConfigModal = ({ tenant, onClose, showToast }) => {
    const { token } = useAuth();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [linking, setLinking] = useState(false);
    const [serviceOnline, setServiceOnline] = useState(true);
    const [serviceError, setServiceError] = useState(null);
    const [suggestedWebhook, setSuggestedWebhook] = useState('');
    const [currentWebhook, setCurrentWebhook] = useState('');
    const [stats, setStats] = useState({
        messages_today: 0,
        messages_month: 0,
        tokens_in_month: 0,
        tokens_out_month: 0,
        total_tokens_month: 0,
        spent_month_usd: 0,
        monthly_budget_usd: null,
        budget_used_pct: null,
        avg_latency_ms: 0,
        errors_month: 0
    });
    const [form, setForm] = useState({
        enabled: true,
        provider: 'openai',
        chat_model: 'gpt-4.1',
        fallback_model: 'gemini-2.5-flash',
        vision_model: 'gpt-4.1-mini',
        audio_model: 'gemini-2.5-flash',
        temperature: 0.35,
        max_output_tokens: 500,
        monthly_budget_usd: '',
        recovery_mode: false,
        system_prompt: '',
        recovery_prompt: '',
        tools_enabled: {
            promotions: true,
            services: true,
            sede_info: true,
            lizto_availability: false,
            lizto_booking: false
        },
        followup_enabled: false,
        max_followups: 2,
        followup_rules: {}
    });
    const [followupStage, setFollowupStage] = useState('default');

    const loadData = async () => {
        setLoading(true);
        try {
            const res = await fetch(`${API_URL}/api/admin/tenants/${tenant.slug}/ai-config`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error cargando configuración IA');

            setServiceOnline(data.service_online !== false);
            setServiceError(data.service_error || null);
            setSuggestedWebhook(data.suggested_webhook_url || '');
            setCurrentWebhook(data.current_webhook_url || '');
            if (data.stats) setStats(data.stats);
            if (data.config) {
                const c = data.config;
                setForm({
                    enabled: c.enabled !== false,
                    provider: c.provider || 'openai',
                    chat_model: c.chat_model || 'gpt-4.1',
                    fallback_model: c.fallback_model || 'gemini-2.5-flash',
                    vision_model: c.vision_model || 'gpt-4.1-mini',
                    audio_model: c.audio_model || 'gemini-2.5-flash',
                    temperature: c.temperature ?? 0.35,
                    max_output_tokens: c.max_output_tokens ?? 500,
                    monthly_budget_usd: c.monthly_budget_usd !== null && c.monthly_budget_usd !== undefined ? String(c.monthly_budget_usd) : '',
                    recovery_mode: Boolean(c.recovery_mode),
                    system_prompt: c.system_prompt || '',
                    recovery_prompt: c.recovery_prompt || '',
                    tools_enabled: {
                        promotions: true,
                        services: true,
                        sede_info: true,
                        lizto_availability: false,
                        lizto_booking: false,
                        ...(c.tools_enabled || {})
                    },
                    followup_enabled: Boolean(c.followup_enabled),
                    max_followups: c.max_followups ?? 2,
                    followup_rules: c.followup_rules && typeof c.followup_rules === 'object' ? c.followup_rules : {}
                });
            }
        } catch (err) {
            setServiceOnline(false);
            setServiceError(err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadData();
    }, [tenant.slug]); // eslint-disable-line react-hooks/exhaustive-deps

    const handleSave = async () => {
        setSaving(true);
        try {
            const payload = {
                ...form,
                temperature: parseFloat(form.temperature) || 0.35,
                max_output_tokens: parseInt(form.max_output_tokens, 10) || 500,
                max_followups: parseInt(form.max_followups, 10) || 2,
                monthly_budget_usd: form.monthly_budget_usd === '' ? null : parseFloat(form.monthly_budget_usd)
            };
            const res = await fetch(`${API_URL}/api/admin/tenants/${tenant.slug}/ai-config`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error guardando configuración IA');
            showToast(`Configuración IA guardada para ${tenant.name}`);
            await loadData();
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleConnectWebhook = async () => {
        setLinking(true);
        try {
            const res = await fetch(`${API_URL}/api/admin/tenants/${tenant.slug}/ai-webhook`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'No se pudo conectar el webhook');
            setCurrentWebhook(data.webhook_url);
            showToast(`Webhook de ${tenant.name} conectado al Agente IA`);
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            setLinking(false);
        }
    };

    const isConnectedToAi = Boolean(currentWebhook && suggestedWebhook && currentWebhook === suggestedWebhook);
    const budgetVal = form.monthly_budget_usd !== '' ? parseFloat(form.monthly_budget_usd) : stats.monthly_budget_usd;
    const budgetPct = budgetVal && budgetVal > 0 ? Math.min(100, Math.round((stats.spent_month_usd / budgetVal) * 100)) : null;
    const budgetColor = budgetPct === null ? '#6366f1' : budgetPct >= 90 ? '#dc2626' : budgetPct >= 70 ? '#d97706' : '#16a34a';

    const lbl = { display: 'block', fontSize: '12px', fontWeight: 600, color: '#374151', marginBottom: '4px' };
    const inp = { width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #d1d5db', fontSize: '13px', boxSizing: 'border-box' };

    return (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
            <div style={{ background: 'white', borderRadius: '14px', width: '100%', maxWidth: '820px', maxHeight: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(0,0,0,0.25)', overflow: 'hidden' }}>
                {/* Header */}
                <div style={{ padding: '16px 20px', borderBottom: '1px solid #e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f8fafc' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#ede9fe', color: '#6d28d9', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <Bot size={20} />
                        </div>
                        <div>
                            <div style={{ fontWeight: 700, fontSize: '16px', color: '#111827' }}>Agente IA · {tenant.name}</div>
                            <div style={{ fontSize: '12px', color: '#6b7280' }}>Sede: <code>{tenant.slug}</code> · Modelos, prompts, tokens y presupuesto</div>
                        </div>
                    </div>
                    <button onClick={onClose} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#6b7280', padding: '4px' }}>
                        <X size={20} />
                    </button>
                </div>

                {/* Body */}
                <div style={{ padding: '18px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {loading ? (
                        <div style={{ padding: '40px', textAlign: 'center', color: '#6b7280' }}>
                            <RotateCw size={24} style={{ animation: 'spin 1s linear infinite', margin: '0 auto 8px' }} />
                            <div>Cargando métricas y configuración IA...</div>
                        </div>
                    ) : (
                        <>
                            {!serviceOnline && (
                                <div style={{ padding: '10px 12px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '12px' }}>
                                    ⚠️ No se pudo conectar con <code>AI_AGENT_SERVICE_URL</code> ({serviceError || 'sin respuesta'}). Verifica que el microservicio esté desplegado y las variables configuradas.
                                </div>
                            )}

                            {/* Métricas del mes */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px' }}>
                                <div style={{ padding: '12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                                        <MessageSquare size={13} /> Mensajes contestados
                                    </div>
                                    <div style={{ fontSize: '22px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                                        {stats.messages_month.toLocaleString()}
                                    </div>
                                    <div style={{ fontSize: '11px', color: '#64748b' }}>
                                        Hoy: <strong>{stats.messages_today}</strong> · Latencia: <strong>{stats.avg_latency_ms} ms</strong>
                                    </div>
                                </div>

                                <div style={{ padding: '12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                                        <Cpu size={13} /> Tokens este mes
                                    </div>
                                    <div style={{ fontSize: '22px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                                        {stats.total_tokens_month.toLocaleString()}
                                    </div>
                                    <div style={{ fontSize: '11px', color: '#64748b' }}>
                                        In: {stats.tokens_in_month.toLocaleString()} · Out: {stats.tokens_out_month.toLocaleString()}
                                    </div>
                                </div>

                                <div style={{ padding: '12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                                        <DollarSign size={13} /> Presupuesto mensual
                                    </div>
                                    <div style={{ fontSize: '22px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                                        ${Number(stats.spent_month_usd || 0).toFixed(3)} <span style={{ fontSize: '12px', fontWeight: 500, color: '#64748b' }}>USD</span>
                                    </div>
                                    <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '4px' }}>
                                        {budgetVal ? `Límite: $${Number(budgetVal).toFixed(2)} (${budgetPct}%)` : 'Sin límite definido'}
                                    </div>
                                    {budgetPct !== null && (
                                        <div style={{ height: '6px', borderRadius: '999px', background: '#e2e8f0', overflow: 'hidden' }}>
                                            <div style={{ width: `${budgetPct}%`, height: '100%', background: budgetColor }} />
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Conexión de webhook */}
                            <div style={{ padding: '12px', borderRadius: '10px', background: isConnectedToAi ? '#f0fdf4' : '#fffbeb', border: `1px solid ${isConnectedToAi ? '#bbf7d0' : '#fde68a'}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                                <div style={{ fontSize: '12px', color: '#1f2937', flex: 1, minWidth: '220px' }}>
                                    <div style={{ fontWeight: 700 }}>
                                        {isConnectedToAi ? '✅ Sede conectada al Agente IA propio' : '🔗 Webhook actual de la sede'}
                                    </div>
                                    <div style={{ fontFamily: 'monospace', fontSize: '11px', color: '#4b5563', wordBreak: 'break-all', marginTop: '2px' }}>
                                        {currentWebhook || 'Sin webhook configurado'}
                                    </div>
                                </div>
                                {!isConnectedToAi && (
                                    <button
                                        onClick={handleConnectWebhook}
                                        disabled={linking}
                                        style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '7px 12px', borderRadius: '8px', border: 'none', background: '#6d28d9', color: 'white', cursor: 'pointer', fontSize: '12px', fontWeight: 600 }}
                                    >
                                        <Link2 size={14} /> {linking ? 'Conectando...' : 'Apuntar sede a este Agente IA'}
                                    </button>
                                )}
                            </div>

                            {/* Toggles principales */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e5e7eb', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={form.enabled} onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} />
                                    <div>
                                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Agente IA activo</div>
                                        <div style={{ fontSize: '11px', color: '#6b7280' }}>Responder mensajes automáticamente</div>
                                    </div>
                                </label>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${form.recovery_mode ? '#a78bfa' : '#e5e7eb'}`, background: form.recovery_mode ? '#f5f3ff' : 'white', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={form.recovery_mode} onChange={e => setForm(f => ({ ...f, recovery_mode: e.target.checked }))} />
                                    <div>
                                        <div style={{ fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Sparkles size={13} color="#7c3aed" /> Modo Recuperación
                                        </div>
                                        <div style={{ fontSize: '11px', color: '#6b7280' }}>
                                            {form.recovery_mode ? 'Activo: ofrece hidratación de cortesía' : 'Desactivado: agendamiento normal'}
                                        </div>
                                    </div>
                                </label>
                            </div>

                            {/* Modelos y presupuesto */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px' }}>
                                <div>
                                    <label style={lbl}>Modelo principal</label>
                                    <input list="ai-models-list" style={inp} value={form.chat_model} onChange={e => setForm(f => ({ ...f, chat_model: e.target.value }))} />
                                    <datalist id="ai-models-list">
                                        {MODEL_OPTIONS.map(m => <option key={m} value={m} />)}
                                    </datalist>
                                </div>
                                <div>
                                    <label style={lbl}>Modelo respaldo (Gemini)</label>
                                    <input style={inp} value={form.fallback_model} onChange={e => setForm(f => ({ ...f, fallback_model: e.target.value }))} />
                                </div>
                                <div>
                                    <label style={lbl}>Temperatura (0 - 1)</label>
                                    <input type="number" step="0.05" min="0" max="1" style={inp} value={form.temperature} onChange={e => setForm(f => ({ ...f, temperature: e.target.value }))} />
                                </div>
                                <div>
                                    <label style={lbl}>Presupuesto mes (USD)</label>
                                    <input type="number" step="0.5" min="0" placeholder="Sin límite" style={inp} value={form.monthly_budget_usd} onChange={e => setForm(f => ({ ...f, monthly_budget_usd: e.target.value }))} />
                                </div>
                            </div>

                            {/* Prompts */}
                            <div>
                                <label style={lbl}>Prompt Principal (Agendamiento Normal)</label>
                                <textarea rows={6} style={{ ...inp, fontFamily: 'monospace', fontSize: '12px' }} value={form.system_prompt} onChange={e => setForm(f => ({ ...f, system_prompt: e.target.value }))} />
                            </div>
                            <div>
                                <label style={lbl}>Prompt Adicional de Recuperación (solo cuando Modo Recuperación está activo)</label>
                                <textarea rows={4} style={{ ...inp, fontFamily: 'monospace', fontSize: '12px' }} value={form.recovery_prompt} onChange={e => setForm(f => ({ ...f, recovery_prompt: e.target.value }))} />
                            </div>

                            {/* Herramientas y Follow-ups */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
                                <div style={{ padding: '10px 12px', borderRadius: '8px', border: '1px solid #e5e7eb' }}>
                                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#374151', marginBottom: '8px' }}>Herramientas habilitadas</div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '12px' }}>
                                        {[
                                            ['promotions', 'Promociones'],
                                            ['services', 'Servicios'],
                                            ['sede_info', 'Info Sede'],
                                            ['lizto_availability', 'Lizto Disponibilidad'],
                                            ['lizto_booking', 'Lizto Agendar']
                                        ].map(([k, label]) => (
                                            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean(form.tools_enabled?.[k])}
                                                    onChange={e => setForm(f => ({
                                                        ...f,
                                                        tools_enabled: { ...f.tools_enabled, [k]: e.target.checked }
                                                    }))}
                                                />
                                                {label}
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                <div style={{ padding: '10px 12px', borderRadius: '8px', border: '1px solid #e5e7eb' }}>
                                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#374151', marginBottom: '8px' }}>Seguimiento automático (Follow-up)</div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '12px', flexWrap: 'wrap' }}>
                                        <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                                            <input type="checkbox" checked={form.followup_enabled} onChange={e => setForm(f => ({ ...f, followup_enabled: e.target.checked }))} />
                                            Activar seguimiento
                                        </label>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <span>Máx. intentos:</span>
                                            <input type="number" min="1" max="5" style={{ ...inp, width: '60px', padding: '4px 6px' }} value={form.max_followups} onChange={e => setForm(f => ({ ...f, max_followups: e.target.value }))} />
                                        </div>
                                    </div>
                                    {form.followup_enabled && (
                                        <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #f1f5f9', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
                                                <span style={{ fontWeight: 600, color: '#475569' }}>Etapa:</span>
                                                <select
                                                    style={{ ...inp, width: 'auto', padding: '4px 8px', fontSize: '12px' }}
                                                    value={followupStage}
                                                    onChange={e => setFollowupStage(e.target.value)}
                                                >
                                                    <option value="default">General (todas las etapas abiertas)</option>
                                                    <option value="eligiendo_fecha">Eligiendo fecha/hora</option>
                                                    <option value="esperando_abono">Esperando abono</option>
                                                    <option value="esperando_datos">Esperando datos</option>
                                                    <option value="indagando">Indagando</option>
                                                </select>
                                            </div>
                                            {Array.from({ length: Math.max(1, Math.min(5, parseInt(form.max_followups, 10) || 2)) }).map((_, idx) => {
                                                const rulesArr = Array.isArray(form.followup_rules?.[followupStage]) ? form.followup_rules[followupStage] : [];
                                                const item = rulesArr[idx] || { delay_minutes: idx === 0 ? 30 : 180, message: '' };
                                                const updateRule = (patch) => {
                                                    setForm(f => {
                                                        const prevRules = { ...(f.followup_rules || {}) };
                                                        const arr = Array.isArray(prevRules[followupStage]) ? [...prevRules[followupStage]] : [];
                                                        while (arr.length <= idx) arr.push({ delay_minutes: 30, message: '' });
                                                        arr[idx] = { ...arr[idx], ...patch };
                                                        prevRules[followupStage] = arr;
                                                        return { ...f, followup_rules: prevRules };
                                                    });
                                                };
                                                return (
                                                    <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '4px', padding: '8px', borderRadius: '6px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px' }}>
                                                            <strong>Intento {idx + 1} · Esperar</strong>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                style={{ ...inp, width: '70px', padding: '3px 6px', fontSize: '12px' }}
                                                                value={item.delay_minutes ?? 30}
                                                                onChange={e => updateRule({ delay_minutes: parseInt(e.target.value, 10) || 1 })}
                                                            />
                                                            <span>minutos sin respuesta</span>
                                                        </div>
                                                        <input
                                                            type="text"
                                                            placeholder="Opcional: déjalo vacío para que la IA redacte el seguimiento según la conversación"
                                                            style={{ ...inp, padding: '5px 8px', fontSize: '12px' }}
                                                            value={item.message || ''}
                                                            onChange={e => updateRule({ message: e.target.value })}
                                                        />
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {/* Footer */}
                <div style={{ padding: '12px 20px', borderTop: '1px solid #e5e7eb', display: 'flex', justifyContent: 'flex-end', gap: '10px', background: '#f8fafc' }}>
                    <button onClick={onClose} style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: 'white', cursor: 'pointer', fontSize: '13px', fontWeight: 600 }}>
                        Cerrar
                    </button>
                    <button onClick={handleSave} disabled={saving || loading} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 16px', borderRadius: '8px', border: 'none', background: '#4f46e5', color: 'white', cursor: 'pointer', fontSize: '13px', fontWeight: 600 }}>
                        <Save size={14} /> {saving ? 'Guardando...' : 'Guardar configuración IA'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default TenantAiConfigModal;
