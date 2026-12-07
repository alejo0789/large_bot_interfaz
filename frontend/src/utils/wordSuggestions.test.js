import { getWordSuggestions, completeWord, correctLastWord } from './wordSuggestions';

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

test('corrects known spelling errors only after a delimiter and preserves case and suffix', () => {
    expect(correctLastWord('Grasias ', 8)).toEqual({ text: 'Gracias ', cursor: 8 });
    expect(correctLastWord('INFORMACION,', 12)).toEqual({ text: 'INFORMACIÓN,', cursor: 12 });
    expect(correctLastWord('porfavor gracias', 9)).toEqual({ text: 'por favor gracias', cursor: 10 });
    for (const text of ['grasias', 'Natalia ', 'ola ', 'https://direccion ', '/informacion ', 'a@informacion ']) {
        expect(correctLastWord(text, text.length).text).toBe(text);
    }
});
