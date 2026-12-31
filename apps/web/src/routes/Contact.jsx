import PageHeading from '../components/PageHeading.jsx';
import React from 'react';
import { useTranslation } from 'react-i18next';
import MessageForm from '../components/MessageForm.jsx';

export default function Contact() {
  const { t } = useTranslation();

  return (
    <div data-testid="route-contact" className="flex-1 flex flex-col w-full bg-bg-base">
      <PageHeading
        title={t('contactPage.title', 'Contact Us')}
        subtitle={t('contactPage.subtitle', 'Have questions or need assistance? Reach out to us directly.')}
      />

      <div className="w-full max-w-2xl mx-auto px-6 py-12 sm:py-16 space-y-8">
        <div className="text-text-primary text-base sm:text-lg leading-relaxed">
          <p className="mb-2">
            {t('contactPage.desc1', 'Have questions or need help with OnShare or our services? Use email:')}{' '}
            <a
              href="mailto:contact@onshare.me"
              className="text-accent-primary hover:underline font-medium"
            >
              contact@onshare.me
            </a>
          </p>
          <p className="text-sm text-text-secondary">
            {t('contactPage.desc2', 'or send us a direct message using the form below and we will be in touch with you as quickly as possible.')}
          </p>
        </div>

        <MessageForm kind="contact" />
      </div>
    </div>
  );
}
