import React from 'react';

export default function PageHeading({ title, subtitle, compact = false }) {
  const padding = compact ? 'py-16 sm:py-20' : 'py-20 sm:py-24';
  return (
    <div className={`relative w-full bg-gradient-to-r from-accent-hover to-accent-primary ${padding} text-center`}>
      <h1 className="text-4xl sm:text-5xl font-bold text-bg-base tracking-wide">
        {title}
      </h1>
      <p className="mt-3 text-white text-sm sm:text-base max-w-lg mx-auto px-4">
        {subtitle}
      </p>

      <div className="absolute bottom-0 left-0 right-0 overflow-hidden leading-none pointer-events-none">
        <svg aria-hidden="true"
          className="relative block w-full h-5 sm:h-6 text-bg-base fill-current"
          viewBox="0 0 1200 120"
          preserveAspectRatio="none"
        >
          <path d="M0,0 C200,60 400,20 600,50 C800,80 1000,30 1200,45 L1200,120 L0,120 Z" />
        </svg>
      </div>
    </div>
  );
}
