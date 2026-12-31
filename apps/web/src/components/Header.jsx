import React, { useState, useRef, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../hooks/useTheme.js';
import { primaryLinks, activePath, scrollToTop } from '../utils/navigation.js';

const LANGUAGES = [
  { code: "en", name: "English" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "it", name: "Italiano" },
  { code: "el", name: "Ελληνικά" },
  { code: "hi", name: "हिन्दी" },
  { code: "mr", name: "मराठी" },
  { code: "gu", name: "ગુજરાતી" },
  { code: "pa", name: "ਪੰਜਾਬੀ" },
  { code: "ml", name: "മലയാളം" },
  { code: "bn", name: "বাংলা" },
  { code: "ta", name: "தமிழ்" },
  { code: "ar", name: "العربية" },
  { code: "ko", name: "한국어" },
  { code: "th", name: "ไทย" },
  { code: "cs", name: "Čeština" },
  { code: "zh", name: "中文" },
  { code: "ja", name: "日本語" },
  { code: "de", name: "Deutsch" },
  { code: "uk", name: "Українська" },
  { code: "tr", name: "Türkçe" },
  { code: "ru", name: "Русский" },
  { code: "vi", name: "Tiếng Việt" },
  { code: "fil", name: "Filipino" },
  { code: "ms", name: "Bahasa Melayu" },
  { code: "nl", name: "Nederlands" },
  { code: "pl", name: "Polski" },
  { code: "pt", name: "Português" },
  { code: "ro", name: "Română" },
];

export default function Header() {
  const { t, i18n } = useTranslation();
  const { theme, toggleTheme } = useTheme();
  const { pathname } = useLocation();
  const current = activePath(pathname);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isLangMenuOpen, setIsLangMenuOpen] = useState(false);
  const langButtonRef = useRef(null);
  const mobileMenuButtonRef = useRef(null);

  useEffect(() => {
    if (!isMobileMenuOpen && !isLangMenuOpen) return;

    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;

      if (isLangMenuOpen) {
        setIsLangMenuOpen(false);
        langButtonRef.current?.focus();
      }
      if (isMobileMenuOpen) {
        setIsMobileMenuOpen(false);
        mobileMenuButtonRef.current?.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isMobileMenuOpen, isLangMenuOpen]);

  useEffect(() => {
    setIsMobileMenuOpen(false);
    setIsLangMenuOpen(false);
  }, [pathname]);

  function navigate() {
    setIsMobileMenuOpen(false);
    setIsLangMenuOpen(false);
    scrollToTop();
  }

  return (
    <header className="border-b border-border-subtle bg-bg-surface px-4 sm:px-8 md:px-16 xl:px-28 py-3.5 flex items-center justify-between sticky top-0 z-30 shadow-sm">
      <Link
        to="/"
        onClick={navigate}
        className="flex items-center gap-2 text-x font-bold text-accent-primary hover:opacity-95"
      >
        <span role="img" aria-label="OnShare" className="brand-logo" />
      </Link>

      <div className="flex items-center gap-3 sm:gap-6">
        <nav
          id="primary-navigation"
          className={`${isMobileMenuOpen ? "flex" : "hidden"} absolute top-full left-0 w-full flex-col gap-4 bg-bg-surface border-b border-border-subtle shadow-md px-6 py-6 z-40 text-base font-medium lg:static lg:flex lg:w-auto lg:flex-row lg:items-center lg:gap-5 lg:border-0 lg:p-0 lg:shadow-none xl:gap-8`}
        >
          {primaryLinks.map(({ path, label }) => (
            <Link
              key={path}
              to={path}
              onClick={navigate}
              aria-current={path === current ? 'page' : undefined}
              className={path === current
                ? 'transition-colors text-accent-primary font-semibold'
                : 'transition-colors text-text-secondary hover:text-text-primary'}
            >
              {t(label)}
            </Link>
          ))}
        </nav>

        <div className="relative">
          <button
            ref={langButtonRef}
            type="button"
            onClick={() => { setIsMobileMenuOpen(false); setIsLangMenuOpen(!isLangMenuOpen); }}
            className="flex items-center gap-1.5 sm:gap-2 p-2 sm:px-3 sm:py-1.5 rounded-full border border-border-subtle bg-bg-elevated hover:border-accent-primary transition-colors text-text-primary text-sm font-medium focus:outline-none cursor-pointer"
            aria-label={t("a11y.selectLanguage")}
            aria-expanded={isLangMenuOpen}
            aria-controls="language-menu"
          >
            <svg
              className="w-4 h-4 text-accent-primary"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9"
              />
            </svg>
            <span className="hidden sm:inline">{(i18n.language || "en").toUpperCase()}</span>
            <svg
              className={`w-4 h-4 transition-transform hidden sm:inline-block ${isLangMenuOpen ? "rotate-180" : ""}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M19 9l-7 7-7-7"
              />
            </svg>
          </button>

          {isLangMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                aria-hidden="true"
                onClick={() => setIsLangMenuOpen(false)}
              ></div>
              <div
                id="language-menu"
                className="absolute right-0 mt-2 w-48 bg-bg-surface border border-border-subtle rounded-xl shadow-lg z-50 max-h-64 overflow-y-auto custom-scrollbar flex flex-col py-2"
              >
                {LANGUAGES.map((lang) => (
                  <button
                    key={lang.code}
                    type="button"
                    aria-current={i18n.language === lang.code ? "true" : undefined}
                    onClick={() => {
                      i18n.changeLanguage(lang.code);
                      setIsLangMenuOpen(false);
                      langButtonRef.current?.focus();
                    }}
                    className={`w-full text-left px-4 py-2 text-sm hover:bg-bg-elevated transition-colors ${i18n.language === lang.code ? "text-accent-primary font-semibold bg-bg-elevated/50" : "text-text-primary"}`}
                  >
                    {lang.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <button
          onClick={toggleTheme}
          data-testid="theme-toggle-btn"
          className="p-2 rounded-button bg-bg-elevated border border-border-subtle text-text-secondary hover:text-text-primary hover:border-accent-primary transition-colors cursor-pointer"
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
        >
          {theme === "dark" ? (
            <svg
              className="w-4 h-4 text-accent-primary"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"
              />
            </svg>
          ) : (
            <svg
              className="w-4 h-4 text-accent-primary"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"
              />
            </svg>
          )}
        </button>

        <button
          ref={mobileMenuButtonRef}
          type="button"
          className="lg:hidden p-2 text-text-secondary hover:text-text-primary focus:outline-none"
          onClick={() => { setIsLangMenuOpen(false); setIsMobileMenuOpen(!isMobileMenuOpen); }}
          aria-label={t("a11y.toggleNavigation")}
          aria-expanded={isMobileMenuOpen}
          aria-controls="primary-navigation"
        >
          <svg
            className="w-5 h-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            {isMobileMenuOpen ? (
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            ) : (
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 6h16M4 12h16M4 18h16"
              />
            )}
          </svg>
        </button>
      </div>
    </header>
  );
}
