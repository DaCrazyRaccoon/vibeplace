/**
 * Tailwind v3 config — reconstructed for the openplace rebuild.
 * All colors reference the HSL-channel CSS variables in src/index.css
 * (semantic tokens + shadcn aliases), themed via data-theme on <html>.
 */
import animate from "tailwindcss-animate";

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["selector", '[data-theme="dark"]'],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        /* Semantic tokens (design.md §Color system) */
        surface: {
          DEFAULT: "hsl(var(--surface) / <alpha-value>)",
          raised: "hsl(var(--surface-raised) / <alpha-value>)",
          sunken: "hsl(var(--surface-sunken) / <alpha-value>)",
        },
        text: {
          DEFAULT: "hsl(var(--text) / <alpha-value>)",
          muted: "hsl(var(--text-muted) / <alpha-value>)",
        },
        border: "hsl(var(--border) / <alpha-value>)",
        link: "hsl(var(--link) / <alpha-value>)",
        primary: {
          DEFAULT: "hsl(var(--primary) / <alpha-value>)",
          foreground: "hsl(var(--primary-foreground) / <alpha-value>)",
        },
        focus: "hsl(var(--focus) / <alpha-value>)",
        success: {
          DEFAULT: "hsl(var(--success) / <alpha-value>)",
          bg: "hsl(var(--success-bg) / <alpha-value>)",
        },
        warning: {
          DEFAULT: "hsl(var(--warning) / <alpha-value>)",
          bg: "hsl(var(--warning-bg) / <alpha-value>)",
        },
        danger: {
          DEFAULT: "hsl(var(--danger) / <alpha-value>)",
          bg: "hsl(var(--danger-bg) / <alpha-value>)",
          text: "hsl(var(--danger-text) / <alpha-value>)",
        },
        info: {
          bg: "hsl(var(--info-bg) / <alpha-value>)",
        },
        overlay: "hsl(var(--overlay) / <alpha-value>)",
        "map-control-bg": "hsl(var(--map-control-bg) / <alpha-value>)",
        "map-control-text": "hsl(var(--map-control-text) / <alpha-value>)",
        "table-row-hover": "hsl(var(--table-row-hover) / <alpha-value>)",

        /* shadcn/ui aliases */
        background: "hsl(var(--background) / <alpha-value>)",
        foreground: "hsl(var(--foreground) / <alpha-value>)",
        card: {
          DEFAULT: "hsl(var(--card) / <alpha-value>)",
          foreground: "hsl(var(--card-foreground) / <alpha-value>)",
        },
        popover: {
          DEFAULT: "hsl(var(--popover) / <alpha-value>)",
          foreground: "hsl(var(--popover-foreground) / <alpha-value>)",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary) / <alpha-value>)",
          foreground: "hsl(var(--secondary-foreground) / <alpha-value>)",
        },
        muted: {
          DEFAULT: "hsl(var(--muted) / <alpha-value>)",
          foreground: "hsl(var(--muted-foreground) / <alpha-value>)",
        },
        accent: {
          DEFAULT: "hsl(var(--accent) / <alpha-value>)",
          foreground: "hsl(var(--accent-foreground) / <alpha-value>)",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive) / <alpha-value>)",
          foreground: "hsl(var(--destructive-foreground) / <alpha-value>)",
        },
        input: "hsl(var(--input) / <alpha-value>)",
        ring: "hsl(var(--ring) / <alpha-value>)",
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      boxShadow: {
        /* Floating map panels / popovers */
        panel:
          "0 8px 24px -8px hsl(var(--overlay) / 0.35), 0 2px 8px -2px hsl(var(--overlay) / 0.2)",
      },
    },
  },
  // A tap leaves no stuck hover style: hover: applies only where the device can hover.
  future: { hoverOnlyWhenSupported: true },
  plugins: [animate],
};
