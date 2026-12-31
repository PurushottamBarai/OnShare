import React, { useRef, useState, useEffect, useMemo } from 'react';
import { useLocation, Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import DashboardSend from '../components/DashboardSend.jsx';
import DashboardReceive from '../components/DashboardReceive.jsx';
import DashboardText from '../components/DashboardText.jsx';
import en from '../locales/en.json';

function HeroHeading() {
  const { t } = useTranslation();
  const phrases = useMemo(() => {
    const translated = t('landing.heroPhrases', { returnObjects: true });
    return Array.isArray(translated) ? translated : en.landing.heroPhrases;
  }, [t]);
  const [text, setText] = useState(phrases[0]);
  const heading = useRef(null);
  const suffix = t('landing.heroTitleSuffix', en.landing.heroTitleSuffix);

  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    setText(phrases[0]);
    if (!motion || !window.IntersectionObserver) return;

    const segmenter = typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    const words = phrases.map(phrase => segmenter
      ? Array.from(segmenter.segment(phrase), part => part.segment) : Array.from(phrase));
    let timer;
    let visible = false;
    let index = 0;
    let length = words[0].length;
    let deleting = true;

    function tick() {
      length += deleting ? -1 : 1;
      setText(words[index].slice(0, length).join(''));
      let delay = deleting ? 35 : 75;
      if (length === 0) {
        index = (index + 1) % words.length;
        deleting = false;
        delay = 350;
      } else if (length === words[index].length) {
        deleting = true;
        delay = 2200;
      }
      timer = setTimeout(tick, delay);
    }

    function update() {
      clearTimeout(timer);
      if (motion.matches) {
        index = 0;
        length = words[0].length;
        deleting = true;
        setText(phrases[0]);
      } else if (visible) {
        timer = setTimeout(tick, 2200);
      }
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(heading.current);
    motion.addEventListener('change', update);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      motion.removeEventListener('change', update);
    };
  }, [phrases]);

  return (
    <h1 ref={heading}>
      {t('landing.heroTitlePrefix', en.landing.heroTitlePrefix)}{' '}
      <span className="sr-only">{phrases[0]} {suffix}</span>
      <span className="hero-rotation" aria-hidden="true">
        {phrases.map(phrase => (
          <span key={phrase} className="invisible" data-suffix={suffix}>
            <span className="hero-phrase" data-phrase={phrase} />
          </span>
        ))}
        <span><span className="hero-phrase">{text}</span> {suffix}</span>
      </span>
    </h1>
  );
}

