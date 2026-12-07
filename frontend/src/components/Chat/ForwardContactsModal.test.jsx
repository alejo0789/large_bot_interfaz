import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ForwardContactsModal from './ForwardContactsModal';
import { apiFetch } from '../../utils/api';

jest.mock('../../utils/api', () => ({ apiFetch: jest.fn() }));
jest.mock('../../hooks/useTenant', () => ({ useTenant: () => ({ currentTenant: { slug: 'cali' } }) }));

const contact = (name, phone) => ({ contact: { name, phone } });
const response = (data, hasNext = false) => ({ ok: true, json: async () => ({ data, pagination: { hasNext } }) });
const alice = contact('Alicia', '+57111');
const bea = contact('Beatriz', '+57222');

function modal() {
    const props = { isOpen: true, onClose: jest.fn(), onSend: jest.fn().mockResolvedValue(), messagesToForward: [{ text: 'Hola' }] };
    return { props, ...render(<ForwardContactsModal {...props} conversations={[alice]} />) };
}

beforeEach(() => jest.clearAllMocks());

test('searches the backend independently of contacts loaded or filtered in the sidebar', async () => {
    apiFetch.mockImplementation(async url => response(url.includes('search=Beatriz') ? [bea] : [alice]));
    modal();
    await screen.findByRole('checkbox', { name: 'Alicia +57111' });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Beatriz' } });
    await screen.findByRole('checkbox', { name: 'Beatriz +57222' });
    const [url] = apiFetch.mock.calls.at(-1);
    expect(url).toContain('search=Beatriz');
    expect(url).not.toMatch(/tagId|unreadOnly|channel|startDate/);
});

test('loads more pages, deduplicates contacts and retains selection across a search', async () => {
    apiFetch.mockImplementation(async url => url.includes('page=2') ? response([alice, bea])
        : url.includes('search=Beatriz') ? response([bea]) : response([alice], true));
    const { props } = modal();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Alicia +57111' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más contactos' }));
    await screen.findByRole('checkbox', { name: 'Beatriz +57222' });
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Beatriz' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Beatriz +57222' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Reenviar' })));
    await waitFor(() => expect(props.onSend).toHaveBeenCalledWith(['+57111', '+57222'], props.messagesToForward));
});

test('ignores a slow response from an older search', async () => {
    let resolveOld;
    apiFetch.mockImplementation(url => {
        if (url.includes('search=viejo')) return new Promise(resolve => { resolveOld = resolve; });
        return Promise.resolve(response(url.includes('search=nuevo') ? [bea] : [alice]));
    });
    modal();
    await screen.findByRole('checkbox', { name: 'Alicia +57111' });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'viejo' } });
    await waitFor(() => expect(resolveOld).toBeDefined());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'nuevo' } });
    await screen.findByRole('checkbox', { name: 'Beatriz +57222' });
    await act(async () => resolveOld(response([alice])));
    expect(screen.queryByRole('checkbox', { name: 'Alicia +57111' })).toBeNull();
});

test('shows a retry action on errors and resets recipients when reopened', async () => {
    apiFetch.mockResolvedValueOnce({ ok: false }).mockResolvedValue(response([alice]));
    const { props, rerender } = modal();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Alicia +57111' }));
    expect(screen.getByText('1 seleccionado')).toBeTruthy();
    rerender(<ForwardContactsModal {...props} isOpen={false} />);
    rerender(<ForwardContactsModal {...props} isOpen />);
    const row = await screen.findByRole('checkbox', { name: 'Alicia +57111' });
    expect(row.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('0 seleccionados')).toBeTruthy();
});
