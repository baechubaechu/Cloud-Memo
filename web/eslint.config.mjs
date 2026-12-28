import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

const config = [
  { ignores: [".next/**", "out/**", "public/**", "next-env.d.ts"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // 첨부 이미지는 로그인 토큰으로 받아 blob 주소로 보여 준다 — next/image 를 쓸 수 없다.
      "@next/next/no-img-element": "off",
    },
  },
];

export default config;
