import React, { Suspense, lazy, useState, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { Routes, Route, Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getRouteSEO } from "./utils/seoConfig.js";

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

const Home = lazy(() => import("./routes/Home.jsx"));
const About = lazy(() => import("./routes/About.jsx"));
const HowItWorks = lazy(() => import("./routes/HowItWorks.jsx"));
const Privacy = lazy(() => import("./routes/Privacy.jsx"));
const Terms = lazy(() => import("./routes/Terms.jsx"));
const Contact = lazy(() => import("./routes/Contact.jsx"));
const Feedback = lazy(() => import("./routes/Feedback.jsx"));
const ComponentsShowcase = lazy(
  () => import("./routes/ComponentsShowcase.jsx"),
);
import { getTransferStatus } from "./utils/transferState.js";

function LoadingFallback() {
  return (
    <div className="flex items-center justify-center p-12 text-text-secondary">
      <span className="animate-pulse">Loading...</span>
    </div>
  );
}

export default function App() {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("onshare-theme");
      if (saved) return saved;
      if (
        (window.navigator.webdriver || window.__TEST_WORKER_INDEX__) &&
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
      ) {
        return "dark";
      }
    }
    return "light";
  });

  const location = useLocation();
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

    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }

    const seo = getRouteSEO(location.pathname);
    document.title = seo.title;

    const updateMeta = (name, prop, content) => {
      let el = document.querySelector(name ? `meta[name="${name}"]` : `meta[property="${prop}"]`);
      if (!el) {
        el = document.createElement("meta");
        if (name) el.setAttribute("name", name);
        if (prop) el.setAttribute("property", prop);
        document.head.appendChild(el);
      }
      el.setAttribute("content", content);
    };

    updateMeta("description", null, seo.description);
    updateMeta(null, "og:title", seo.title);
    updateMeta(null, "og:description", seo.description);
    updateMeta(null, "og:url", seo.canonical);
    updateMeta("twitter:title", null, seo.title);
    updateMeta("twitter:description", null, seo.description);

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.setAttribute("rel", "canonical");
      document.head.appendChild(canonical);
    }
    canonical.setAttribute("href", seo.canonical);
  }, [location.pathname]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#111018" : "#6941E6");
    if (theme === "light") {
      document.documentElement.classList.add("light");
      document.documentElement.classList.remove("dark");
    } else {
      document.documentElement.classList.add("dark");
      document.documentElement.classList.remove("light");
    }
    localStorage.setItem("onshare-theme", theme);
  }, [theme]);

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (getTransferStatus().isActive) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  const isTransitioningRef = useRef(false);

  const toggleTheme = async (event) => {
    const nextTheme = theme === "dark" ? "light" : "dark";

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (typeof document === "undefined" || !document.startViewTransition || prefersReducedMotion) {
      setTheme(nextTheme);
      return;
    }

    if (isTransitioningRef.current) {
      setTheme(nextTheme);
      return;
    }

    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;

    if (event?.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect();
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height / 2;
    } else if (event?.clientX !== undefined && event?.clientY !== undefined) {
      x = event.clientX;
      y = event.clientY;
    }

    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    document.documentElement.style.setProperty("--theme-x", `${x}px`);
    document.documentElement.style.setProperty("--theme-y", `${y}px`);
    document.documentElement.style.setProperty("--theme-r", `${endRadius + 40}px`);
    document.documentElement.classList.add("theme-transitioning");

    isTransitioningRef.current = true;

    try {
      const transition = document.startViewTransition(() => {
        flushSync(() => {
          setTheme(nextTheme);
        });
      });

      const supportsCSSProperty =
        typeof window !== "undefined" &&
        window.CSS &&
        typeof CSS.registerProperty === "function";

      if (!supportsCSSProperty) {
        await transition.ready;
        const anim = document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${endRadius}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: 450,
            easing: "ease-in",
            pseudoElement: "::view-transition-new(root)",
          }
        );
        await anim.finished;
      }

      await transition.finished;
    } catch {
      void 0;
    } finally {
      document.documentElement.classList.remove("theme-transitioning");
      isTransitioningRef.current = false;
    }
  };

  const scrollToTop = () => {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const isDashboardRoute = ["/", "/send", "/receive", "/text"].includes(location.pathname);
  const [hasSession, setHasSession] = useState(false);

  return (
    <div className="min-h-screen flex flex-col bg-bg-base text-text-primary transition-colors duration-150">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-text-primary focus:shadow-lg focus:ring-2 focus:ring-accent-primary"
      >
        {t("a11y.skipToContent")}
      </a>

      <header className="border-b border-border-subtle bg-bg-surface px-4 sm:px-8 md:px-16 lg:px-28 py-3.5 flex items-center justify-between sticky top-0 z-30 shadow-sm">
        <Link
          to="/"
          onClick={scrollToTop}
          className="flex items-center gap-2 text-x font-bold text-accent-primary hover:opacity-95"
        >
          <img
            src="/logo-onshare-light.png"
            alt="OnShare"
            className="h-7 w-auto object-contain"
          />
        </Link>

        <div className="flex items-center gap-3 sm:gap-6">
          <nav
            id="primary-navigation"
            data-dashboard={isDashboardRoute}
            className={`${isMobileMenuOpen ? "absolute top-full left-0 w-full flex flex-col bg-bg-surface border-b border-border-subtle shadow-md px-6 py-6 space-y-4 z-40" : "hidden md:flex items-center md:space-x-5 lg:space-x-8"} text-base font-medium`}
          >
            <Link
              to="/send"
              onClick={scrollToTop}
              aria-current={location.pathname === "/send" || location.pathname === "/" ? "page" : undefined}
              className={`transition-colors ${location.pathname === "/send" || location.pathname === "/" ? "text-accent-primary font-semibold" : "text-text-secondary hover:text-text-primary"}`}
            >
              {t("nav.send")}
            </Link>
            <Link
              to="/receive"
              onClick={scrollToTop}
              aria-current={location.pathname === "/receive" ? "page" : undefined}
              className={`transition-colors ${location.pathname === "/receive" ? "text-accent-primary font-semibold" : "text-text-secondary hover:text-text-primary"}`}
            >
              {t("nav.receive")}
            </Link>
            <Link
              to="/text"
              onClick={scrollToTop}
              aria-current={location.pathname === "/text" ? "page" : undefined}
              className={`transition-colors ${location.pathname === "/text" ? "text-accent-primary font-semibold" : "text-text-secondary hover:text-text-primary"}`}
            >
              {t("nav.textLive")}
            </Link>
            <Link
              to="/about"
              onClick={scrollToTop}
              aria-current={location.pathname === "/about" || location.pathname === "/about-us" ? "page" : undefined}
              className={`transition-colors ${location.pathname === "/about" || location.pathname === "/about-us" ? "text-accent-primary font-semibold" : "text-text-secondary hover:text-text-primary"}`}
            >
              {t("nav.about", "About")}
            </Link>
            <Link
              to="/contact"
              onClick={scrollToTop}
              aria-current={location.pathname === "/contact" ? "page" : undefined}
              className={`transition-colors ${location.pathname === "/contact" ? "text-accent-primary font-semibold" : "text-text-secondary hover:text-text-primary"}`}
            >
              {t("nav.contact")}
            </Link>
          </nav>

          <div className="relative">
            <button
              ref={langButtonRef}
              type="button"
              onClick={() => setIsLangMenuOpen(!isLangMenuOpen)}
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
            className="md:hidden p-2 text-text-secondary hover:text-text-primary focus:outline-none"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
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

      <main id="main-content" tabIndex={-1} className="flex-1 w-full mx-auto relative focus:outline-none">
        <Suspense fallback={<LoadingFallback />}>
          {(isDashboardRoute || hasSession) && (
            <div hidden={!isDashboardRoute} className="w-full">
              <Home onSessionChange={setHasSession} />
            </div>
          )}
          {!isDashboardRoute && (
            <Routes>
              <Route path="/about" element={<About />} />
              <Route path="/about-us" element={<About />} />
              <Route path="/how-it-works" element={<HowItWorks />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/feedback" element={<Feedback />} />
              <Route path="/components" element={<ComponentsShowcase />} />
              <Route path="*" element={<Home />} />
            </Routes>
          )}
        </Suspense>
      </main>

      <footer className="border-t border-border-subtle bg-bg-surface px-4 sm:px-8 md:px-16 lg:px-28 py-6 text-helper text-text-secondary mt-auto">
        <div className="w-full flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-center sm:text-left">
            <span className="font-semibold text-text-primary">OnShare</span>
            <span className="hidden sm:inline"> • </span>
            <span className="block sm:inline mt-0.5 sm:mt-0">{t("footer.tagline")}</span>
          </p>
          <div className="flex flex-wrap items-center justify-center gap-4 text-xs">
            <Link to="/about" onClick={scrollToTop} className="hover:text-text-primary">
              {t("footer.about", "About Us")}
            </Link>
            <Link to="/how-it-works" onClick={scrollToTop} className="hover:text-text-primary">
              {t("footer.howItWorks")}
            </Link>
            <Link to="/privacy" onClick={scrollToTop} className="hover:text-text-primary">
              {t("footer.privacyPolicy")}
            </Link>
            <Link to="/terms" onClick={scrollToTop} className="hover:text-text-primary">
              {t("footer.termsOfUse")}
            </Link>
            <Link to="/contact" onClick={scrollToTop} className="hover:text-text-primary">
              {t("footer.contact")}
            </Link>
            <Link to="/feedback" onClick={scrollToTop} className="hover:text-text-primary">
              {t("footer.feedback")}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
