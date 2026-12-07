import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import MessageInput from './MessageInput';

jest.mock('../../hooks/useTenant', () => ({ useTenant: () => ({ currentTenant: null }) }));
jest.mock('../../hooks/useQuickReplies', () => ({
    useQuickReplies: () => ({ quickReplies: [], fetchQuickReplies: jest.fn(), deleteQuickReply: jest.fn() })
}));
jest.mock('../QuickReplies/QuickReplyManager', () => () => null);
jest.mock('./WaTemplateSelectorModal', () => () => null);
jest.mock('emoji-picker-react', () => () => null);

function composer() {
    const onSend = jest.fn();
    const view = render(<MessageInput onSend={onSend} />);
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    const type = value => fireEvent.change(input, {
        target: { value, selectionStart: value.length, selectionEnd: value.length }
    });
    return { input, type, onSend, ...view };
}

test('shows a single inline ending and accepts it with Tab without sending', () => {
    const { input, type, container, onSend } = composer();
    type('info');
    expect(container.querySelector('.message-composer-ghost').textContent).toBe('información');
    expect(input.value).toBe('info');
    expect(screen.queryByRole('group', { name: 'Sugerencias de palabras' })).toBeNull();
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('información ');
    expect(onSend).not.toHaveBeenCalled();
});

test('space finishes the typed word and corrects known mistakes without accepting a completion', () => {
    const { input, type } = composer();
    type('grasias');
    type('grasias ');
    expect(input.value).toBe('gracias ');
    type('info');
    type('info ');
    expect(input.value).toBe('info ');
});

test('Enter sends only the typed text, while shortcuts and composition hide the ghost', () => {
    const { input, type, onSend, container } = composer();
    type('info');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('info');
    type('/info');
    expect(container.querySelector('.message-composer-ghost')).toBeNull();
    type('info');
    fireEvent.compositionStart(input);
    expect(container.querySelector('.message-composer-ghost')).toBeNull();
});
