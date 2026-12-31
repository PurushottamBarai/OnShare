import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { initialTheme, rememberTheme } from '../utils/browserStorage.js';

export function useTheme() {
  const [theme, setTheme] = useState(initialTheme);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#111018" : "#6941E6");
    document.documentElement.classList.toggle("light", theme === "light");
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const isTransitioningRef = useRef(false);

  const toggleTheme = async (event) => {
    const nextTheme = theme === "dark" ? "light" : "dark";
    rememberTheme(nextTheme);

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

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
      setTheme(nextTheme);
    } finally {
      document.documentElement.classList.remove("theme-transitioning");
      isTransitioningRef.current = false;
    }
  };

  return { theme, toggleTheme };
}
