import PageHeading from '../components/PageHeading.jsx';
import React from 'react';
import { useTranslation } from 'react-i18next';
import MessageForm from '../components/MessageForm.jsx';

export default function Feedback() {
  const { t } = useTranslation();

  return (
    <div data-testid="route-feedback" className="flex-1 flex flex-col w-full bg-bg-base">

      <PageHeading
        title={t('feedbackPage.title')}
        subtitle={t('feedbackPage.subtitle')}
        compact
      />

      <div className="w-full max-w-xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
        <MessageForm kind="feedback" />
      </div>
    </div>
  );
}
