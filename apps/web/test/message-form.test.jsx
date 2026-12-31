import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import MessageForm from '../src/components/MessageForm.jsx';

afterEach(() => vi.unstubAllGlobals());

it.each(['contact', 'feedback'])('preserves the %s draft on failure and requires confirmed delivery', async kind => {
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ success: false }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ success: false }))
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal('fetch', send);
  const { container, findByRole } = render(<MessageForm kind={kind} />);
  const field = name => container.querySelector('#' + kind + '-' + name);
  fireEvent.change(field('name'), { target: { value: ' Alex ' } });
  fireEvent.change(field('message'), { target: { value: ' Hello ' } });
  const form = container.querySelector('form');
  fireEvent.submit(form);
  expect((await findByRole('alert')).textContent).toContain('Too many submissions');
  expect(field('message').value).toBe(' Hello ');
  fireEvent.submit(form);
  expect((await findByRole('alert')).textContent).toContain('could not be delivered');
  fireEvent.submit(form);
  await findByRole('status');
  expect(JSON.parse(send.mock.calls[2][1].body)).toEqual({ name: 'Alex', email: '', message: 'Hello' });
});
