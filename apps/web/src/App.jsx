import React, { Suspense, lazy, useState, useEffect } from 'react';
import Header from './components/Header.jsx';
import { sharingTabs, activePath, scrollToTop } from './utils/navigation.js';
import { Routes, Route, Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getRouteSEO } from "../../../packages/seo.js";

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

function LoadingFallback() {
  return (
    <div className="flex items-center justify-center p-12 text-text-secondary">
      <span className="animate-pulse">Loading...</span>
    </div>
  );
}

export default function App() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const current = activePath(pathname);
  const isDashboardRoute = sharingTabs.some(tab => tab.path === current);
  const [hasSession, setHasSession] = useState(false);

  useEffect(() => {
    scrollToTop();
    const seo = getRouteSEO(pathname);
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
    updateMeta("twitter:url", null, seo.canonical);
    updateMeta("twitter:title", null, seo.title);
    updateMeta("twitter:description", null, seo.description);

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.setAttribute("rel", "canonical");
      document.head.appendChild(canonical);
    }
    canonical.setAttribute("href", seo.canonical);
  }, [pathname]);

  return (
    <div className="min-h-screen flex flex-col bg-bg-base text-text-primary transition-colors duration-150">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-text-primary focus:shadow-lg focus:ring-2 focus:ring-accent-primary"
      >
        {t("a11y.skipToContent")}
      </a>

      <Header />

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
