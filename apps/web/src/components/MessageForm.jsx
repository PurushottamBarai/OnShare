import { APP_CONFIG } from '../config.js';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const limits = { name: 100, email: 120, message: 2000 };
const contactKeys = {
  yourName: 'nameLabel', yourNamePlaceholder: 'namePlaceholder',
  yourEmail: 'emailLabel', yourEmailPlaceholder: 'emailPlaceholder',
  yourMessage: 'messageLabel', yourMessagePlaceholder: 'messagePlaceholder',
};

export default function MessageForm({ kind }) {
  const { t } = useTranslation();
  const label = key => t(kind + 'Page.' + (kind === 'contact' ? contactKeys[key] || key : key));
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const request = useRef(null);
  const loading = status === 'sending';
  const valid = name.trim() && message.trim() && message.length <= limits.message;

  useEffect(() => () => request.current?.abort(), []);

  const handleSubmit = async event => {
    event.preventDefault();
    if (!valid || request.current) return;

    const controller = new AbortController();
    request.current = controller;
    setStatus('sending');
    const timeout = setTimeout(() => controller.abort(), APP_CONFIG.ui.messageTimeoutMs);
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ name: name.trim(), email: email.trim(), message: message.trim() }),
      });
      if (!response.ok || !(await response.json()).success) {
        setErrorMessage(response.status === 429
          ? t('feedbackPage.rateLimit', 'Too many submissions. Please try again later.')
          : t('feedbackPage.deliveryError', 'Your message could not be delivered. Please try again later.'));
        setStatus('error');
        return;
      }
      setStatus('success');
      setName('');
      setEmail('');
      setMessage('');
    } catch {
      setErrorMessage(label('networkError'));
      setStatus('error');
    } finally {
      clearTimeout(timeout);
      request.current = null;
    }
  };

  return status === 'success' ? (
    <div role="status" className="bg-bg-surface border border-border-subtle rounded-xl p-8 text-center animate-fade-in shadow-sm">
      <div className="w-14 h-14 mx-auto mb-4 bg-status-success/20 rounded-full flex items-center justify-center text-status-success">
        <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <h2 className="text-2xl font-bold text-text-primary mb-2">
        {label('successTitle')}
      </h2>
      <p className="text-text-secondary text-sm mb-6">
        {label('successDesc')}
      </p>
      <button
        type="button"
        onClick={() => setStatus(null)}
        className="px-6 py-2.5 rounded-button bg-bg-elevated border border-border-subtle text-text-primary font-medium text-sm hover:border-accent-primary transition-colors cursor-pointer shadow-sm"
      >
        {label('sendAnother')}
      </button>
    </div>
  ) : (
    <div className="bg-bg-surface border border-border-subtle rounded-xl p-6 sm:p-8 shadow-sm">
      <form onSubmit={handleSubmit} className="flex flex-col gap-5">
        {status === 'error' && (
          <div role="alert" className="flex items-start gap-3 p-3.5 bg-status-error/10 border border-status-error/20 rounded-lg text-status-error text-sm">
            <svg className="w-5 h-5 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>{errorMessage}</span>
          </div>
        )}

        <div>
          <label
            htmlFor={kind + '-name'}
            className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-2"
          >
            {label('yourName')}
          </label>
          <input
            id={kind + '-name'}
            type="text"
            required
            maxLength={limits.name}
            placeholder={label('yourNamePlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={loading}
            className="w-full px-4 py-3 bg-bg-elevated text-text-primary rounded-button border border-border-subtle focus:outline-none focus:border-accent-primary text-sm"
          />
        </div>

        <div>
          <label
            htmlFor={kind + '-email'}
            className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-2"
          >
            {label('yourEmail')}
          </label>
          <input
            id={kind + '-email'}
            type="email"
            maxLength={limits.email}
            autoComplete="email"
            placeholder={label('yourEmailPlaceholder')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={loading}
            className="w-full px-4 py-3 bg-bg-elevated text-text-primary rounded-button border border-border-subtle focus:outline-none focus:border-accent-primary text-sm"
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <label
              htmlFor={kind + '-message'}
              className="block text-xs font-bold text-text-secondary uppercase tracking-wider"
            >
              {label('yourMessage')}
            </label>
            <span className="text-[11px] text-text-secondary font-mono">
              {message.length} / {limits.message}
            </span>
          </div>
          <textarea
            id={kind + '-message'}
            required
            rows={5}
            maxLength={limits.message}
            placeholder={label('yourMessagePlaceholder')}
            value={message}
            onChange={(e) => setMessage(e.target.value.slice(0, limits.message))}
            disabled={loading}
            className="w-full px-4 py-3 bg-bg-elevated text-text-primary rounded-button border border-border-subtle focus:outline-none focus:border-accent-primary resize-y min-h-[120px] text-sm"
          />
        </div>

        <button
          type="submit"
          disabled={loading || !valid}
          className="w-full py-3.5 px-6 rounded-button bg-accent-primary text-bg-base font-semibold flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors shadow-sm"
        >
          {loading ? (
            <>
              <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
              </svg>
              <span>{label('sending')}</span>
            </>
          ) : (
            <>
              <svg className="w-4 h-4 transform rotate-45 -ml-1 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
              </svg>
              <span>{label('submit')}</span>
            </>
          )}
        </button>
      </form>
    </div>
  );
}
