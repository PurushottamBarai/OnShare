import React from 'react';
import { useTranslation } from 'react-i18next';
import MessageForm from '../components/MessageForm.jsx';

export default function Feedback() {
  const { t } = useTranslation();

  return (
    <div data-testid="route-feedback" className="flex-1 flex flex-col w-full bg-bg-base">

      <div className="relative w-full bg-gradient-to-r from-accent-hover to-accent-primary py-16 sm:py-20 text-center">
        <h1 className="text-4xl sm:text-5xl font-bold text-bg-base tracking-wide">
          {t('feedbackPage.title')}
        </h1>
        <p className="mt-3 text-white text-sm sm:text-base max-w-lg mx-auto px-4">
          {t('feedbackPage.subtitle')}
        </p>

        <div className="absolute bottom-0 left-0 right-0 overflow-hidden leading-none pointer-events-none">
          <svg
            className="relative block w-full h-5 sm:h-6 text-bg-base fill-current"
            viewBox="0 0 1200 120"
            preserveAspectRatio="none"
          >
            <path d="M0,0 C200,60 400,20 600,50 C800,80 1000,30 1200,45 L1200,120 L0,120 Z" />
          </svg>
        </div>
      </div>

      <div className="w-full max-w-xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
        <MessageForm kind="feedback" />
      </div>
    </div>
  );
}
