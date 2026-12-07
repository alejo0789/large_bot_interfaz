// Local vocabulary: no draft messages are sent to an external service.
const vocabulary = `hola buenas buenos días tardes noches gracias bienvenida bienvenido
claro perfecto excelente listo disponible disponibles disponibilidad información
precio precios promoción promociones descuento descuentos servicio servicios
tratamiento tratamientos alisado alisados cabello cabellos cabellito cabellitos
cabellera cintura abundante largo larga liso lisa afro rapunzel keratina hidratación
reserva reservar reservado reservada reservación agenda agendar agendada cita citas
horario horarios dirección ubicación sede sedes mañana tarde temprano sábado domingo
lunes martes miércoles jueves viernes diciembre enero febrero marzo abril mayo junio
julio agosto septiembre octubre noviembre semana semanas tiempo duración aproximadamente
confirmar confirmación confirmado confirmada comprobante abono abonar anticipo saldo
pago pagos pagar transferencia efectivo tarjeta cuenta número nombre teléfono contacto
envío enviar enviado enviamos compartir comparto escribir escríbenos atender atención
asesora asesor cliente clientes proceso procedimiento resultado resultados producto
productos cuidado cuidados recomendación recomendaciones garantía calidad especial
especiales incluye incluido domicilio ciudad Bogotá Cali Villavicencio Medellín
necesitas necesitas podemos puedes tenemos contamos quieres deseas gustaría ayudarte
ayudar favor también después antes cuando cuánto cómo dónde estamos esperamos
recuerda recordar cuéntame consulta consultar respuesta responder mensaje mensajes
foto fotos imagen imágenes longitud volumen valoración evaluación aplicación
alisarte realizar realizamos separar separa cupo cupos nacional efectivo bienvenida
usted ustedes contigo conmigo tuyo tuya nuestro nuestra nuestras nuestros
hermosa hermosa bella belleza beneficio beneficios experiencia equipo oportunidad
conocer visitar visitarnos recibir recibimos recibes verificar revisamos revisar
explicar explicamos mantener mantenimiento lavar lavado champú acondicionador
incluido adicional adicionales vigente vigencia válido válida detalles detalle
total completo completa sesión sesiones próxima próximo nuevamente saludos`.split(/\s+/);

const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Only known misspellings are replaced automatically, so names and unfamiliar
// words are not guessed from a small business vocabulary.
const corrections = {
    grasias: 'gracias', graciass: 'gracias', grcias: 'gracias',
    holaa: 'hola', porfavor: 'por favor',
    nesecito: 'necesito', nesecita: 'necesita', nesecitas: 'necesitas',
    nesecitamos: 'necesitamos', nesesito: 'necesito',
    infromacion: 'información', informacion: 'información', informasion: 'información',
    ubicasion: 'ubicación', ubicacion: 'ubicación', direcion: 'dirección', direccion: 'dirección',
    promocion: 'promoción', promosiones: 'promociones', promosion: 'promoción',
    confirmacion: 'confirmación', atencion: 'atención', telefono: 'teléfono',
    sabado: 'sábado', miercoles: 'miércoles', dias: 'días',
    tambien: 'también', despues: 'después', resivir: 'recibir', resivido: 'recibido',
    enviame: 'envíame', escribeme: 'escríbeme', escribenos: 'escríbenos',
    cabeyo: 'cabello', cavello: 'cabello', disponivilidad: 'disponibilidad',
    disponivle: 'disponible', presio: 'precio', presios: 'precios',
    agendasion: 'agendación', garntia: 'garantía', garantia: 'garantía'
};

export function correctLastWord(text, cursor) {
    if (!Number.isInteger(cursor) || cursor <= 0 || cursor > text.length) return { text, cursor };
    const match = text.slice(0, cursor).match(/(?:^|[\s¿¡(])([\p{L}]+)([\s.,!?;:])$/u);
    if (!match) return { text, cursor };
    const original = match[1];
    let replacement = corrections[original.toLowerCase()];
    if (!replacement) return { text, cursor };
    if (original === original.toUpperCase()) replacement = replacement.toUpperCase();
    else if (original[0] === original[0].toUpperCase()) replacement = replacement[0].toUpperCase() + replacement.slice(1);
    const start = cursor - match[2].length - original.length;
    return {
        text: text.slice(0, start) + replacement + text.slice(start + original.length),
        cursor: cursor + replacement.length - original.length
    };
}

export function getWordSuggestions(text, cursor, extraWords = []) {
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > text.length) return null;
    // Complete whole words only; leave URLs, emails, shortcuts and selections alone.
    if (/[\p{L}\p{N}_]/u.test(text[cursor] || '')) return null;
    const match = text.slice(0, cursor).match(/(?:^|[\s¿¡(])([\p{L}]{2,})$/u);
    if (!match) return null;
    const prefix = match[1];
    const key = normalize(prefix);
    const seen = new Set();
    const words = [];
    for (const candidate of [...vocabulary, ...extraWords]) {
        if (!/^[\p{L}]{3,}$/u.test(candidate)) continue;
        const normalized = normalize(candidate);
        if (normalized.length <= key.length || !normalized.startsWith(key) || seen.has(normalized)) continue;
        seen.add(normalized);
        const word = prefix === prefix.toUpperCase() ? candidate.toUpperCase()
            : prefix[0] === prefix[0].toUpperCase() ? candidate[0].toUpperCase() + candidate.slice(1)
                : candidate.toLowerCase();
        words.push(word);
        if (words.length === 3) break;
    }
    return words.length ? { start: cursor - prefix.length, end: cursor, words } : null;
}

export function completeWord(text, suggestion, word) {
    const suffix = text.slice(suggestion.end);
    const replacement = word + (suffix ? '' : ' ');
    return {
        text: text.slice(0, suggestion.start) + replacement + suffix,
        cursor: suggestion.start + replacement.length
    };
}
