import PageHeading from '../components/PageHeading.jsx';
import React from 'react';
import { useTranslation } from 'react-i18next';

export default function Terms() {
  const { t } = useTranslation();
  return (
    <div className="flex-1 flex flex-col w-full bg-bg-base">
      <PageHeading
        title={t('termsPage.title')}
        subtitle={t('termsPage.subtitle')}
      />

      <div className="w-full max-w-4xl mx-auto px-6 py-14 sm:py-16">
        <div className="space-y-8 text-sm text-text-secondary leading-relaxed bg-bg-surface p-8 sm:p-12 rounded-2xl border border-border-subtle shadow-sm">
          <section className="space-y-3">
            <h2 className="text-h2 text-text-primary">{t('termsPage.h1')}</h2>
            <p>{t('termsPage.p1')}</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-h2 text-text-primary">{t('termsPage.h2')}</h2>
            <p>{t('termsPage.p2')}</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-h2 text-text-primary">{t('termsPage.h3')}</h2>
            <p>{t('termsPage.p3')}</p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>{t('termsPage.li1')}</li>
              <li>{t('termsPage.li2')}</li>
              <li>{t('termsPage.li3')}</li>
              <li>{t('termsPage.li4')}</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-h2 text-text-primary">{t('termsPage.h4')}</h2>
            <p>{t('termsPage.p4')}</p>
          </section>
        </div>
      </div>
    </div>
  );
}
