import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import en from './locales/en.json';

const locales = import.meta.glob(['./locales/*.json', '!./locales/en.json']);
const backend = {
  type: 'backend',
  init() {},
  read(language, namespace, done) {
    const load = locales['./locales/' + language + '.json'];
    if (!load) return done(null, {});
    load().then(module => done(null, module.default), error => done(error, false));
  },
};

i18n.on('languageChanged', language => {
  document.documentElement.dir = i18n.dir(language);
  document.documentElement.lang = language;
});

i18n.use(LanguageDetector).use(backend).use(initReactI18next).init({
  resources: { en: { translation: en } },
  partialBundledLanguages: true,
  supportedLngs: ['en', ...Object.keys(locales).map(path => path.slice('./locales/'.length, -'.json'.length))],
  load: 'languageOnly',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});
