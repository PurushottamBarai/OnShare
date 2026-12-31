import React from 'react';
import { useTranslation } from 'react-i18next';
import { useClipboard } from '../hooks/useClipboard.js';
import LockoutBanner from './LockoutBanner.jsx';

export function BroadcastToggle({ isBroadcast, onToggle }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2">
      <details className="broadcast-help">
        <summary>{t('dashboard.broadcastMode', 'Broadcast Mode')} <span aria-hidden="true">?</span></summary>
        <p>{t('dashboard.broadcastHint', 'Turn on broadcast to generate one code for multiple receivers. Share it only with people you trust.')}</p>
      </details>
      <button
        type="button"
        role="switch"
        aria-checked={isBroadcast}
        aria-label={t('dashboard.broadcastMode')}
        onClick={onToggle}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-200 ease-in-out focus:outline-none ${
          isBroadcast ? 'bg-accent-primary border-accent-primary' : 'bg-bg-elevated border-border-subtle'
        }`}
      >
        <span
          aria-hidden="true"
          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-bg-base shadow-sm ring-0 transition duration-200 ease-in-out ${
            isBroadcast ? 'translate-x-4' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function SharingControls({ controls, prepareSession }) {
  const { t } = useTranslation();
  const { isBroadcast, broadcastCode, codeEntry, setCodeEntry, lockoutSeconds, codeError, setCodeError } = controls;
  const { copy: copyCode, copied: copiedCode, failed: copyFailed } = useClipboard(broadcastCode);

  function submit(event) {
    event.preventDefault();
    if (lockoutSeconds > 0 || (!isBroadcast && codeEntry.length !== 6)) return;
    setCodeError(null);
    const client = prepareSession();
    if (!client) return;
    let sent;
    if (!isBroadcast) sent = client.addReceiver(codeEntry);
    else if (broadcastCode) sent = client.regenerateBroadcast();
    else sent = client.createBroadcastCode();
    if (!sent) setCodeError(t('dashboard.unavailable', 'Connection unavailable. Please try again.'));
  }

  return (
    <>
      {isBroadcast ? (
        broadcastCode ? (
          <div className="flex flex-wrap gap-2 items-center justify-between p-3 rounded-lg bg-bg-elevated border border-border-subtle">
            <span className="text-xl font-mono font-bold tracking-widest text-accent-primary select-all">
              {broadcastCode}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={submit}
                disabled={lockoutSeconds > 0}
                className="px-3 py-1.5 rounded text-xs font-medium bg-bg-surface hover:bg-bg-elevated border border-border-subtle hover:border-accent-primary text-text-primary flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                <span>Regenerate</span>
              </button>
              <button
                type="button"
                onClick={copyCode}
                className={`px-3 py-1.5 rounded font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
                  copiedCode
                    ? 'bg-status-success/15 border border-status-success/40 text-status-success'
                    : 'bg-accent-primary hover:bg-accent-hover text-bg-base'
                }`}
              >
                {copiedCode ? (
                  <>
                    <svg className="w-3.5 h-3.5 text-status-success" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
                    </svg>
                    <span className="text-status-success font-semibold">Copied</span>
                  </>
                ) : (
                  <>
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                    </svg>
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={submit}
                disabled={lockoutSeconds > 0}
            className="w-full py-2.5 px-4 rounded bg-accent-primary hover:bg-accent-hover text-bg-base font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-sm"
          >
            <span>{t('dashboard.generateCode', 'Generate sharing code')}</span>
            <svg className="w-4 h-4 transform rotate-90" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
          </button>
        )
      ) : (
        <form onSubmit={submit} className="flex flex-col w-full">
            <span className="text-[13px] font-medium text-text-secondary mb-2">{t('dashboard.enterReceiveCode')}</span>
          <div className="flex w-full">
            <input
              type="text"
              maxLength={6}
              value={codeEntry}
              onChange={(e) => setCodeEntry(e.target.value.replace(/\D/g, ''))}
              placeholder={t('dashboard.receiverCode')}
              aria-label={t('dashboard.receiverCode')}
              inputMode="numeric"
              autoComplete="one-time-code"
              disabled={lockoutSeconds > 0}
              className="flex-1 px-4 py-2.5 rounded-l bg-bg-elevated border border-r-0 border-border-subtle focus:border-accent-primary text-text-primary font-mono text-sm tracking-widest placeholder:tracking-normal placeholder:font-sans focus:outline-none"
            />
            <button
              type="submit"
              aria-label={t('nav.send')}
              disabled={codeEntry.length !== 6 || lockoutSeconds > 0}
              className="px-4 py-2.5 rounded-r border border-l-0 border-accent-primary bg-accent-primary hover:bg-accent-hover disabled:opacity-50 text-bg-base flex items-center justify-center transition-colors cursor-pointer"
            >
              <span className="mr-2 font-semibold">{t('nav.send')}</span>
              <svg className="w-4 h-4 transform rotate-90 -ml-0.5 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
              </svg>
            </button>
          </div>
        </form>
      )}
      {copyFailed && <p role="alert">{t('common.copyError', 'Could not copy. Select and copy manually.')}</p>}
      {lockoutSeconds > 0 && <LockoutBanner remainingSeconds={lockoutSeconds} message="Too many attempts." />}
      {codeError && <p role="alert" className="text-xs text-status-error mt-2">{codeError}</p>}
    </>
  );
}
