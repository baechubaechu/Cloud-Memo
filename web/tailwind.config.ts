import type { Config } from "tailwindcss";
import palette from "tailwindcss/colors";
import plugin from "tailwindcss/plugin";
import { COMPACT_QUERY, PANEL_OVERLAY_QUERY, TOUCH_QUERY } from "./src/components/memo/screenQueries";

/**
 * 밝은 화면의 색은 여기 적힌 값 그대로이고, 어두운 화면에서는 같은 이름의 변수가 덮어쓴다 (globals.css 의
 * data-theme="dark"). 그래서 화면 코드는 `bg-white`, `text-ink-900/55`, `text-red-700` 을 그대로 쓰면 되고
 * `dark:` 를 붙이지 않는다. 새 회색이 필요하면 `bg-[#…]` 대신 여기에 이름을 만든다.
 */
const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const themed = (name: string, light: string) => `rgb(var(--${name}, ${channels(light).join(" ")}) / <alpha-value>)`;
/** Tailwind 의 타입에는 없지만 문서에 있는, 투명도를 받아 색을 정하는 함수. */
const byOpacity = (color: (opacity: string) => string) =>
  (({ opacityValue }: { opacityValue?: string }) => color(opacityValue ?? "1")) as unknown as string;

// 색조: 옅은 바탕, 테두리, 진한 글자만 어두운 화면에서 뒤집는다. 흰 글자를 얹는 진한 바탕(500~800)은 그대로 쓴다.
// 여기에 없는 색조를 화면에 쓰려면 HUES 에 더한다.
const HUES = ["slate", "red", "amber", "yellow", "emerald", "green", "sky", "blue", "indigo", "violet", "rose"] as const;
const TEXT_SHADES = { 600: 400, 700: 300, 800: 300, 900: 200 } as const;
const TINTS = { bg: { 50: 0.14, 100: 0.24 }, line: { 100: 0.3, 200: 0.38, 300: 0.55 } } as const;
const DARK_SURFACE = channels("#33353b");

const hueColors = { bg: {}, line: {}, text: {} } as Record<"bg" | "line" | "text", Record<string, Record<string, string>>>;
const darkVars: Record<string, string> = {};
for (const hue of HUES) {
  const shades = palette[hue] as Record<string, string>;
  hueColors.text[hue] = { ...shades };
  for (const [shade, dark] of Object.entries(TEXT_SHADES)) {
    hueColors.text[hue][shade] = themed(`text-${hue}-${shade}`, shades[shade]);
    darkVars[`--text-${hue}-${shade}`] = channels(shades[dark]).join(" ");
  }
  for (const kind of ["bg", "line"] as const) {
    hueColors[kind][hue] = { ...shades };
    for (const [shade, amount] of Object.entries(TINTS[kind])) {
      hueColors[kind][hue][shade] = themed(`${kind}-${hue}-${shade}`, shades[shade]);
      const strong = channels(shades[500]);
      darkVars[`--${kind}-${hue}-${shade}`] = DARK_SURFACE.map((base, i) => Math.round(base + (strong[i] - base) * amount)).join(" ");
    }
  }
}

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
        ink: { 900: themed("ink-900", "#101727") },
        paper: themed("paper", "#fbfaf8"),
        panel: themed("panel", "#fafaf9"),
        inset: themed("inset", "#f8f8f7"),
        sidebar: themed("sidebar", "#f7f7f6"),
        // 빈 탭의 버튼처럼 노트 바탕 위에 놓이는 것.
        card: themed("card", "#f1f2f4"),
        "card-hover": themed("card-hover", "#e6e8ec"),
        ribbon: themed("ribbon", "#f4f4f3"),
        // 끝낸 할 일의 체크. 새 에디터의 네모(live/liveTheme.ts)도 같은 값이다.
        check: "#429479",
      },
      textColor: hueColors.text,
      borderColor: { ...hueColors.line, DEFAULT: themed("border", palette.gray[200]) },
      ringColor: hueColors.line,
      backgroundColor: {
        ...hueColors.bg,
        white: themed("surface", "#ffffff"),
        // 옅은 검정(5~10%)은 눌림 표시라 어두운 화면에서 흰색으로 바뀌고, 20% 부터는 창 뒤를 가리는 막이라 더 어두워진다.
        black: byOpacity((opacity) =>
          opacity.startsWith("var(") || opacity === "1" ? "rgb(var(--solid-hover, 0 0 0))"
            : Number(opacity) >= 0.2 ? `rgb(0 0 0 / calc(${opacity} + var(--scrim, 0)))`
              : `rgb(var(--tint, 0 0 0) / ${opacity})`),
        // 투명도 없이 쓰면 흰 글자를 얹는 단추 바탕이다.
        ink: {
          900: byOpacity((opacity) =>
            opacity.startsWith("var(") || opacity === "1" ? "rgb(var(--solid, 16 23 39))" : `rgb(var(--ink-900, 16 23 39) / ${opacity})`),
        },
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
  plugins: [plugin(({ addBase }) => addBase({ "@media screen": { ':root[data-theme="dark"]': darkVars } }))],
};

export default config;
