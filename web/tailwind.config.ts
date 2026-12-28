import type { Config } from "tailwindcss";
import { COMPACT_QUERY, PANEL_OVERLAY_QUERY, TOUCH_QUERY } from "./src/components/memo/screenQueries";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      // 뒤에 있는 것이 이긴다: compact 가 panelover 보다 뒤여야 한다.
      screens: {
        touch: { raw: TOUCH_QUERY },
        panelover: { raw: PANEL_OVERLAY_QUERY },
        compact: { raw: COMPACT_QUERY },
        // 바탕화면 위젯을 가로로 넓게 키운 상태.
        wide: { raw: "(min-width: 560px) and (min-aspect-ratio: 11/10)" },
      },
      colors: {
        ink: { 950: "#0b1020", 900: "#101727", 800: "#1a2438" },
        paper: "#fbfaf8",
      },
      fontFamily: {
        sans: ["var(--font-ui)", "system-ui", "Segoe UI", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      boxShadow: {
        pane: "0 1px 0 rgba(16,23,43,.06), 0 8px 30px rgba(11,15,34,.06)",
      },
    },
  },
  plugins: [],
};

export default config;
