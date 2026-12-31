import PageHeading from '../components/PageHeading.jsx';
import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

export default function About() {
  const { t } = useTranslation();

  return (
    <div data-testid="route-about" className="flex-1 flex flex-col w-full bg-bg-base">
      <PageHeading
        title={t('aboutPage.title', 'About OnShare')}
        subtitle={t('aboutPage.subtitle', 'Fast, private, browser-to-browser sharing built for transparency and simplicity.')}
      />

      <div className="w-full max-w-2xl mx-auto px-6 py-12 sm:py-16 space-y-8 text-text-primary text-base sm:text-lg leading-relaxed">
        <section className="bg-bg-surface p-6 sm:p-8 rounded-xl border border-border-subtle shadow-sm space-y-3">
          <h2 className="text-2xl font-bold text-text-primary">
            {t('aboutPage.missionTitle', 'Our Mission')}
          </h2>
          <p className="text-text-secondary text-sm sm:text-base leading-relaxed">
            {t(
              'aboutPage.missionDesc',
              'OnShare was created to eliminate the unnecessary friction and privacy risks of modern file transfer services. Why should your personal files, slides, or photos sit on a company’s cloud servers just to share them with a friend or colleague sitting in the same room? We believe file transfer should be as direct, lightweight, and private as handing someone a physical flash drive.'
            )}
          </p>
        </section>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-bg-surface p-6 sm:p-8 rounded-xl border border-border-subtle shadow-sm space-y-3">
            <h3 className="text-lg font-semibold text-text-primary">
              {t('aboutPage.principle1Title', 'Zero Cloud Storage')}
            </h3>
            <p className="text-text-secondary text-sm leading-relaxed">
              {t(
                'aboutPage.principle1Desc',
                'Your files never touch our hard drives or databases. Data streams directly between peer browsers over encrypted WebRTC data channels with DTLS security.'
              )}
            </p>
          </div>

          <div className="bg-bg-surface p-6 sm:p-8 rounded-xl border border-border-subtle shadow-sm space-y-3">
            <h3 className="text-lg font-semibold text-text-primary">
              {t('aboutPage.principle2Title', 'No Accounts or Passwords')}
            </h3>
            <p className="text-text-secondary text-sm leading-relaxed">
              {t(
                'aboutPage.principle2Desc',
                'No sign-up forms, no email verifications, and no tracking cookies. Pair instantly using short-lived 6-digit one-time access codes that expire automatically.'
              )}
            </p>
          </div>

          <div className="bg-bg-surface p-6 sm:p-8 rounded-xl border border-border-subtle shadow-sm space-y-3">
            <h3 className="text-lg font-semibold text-text-primary">
              {t('aboutPage.principle3Title', 'High Capacity (Up to 40 GB)')}
            </h3>
            <p className="text-text-secondary text-sm leading-relaxed">
              {t(
                'aboutPage.principle3Desc',
                'Transfer single files up to 40 GB directly to disk using the Chromium File System Access API without exhausting browser memory.'
              )}
            </p>
          </div>

          <div className="bg-bg-surface p-6 sm:p-8 rounded-xl border border-border-subtle shadow-sm space-y-3">
            <h3 className="text-lg font-semibold text-text-primary">
              {t('aboutPage.principle4Title', '1-to-1 and Broadcast Sharing')}
            </h3>
            <p className="text-text-secondary text-sm leading-relaxed">
              {t(
                'aboutPage.principle4Desc',
                'Pair with a single receiver using reverse verification, or toggle Broadcast Mode to share files with up to 50 concurrent recipients with one code.'
              )}
            </p>
          </div>
        </div>

        <section className="bg-bg-surface p-6 sm:p-8 rounded-xl border border-border-subtle shadow-sm space-y-3">
          <h2 className="text-2xl font-bold text-text-primary">
            {t('aboutPage.techTitle', 'Built on Open Web Standards')}
          </h2>
          <p className="text-text-secondary text-sm sm:text-base leading-relaxed">
            {t(
              'aboutPage.techDesc',
              'OnShare is powered entirely by modern web standards: WebRTC DataChannels for peer-to-peer transport, Yjs CRDTs for collaborative real-time text synchronization, and ephemeral WebSockets for lightweight discovery signaling. We believe in building sustainable, privacy-first web tools.'
            )}
          </p>
        </section>

        <div className="p-6 sm:p-8 rounded-xl bg-accent-primary/5 border border-accent-primary/20 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <h3 className="text-lg font-bold text-text-primary">
              {t('aboutPage.contactHeading', 'Have questions or suggestions?')}
            </h3>
            <p className="text-sm text-text-secondary mt-1">
              {t('aboutPage.contactSubheading', 'We would love to hear from you. Reach out to our team at any time.')}
            </p>
          </div>
          <Link
            to="/contact"
            className="px-6 py-2.5 rounded-xl bg-accent-primary text-bg-base font-semibold text-sm hover:opacity-90 transition-opacity whitespace-nowrap shadow-sm"
          >
            {t('nav.contact', 'Contact Us')}
          </Link>
        </div>

      </div>
    </div>
  );
}
