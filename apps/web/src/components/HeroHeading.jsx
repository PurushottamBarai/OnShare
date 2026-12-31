import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import en from '../locales/en.json';

export default function HeroHeading() {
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
    if (!motion?.addEventListener || !window.IntersectionObserver) return;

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