export default function Home({ onSessionChange }) {
  const { t } = useTranslation();
  const textSessionRef = useRef(null);
  const [receiving, setReceiving] = useState(false);
  const [sending, setSending] = useState(false);
  const [sharingText, setSharingText] = useState(false);
  const [textOffer, setTextOffer] = useState(false);
  const location = useLocation();

  const activeTab = location.pathname === '/receive' ? 'receive' : 
                    location.pathname === '/text' ? 'text' :
                    ['/', '/send'].includes(location.pathname) ? 'send' : null;
  
  const navigate = useNavigate();
  
  useEffect(() => {
    onSessionChange?.(sending || receiving || sharingText);
  }, [onSessionChange, sending, receiving, sharingText]);

  const handleTextSessionActive = (peerManager) => {
    if (textSessionRef.current) {
      textSessionRef.current.connectReceiverPeer(peerManager);
      navigate('/text');
    }
  };

  const scrollToTop = () => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div data-testid="route-dashboard" className="dashboard-page w-full flex flex-col items-center">
      <section className="share-hero">
        <div className="share-card">
          <nav className="share-tabs" aria-label={t('dashboard.sharingTools', 'Sharing tools')}>
            <Link 
              to="/send"
              onClick={scrollToTop}
              aria-current={activeTab === 'send' ? 'page' : undefined}
            >
              {t('nav.send')}
            </Link>
            <Link 
              to="/receive"
              onClick={scrollToTop}
              aria-current={activeTab === 'receive' ? 'page' : undefined}
            >
              {t('nav.receive')}
            </Link>
            <Link 
              to="/text"
              onClick={scrollToTop}
              aria-current={activeTab === 'text' ? 'page' : undefined}
            >
              {t('nav.textLive')}
            </Link>
          </nav>

          <div>
            <div className="flex flex-col relative transition-all duration-300">
              {(activeTab === 'send' || sending) && (
                <div className={activeTab === 'send' ? 'share-panel p-5 sm:p-7 flex flex-col' : 'hidden'}>
                  <DashboardSend onSessionChange={setSending} />
                </div>
              )}
              
              {(activeTab === 'receive' || receiving) && (
                <div className={`share-panel p-5 sm:p-7 flex flex-col ${activeTab === 'receive' ? '' : 'hidden'}`}>
                  <DashboardReceive
                    onTextSessionActive={handleTextSessionActive}
                    onTextSessionEnd={lost => textSessionRef.current?.disconnectReceiver(lost)}
                    onSessionChange={setReceiving}
                    onTextManifest={setTextOffer}
                  />
                </div>
              )}
              
              {(activeTab === 'text' || sharingText || (receiving && textOffer)) && (
                <div className={`share-panel p-5 sm:p-7 flex flex-col ${activeTab === 'text' ? '' : 'hidden'}`}>
                  <DashboardText ref={textSessionRef} onSessionChange={setSharingText} />
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="share-intro">
          <div className="share-security">
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
              <path d="M12 2 3.5 5.5v6C3.5 17 9 20.5 12 22c3-1.5 8.5-5 8.5-10.5v-6zM8.5 12l2.5 2.5 5-5" />
            </svg>
            {t('landing.heroBadge', 'Encrypted peer-to-peer sharing')}
          </div>
          <HeroHeading />
          <p>{t('landing.heroDesc', 'Send files up to 40 GB between devices. No sign-up, app downloads, or cloud storage.')}</p>
        </div>
      </section>

      <section id="how-it-works" className="w-full bg-bg-surface border-y border-border-subtle py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-5xl mx-auto space-y-12">
          <div className="text-center space-y-3">
            <h2 className="text-2xl sm:text-3xl font-bold text-text-primary">
              {t('landing.howItWorksTitle', 'How Peer-to-Peer File Transfer Works')}
            </h2>
            <p className="text-text-secondary text-sm sm:text-base max-w-2xl mx-auto">
              {t('landing.howItWorksSubtitle', 'OnShare replaces slow cloud uploads with direct browser-to-browser channels. Data streams privately between sender and receiver in three simple steps.')}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8">
            <div className="p-6 rounded-2xl bg-bg-base border border-border-subtle flex flex-col items-center text-center space-y-3 shadow-sm">
              <div className="w-12 h-12 rounded-full bg-accent-primary/10 text-accent-primary flex items-center justify-center font-bold text-lg">
                1
              </div>
              <h3 className="text-lg font-semibold text-text-primary">
                {t('landing.step1Title', 'Generate a Receive Code')}
              </h3>
              <p className="text-sm text-text-secondary leading-relaxed">
                {t('landing.step1Desc', 'On the receiving device, open the Receive tab. A secure, short-lived 6-digit access code is generated instantly for the sender.')}
              </p>
            </div>

            <div className="p-6 rounded-2xl bg-bg-base border border-border-subtle flex flex-col items-center text-center space-y-3 shadow-sm">
              <div className="w-12 h-12 rounded-full bg-accent-primary/10 text-accent-primary flex items-center justify-center font-bold text-lg">
                2
              </div>
              <h3 className="text-lg font-semibold text-text-primary">
                {t('landing.step2Title', 'Sender Enters the Code')}
              </h3>
              <p className="text-sm text-text-secondary leading-relaxed">
                {t('landing.step2Desc', 'On the sending device, select files or paste text, then enter the 6-digit code. A lightweight WebSocket signal brokers an encrypted WebRTC connection directly between both browsers.')}
              </p>
            </div>

            <div className="p-6 rounded-2xl bg-bg-base border border-border-subtle flex flex-col items-center text-center space-y-3 shadow-sm">
              <div className="w-12 h-12 rounded-full bg-accent-primary/10 text-accent-primary flex items-center justify-center font-bold text-lg">
                3
              </div>
              <h3 className="text-lg font-semibold text-text-primary">
                {t('landing.step3Title', 'Full-Speed Line Streaming')}
              </h3>
              <p className="text-sm text-text-secondary leading-relaxed">
                {t('landing.step3Desc', 'Files stream directly over SCTP data channels with 64 KiB framing and batched disk writes, completely bypassing intermediate cloud servers.')}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="w-full max-w-5xl px-4 sm:px-6 lg:px-8 py-16 space-y-10">
        <div className="text-center space-y-3">
          <h2 className="text-2xl sm:text-3xl font-bold text-text-primary">
            {t('landing.comparisonTitle', 'Why Choose Direct P2P Over Cloud Storage?')}
          </h2>
          <p className="text-text-secondary text-sm sm:text-base max-w-2xl mx-auto">
            {t('landing.comparisonSubtitle', 'Traditional cloud services require uploading your entire file to their servers before a recipient can download it. OnShare creates a direct, real-time pipe.')}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="p-8 rounded-2xl bg-bg-surface border border-border-subtle space-y-4 shadow-sm">
            <div className="inline-flex items-center gap-2 text-accent-primary font-semibold text-sm">
              <span>✦</span> {t('landing.comp1Badge', 'Zero Intermediate Cloud Storage')}
            </div>
            <h3 className="text-xl font-bold text-text-primary">
              {t('landing.comp1Title', 'Your Data Never Leaves Your Control')}
            </h3>
            <p className="text-sm text-text-secondary leading-relaxed">
              {t('landing.comp1Desc', 'With typical file lockers and email attachments, your personal photos, documents, and recordings are stored on third-party servers, creating data leak risks. OnShare never writes your file data to a server disk or cloud bucket. The moment the transfer finishes, the session terminates.')}
            </p>
          </div>

          <div className="p-8 rounded-2xl bg-bg-surface border border-border-subtle space-y-4 shadow-sm">
            <div className="inline-flex items-center gap-2 text-accent-primary font-semibold text-sm">
              <span>✦</span> {t('landing.comp2Badge', 'No Upload-Then-Download Delay')}
            </div>
            <h3 className="text-xl font-bold text-text-primary">
              {t('landing.comp2Title', 'Simultaneous Real-Time Streaming')}
            </h3>
            <p className="text-sm text-text-secondary leading-relaxed">
              {t('landing.comp2Desc', 'In traditional cloud sharing, you must wait 100% of the upload time before sharing a link. With OnShare P2P streaming, the receiver starts downloading the very first byte the moment you click send, cutting total transfer time in half.')}
            </p>
          </div>

          <div className="p-8 rounded-2xl bg-bg-surface border border-border-subtle space-y-4 shadow-sm">
            <div className="inline-flex items-center gap-2 text-accent-primary font-semibold text-sm">
              <span>✦</span> {t('landing.comp3Badge', 'High Capacity Transfers (Up to 40 GB)')}
            </div>
            <h3 className="text-xl font-bold text-text-primary">
              {t('landing.comp3Title', 'Free from Artificial File Size Limits')}
            </h3>
            <p className="text-sm text-text-secondary leading-relaxed">
              {t('landing.comp3Desc', 'Most free cloud transfer services cap transfers at 2 GB unless you subscribe to expensive plans. OnShare uses the browser’s native File System Access API to stream files up to 40 GB directly to disk without running out of device RAM.')}
            </p>
          </div>

          <div className="p-8 rounded-2xl bg-bg-surface border border-border-subtle space-y-4 shadow-sm">
            <div className="inline-flex items-center gap-2 text-accent-primary font-semibold text-sm">
              <span>✦</span> {t('landing.comp4Badge', 'Privacy & No Account Required')}
            </div>
            <h3 className="text-xl font-bold text-text-primary">
              {t('landing.comp4Title', 'Instant Access Without Signup Walls')}
            </h3>
            <p className="text-sm text-text-secondary leading-relaxed">
              {t('landing.comp4Desc', 'No email registrations, no password managers, and no persistent tracking cookies. Simply open OnShare in any modern browser, share a 6-digit code, and transfer your files immediately.')}
            </p>
          </div>
        </div>
      </section>

      <section className="w-full max-w-4xl px-4 sm:px-6 lg:px-8 py-16 space-y-8">
        <div className="text-center space-y-3">
          <h2 className="text-2xl sm:text-3xl font-bold text-text-primary">
            {t('landing.faqTitle', 'Frequently Asked Questions')}
          </h2>
          <p className="text-text-secondary text-sm sm:text-base">
            {t('landing.faqSubtitle', 'Everything you need to know about OnShare peer-to-peer file sharing and security.')}
          </p>
        </div>

        <div className="space-y-4">
          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq1Q', 'How does OnShare transfer files without cloud storage?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq1A', 'OnShare uses WebRTC (Web Real-Time Communication), an open web standard supported natively by Chromium, Safari, Firefox, and Edge. When sender and receiver connect via a 6-digit pairing code, the signaling server only exchanges connection metadata (ICE candidates). The actual file bytes stream directly between the two browsers through an encrypted peer-to-peer data channel.')}
            </p>
          </details>

          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq2Q', 'Is there a file size limit on OnShare?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq2A', 'OnShare supports transferring files up to 40 GB in Chromium-based browsers (Chrome, Edge, Brave, Opera) via the native File System Access API, which writes incoming chunks directly to disk instead of holding them in memory. In browsers where direct disk streaming is restricted, downloads fall back safely to in-memory Blob packaging for files up to 128 MiB.')}
            </p>
          </details>

          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq3Q', 'Are my files encrypted during transfer?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq3A', 'Yes. All WebRTC peer connections are mandatory end-to-end encrypted using DTLS (Datagram Transport Layer Security) with AES-GCM 256-bit cryptography. No third party, internet service provider, or signaling node can inspect, intercept, or tamper with your files in transit.')}
            </p>
          </details>

          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq4Q', 'Can I transfer files between a phone and a computer?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq4A', 'Yes! OnShare is 100% browser-based and platform agnostic. You can send files between Windows, macOS, Linux, Android, iOS, iPadOS, or ChromeOS simply by opening onshare.me on both devices and entering the 6-digit code.')}
            </p>
          </details>

          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq5Q', 'Do I need to keep the browser tab open while transferring?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq5A', 'Yes. Because OnShare streams data directly from the sender’s browser to the receiver’s browser in real-time, both devices must keep their browser tabs open until the progress bar reaches 100%. Once completed, you can safely close the tabs.')}
            </p>
          </details>

          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq6Q', 'What happens if multiple files or folders are selected?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq6A', 'When you select multiple files, OnShare automatically bundles and streams them as an uncompressed ZIP archive on the fly using fflate. The receiver receives a single organized .zip file with all folder hierarchies preserved.')}
            </p>
          </details>

          <details className="group bg-bg-surface border border-border-subtle rounded-2xl p-6 transition-all shadow-sm open:shadow-md">
            <summary className="font-semibold text-text-primary cursor-pointer list-none flex items-center justify-between text-base">
              <span>{t('landing.faq7Q', 'How does live collaborative text sharing work?')}</span>
              <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 ml-4 transition-all duration-200 text-text-secondary group-hover:text-text-primary bg-transparent group-hover:bg-black/5 group-open:bg-black/5 dark:group-hover:bg-white/10 dark:group-open:bg-white/10">
                <svg className="w-4 h-4 transform transition-transform duration-200 group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            </summary>
            <p className="mt-3 text-sm text-text-secondary leading-relaxed">
              {t('landing.faq7A', 'Under the Text Live tab, OnShare provides a zero-install real-time scratchpad powered by Yjs Conflict-Free Replicated Data Types (CRDTs). You can share meeting notes, code snippets, links, and passwords directly across devices with live bidirectional character synchronization.')}
            </p>
          </details>
        </div>
      </section>
    </div>
  );
}
