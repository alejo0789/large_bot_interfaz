import nspell from 'nspell';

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
total completo completa sesión sesiones próxima próximo nuevamente saludos
entiendes entiendo entiende entendemos avísame disculpa perdón quedo queda quedas
hacer hace hacemos puedo puede pueden tengo tiene tienen quiero quiere quieren
estoy estás está están vamos mando envías envía llega llegar salir espero
espérame momento minutos horas hoy ayer noche seguro segura genial vale`.split(/\s+/);

const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Only known misspellings are replaced automatically, so names and unfamiliar
// words are not guessed from a small business vocabulary.
const corrections = {
    grasias: 'gracias', graciass: 'gracias', grcias: 'gracias',
    holaa: 'hola', porfavor: 'por favor',
    bienbenida: 'bienvenida', bienbenido: 'bienvenido', vienvenida: 'bienvenida', vienvenido: 'bienvenido',
    nesecito: 'necesito', nesecita: 'necesita', nesecitas: 'necesitas',
    nesecitamos: 'necesitamos', nesesito: 'necesito', nesesitas: 'necesitas',
    infromacion: 'información', informacion: 'información', informasion: 'información',
    ubicasion: 'ubicación', ubicacion: 'ubicación', direcion: 'dirección', direccion: 'dirección', dirrecion: 'dirección',
    promocion: 'promoción', promosiones: 'promociones', promosion: 'promoción',
    confirmacion: 'confirmación', reservacion: 'reservación',
    atencion: 'atención', telefono: 'teléfono',
    sabado: 'sábado', miercoles: 'miércoles', dias: 'días', manana: 'mañana',
    tambien: 'también', despues: 'después', resivir: 'recibir', resivido: 'recibido',
    enviame: 'envíame', escribeme: 'escríbeme', escribenos: 'escríbenos',
    cabeyo: 'cabello', cavello: 'cabello', disponivilidad: 'disponibilidad',
    disponivle: 'disponible', presio: 'precio', presios: 'precios',
    alizado: 'alisado', alizados: 'alisados',
    hidratacion: 'hidratación', valoracion: 'valoración', aplicacion: 'aplicación',
    sesion: 'sesión', proxima: 'próxima', proximo: 'próximo',
    valido: 'válido', valida: 'válida',
    agendasion: 'agendación', garntia: 'garantía', garantia: 'garantía',
    escelente: 'excelente', exelente: 'excelente'
};

const vocabSet = new Set(vocabulary.map(normalize));
const vocabByNorm = new Map();
for (const word of vocabulary) {
    const n = normalize(word);
    if (!vocabByNorm.has(n)) vocabByNorm.set(n, word);
}

function editDistance1(a, b) {
    if (Math.abs(a.length - b.length) > 1) return 2;
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            i++;
            j++;
        } else {
            if (++edits > 1) return 2;
            if (a.length > b.length) i++;
            else if (b.length > a.length) j++;
            else {
                i++;
                j++;
            }
        }
    }
    if (i < a.length || j < b.length) edits++;
    return edits;
}

function findUniqueVocabTypo(original) {
    if (original !== original.toLowerCase() || original.length < 6) return null;
    const norm = normalize(original);
    if (vocabSet.has(norm)) return null;
    let sameLenMatch = null;
    let sameLenAmbiguous = false;
    let anyMatch = null;
    let anyAmbiguous = false;
    for (const [normCand, rawCand] of vocabByNorm.entries()) {
        if (editDistance1(norm, normCand) === 1) {
            if (normCand.length === norm.length) {
                if (sameLenMatch && sameLenMatch !== rawCand) sameLenAmbiguous = true;
                else sameLenMatch = rawCand;
            }
            if (anyMatch && anyMatch !== rawCand) anyAmbiguous = true;
            else anyMatch = rawCand;
        }
    }
    if (sameLenMatch && !sameLenAmbiguous) return sameLenMatch;
    return !anyAmbiguous ? anyMatch : null;
}

const personalBusinessWords = [
    'keratina', 'lizto', 'whatsapp', 'instagram', 'tiktok', 'facebook',
    'nanoplastia', 'botox', 'termoprotector', 'ambrosia', 'amatista',
    'rapunzel', 'macadamia', 'alisadora', 'alisador', 'nequi', 'daviplata',
    'bancolombia', 'chipichape', 'villavicencio', 'bucaramanga', 'medellin',
    'bogota', 'cartagena', 'cali'
];

let spanishSpell = null;
let spellLoadPromise = null;

function createConfiguredSpell(aff, dic) {
    const spell = nspell(aff, dic);
    const personalLines = [
        ...vocabulary.filter((w) => /^[\p{L}]{3,}$/u.test(w)),
        ...personalBusinessWords
    ].join('\n');
    spell.personal(personalLines);
    return spell;
}

export function setSpanishSpellchecker(instance) {
    spanishSpell = instance;
}

export function initSpanishSpellchecker() {
    if (spanishSpell) return Promise.resolve(spanishSpell);
    if (spellLoadPromise) return spellLoadPromise;
    if (typeof fetch !== 'function') return Promise.resolve(null);

    spellLoadPromise = Promise.all([
        fetch('/dictionaries/es.aff').then((r) => (r.ok ? r.text() : null)),
        fetch('/dictionaries/es.dic').then((r) => (r.ok ? r.text() : null))
    ])
        .then(([aff, dic]) => {
            if (!aff || !dic) return null;
            spanishSpell = createConfiguredSpell(aff, dic);
            return spanishSpell;
        })
        .catch(() => null);

    return spellLoadPromise;
}

const QWERTY_NEIGHBORS = {
    q: 'wa', w: 'qeas', e: 'wsdr', r: 'edft', t: 'rfgy', y: 'tghu', u: 'yhji', i: 'ujko', o: 'iklp', p: 'ol',
    a: 'qwsz', s: 'wedxza', d: 'erfcxs', f: 'rtgvcd', g: 'tyhbvf', h: 'yujnbg', j: 'uikmnh', k: 'iolmj', l: 'opk',
    z: 'asx', x: 'zsdc', c: 'xdfv', v: 'cfgb', b: 'vghn', n: 'bhjm', m: 'njk'
};

function isQwertyNeighbor(a, b) {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    return Boolean(QWERTY_NEIGHBORS[la]?.includes(lb));
}

const PHONETIC_PAIRS = new Set([
    'bv', 'vb', 'cs', 'sc', 'cz', 'zc', 'sz', 'zs', 'gj', 'jg', 'iy', 'yi', 'kq', 'qk', 'kc', 'ck'
]);

function isPhoneticPair(a, b) {
    return PHONETIC_PAIRS.has(a.toLowerCase() + b.toLowerCase());
}

function findNspellTypo(original) {
    if (!spanishSpell) return null;
    if (original !== original.toLowerCase() || original.length < 5) return null;
    if (spanishSpell.correct(original)) return null;

    const suggestions = spanishSpell.suggest(original);
    if (!Array.isArray(suggestions) || suggestions.length === 0) return null;

    const normOrig = normalize(original);

    // 1. Highest confidence: exact same letters, only missing/wrong accent (e.g., "segun" -> "según", "podria" -> "podría")
    const accentMatch = suggestions.find((cand) => cand && !/\s/.test(cand) && normalize(cand) === normOrig);
    if (accentMatch) return accentMatch;

    // 2. For letter-changing typos, require >= 6 chars and a high-confidence match
    //    (Spanish phonetic swap like b/v, s/c/z, QWERTY adjacent key, or unique single suggestion).
    if (original.length < 6 && suggestions.length > 1) return null;

    const dist1Cands = suggestions.filter(
        (cand) => cand && !/\s/.test(cand) && editDistance1(normOrig, normalize(cand)) === 1
    );
    if (dist1Cands.length === 0) return null;

    let best = null;
    let bestRank = 0;

    for (const cand of dist1Cands) {
        const normCand = normalize(cand);
        let rank = 0;

        if (normCand.length === normOrig.length) {
            for (let i = 0; i < normOrig.length; i++) {
                if (normOrig[i] !== normCand[i]) {
                    if (isPhoneticPair(normOrig[i], normCand[i])) rank = Math.max(rank, 50);
                    else if (isQwertyNeighbor(normOrig[i], normCand[i])) rank = Math.max(rank, 40);
                    break;
                }
            }
        } else if (dist1Cands.length === 1 && suggestions.length === 1) {
            // Only 1 unambiguous suggestion (e.g. missing/extra letter in a long word)
            rank = 30;
        }

        if (rank > bestRank) {
            bestRank = rank;
            best = cand;
        }
    }

    return bestRank >= 30 ? best : null;
}

export function correctLastWord(text, cursor) {
    if (!Number.isInteger(cursor) || cursor <= 0 || cursor > text.length) return { text, cursor };
    const match = text.slice(0, cursor).match(/(?:^|[\s¿¡(])([\p{L}]+)([\s.,!?;:])$/u);
    if (!match) return { text, cursor };
    const original = match[1];
    let replacement = corrections[original.toLowerCase()]
        || findUniqueVocabTypo(original)
        || findNspellTypo(original);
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
