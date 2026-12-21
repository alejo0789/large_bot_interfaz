import fs from 'fs';
import path from 'path';
import nspell from 'nspell';
import { getWordSuggestions, completeWord, correctLastWord, setSpanishSpellchecker } from './wordSuggestions';

test('suggests Spanish completions from two letters, preserving capitalization', () => {
    expect(getWordSuggestions('in', 2).words).toContain('información');
    expect(getWordSuggestions('Info', 4).words).toContain('Información');
    expect(getWordSuggestions('INFO', 4).words).toContain('INFORMACIÓN');
    expect(getWordSuggestions('sab', 3).words).toContain('sábado');
});

test('does not suggest inside words, links, addresses or quick reply shortcuts', () => {
    for (const text of ['h', 'hola ', '/promo', 'https://promo', 'cliente@promo', 'abc123']) {
        expect(getWordSuggestions(text, text.length)).toBeNull();
    }
    expect(getWordSuggestions('información', 4)).toBeNull();
    expect(getWordSuggestions('hola', null)).toBeNull();
});

test('completes only the word before the caret and keeps punctuation and following text', () => {
    const text = 'Hola, gra! ¿Agendamos?';
    const suggestions = getWordSuggestions(text, 9);
    expect(suggestions.words).toContain('gracias');
    expect(completeWord(text, suggestions, 'gracias')).toEqual({
        text: 'Hola, gracias! ¿Agendamos?', cursor: 13
    });
});

test('adds a space at the end without duplicating an existing space', () => {
    expect(completeWord('info', getWordSuggestions('info', 4), 'información')).toEqual({
        text: 'información ', cursor: 12
    });
    expect(completeWord('info adicional', getWordSuggestions('info adicional', 4), 'información').text)
        .toBe('información adicional');
});

test('includes words from quick replies, deduplicates accents and limits suggestions', () => {
    expect(getWordSuggestions('nano', 4, ['nanoplastia', 'nanoplástia']).words).toEqual(['nanoplastia']);
    expect(getWordSuggestions('pro', 3).words.length).toBeLessThanOrEqual(3);
    expect(getWordSuggestions('nanoplastia', 11, ['nanoplastia'])).toBeNull();
});

test('corrects general Spanish typos via nspell dictionary without manual word list', () => {
    const aff = fs.readFileSync(path.join(process.cwd(), 'public/dictionaries/es.aff'));
    const dic = fs.readFileSync(path.join(process.cwd(), 'public/dictionaries/es.dic'));
    const spell = nspell(aff, dic);
    spell.personal('keratina\nlizto\nwhatsapp');
    setSpanishSpellchecker(spell);

    expect(correctLastWord('comunicazión ', 13)).toEqual({ text: 'comunicación ', cursor: 13 });
    expect(correctLastWord('me entiendex ', 13)).toEqual({ text: 'me entiendes ', cursor: 13 });
    expect(correctLastWord('segun ', 6)).toEqual({ text: 'según ', cursor: 6 });
    expect(correctLastWord('podria ', 7)).toEqual({ text: 'podría ', cursor: 7 });
    expect(correctLastWord('keratina ', 9)).toEqual({ text: 'keratina ', cursor: 9 });
    expect(correctLastWord('lizto ', 6)).toEqual({ text: 'lizto ', cursor: 6 });
});

test('corrects known spelling errors only after a delimiter and preserves case and suffix', () => {
    expect(correctLastWord('Grasias ', 8)).toEqual({ text: 'Gracias ', cursor: 8 });
    expect(correctLastWord('bienbenida ', 11)).toEqual({ text: 'bienvenida ', cursor: 11 });
    expect(correctLastWord('me entiendex ', 13)).toEqual({ text: 'me entiendes ', cursor: 13 });
    expect(correctLastWord('Bienbenida ', 11)).toEqual({ text: 'Bienvenida ', cursor: 11 });
    expect(correctLastWord('escelente ', 10)).toEqual({ text: 'excelente ', cursor: 10 });
    expect(correctLastWord('INFORMACION,', 12)).toEqual({ text: 'INFORMACIÓN,', cursor: 12 });
    expect(correctLastWord('porfavor gracias', 9)).toEqual({ text: 'por favor gracias', cursor: 10 });
    for (const text of ['grasias', 'Natalia ', 'ola ', 'https://direccion ', '/informacion ', 'a@informacion ']) {
        expect(correctLastWord(text, text.length).text).toBe(text);
    }
});
