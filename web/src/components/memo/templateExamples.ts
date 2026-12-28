// 템플릿 관리창에서 골라 넣는 조각과 데일리 예시.

import type { TemplateBody } from "@/lib/api";

/** 같은 폴더의 지난 날짜 노트만 본다. format 은 그 노트들의 제목 형식. */
const carryOver = (format: string) => `<%*
// 최근 7일 안에서 가장 가까운 날의 노트를 찾아, 못 끝낸 할 일을 가져옵니다.
for (let i = 1; i <= 7; i++) {
  const day = tp.file.folder(true) + "/" + tp.date.now("${format}", -i)
  if (await tp.file.exists(day)) {
    const lines = (await tp.file.include(day)).split("\\n")
    tR += lines.filter((line) => /^\\s*[-*] \\[ \\] \\S/.test(line)).map((line) => line + "\\n").join("")
    break
  }
}
-%>
`;

export const TEMPLATE_SNIPPETS: Array<{ group: string; items: Array<{ label: string; text: string }> }> = [
  {
    group: "날짜와 시간",
    items: [
      { label: "오늘 · 2026-01-02", text: "{{date}}" },
      { label: "오늘 · 2026년 1월 2일 금요일", text: "{{date:YYYY년 M월 D일 dddd}}" },
      { label: "어제", text: "{{date-1d}}" },
      { label: "내일", text: "{{date+1d}}" },
      { label: "이번 주 월요일", text: '<% tp.date.weekday("YYYY-MM-DD", 1) %>' },
      { label: "지금 시각 · 09:30", text: "{{time}}" },
    ],
  },
  {
    group: "노트",
    items: [
      { label: "노트 제목", text: "{{title}}" },
      { label: "커서를 둘 자리", text: "<% tp.file.cursor() %>" },
      { label: "고른 글", text: "<% tp.file.selection() %>" },
      { label: "다른 템플릿 불러오기", text: '<% tp.file.include("템플릿 이름") %>' },
      { label: "지난 노트의 못 끝낸 할 일", text: carryOver("YYYY-MM-DD") },
    ],
  },
  {
    group: "물어보기",
    items: [
      { label: "글 입력받기", text: '<% tp.system.prompt("무엇을 적을까요?") %>' },
      { label: "목록에서 고르기", text: '<% tp.system.suggester(["업무", "개인"], ["업무", "개인"]) %>' },
      { label: "클립보드 붙여넣기", text: "<% tp.system.clipboard() %>" },
    ],
  },
  {
    group: "코드",
    items: [
      { label: "요일마다 다르게", text: '<%* if (moment().day() === 1) { %>\n- [ ] 주간 계획 세우기\n<%* } %>' },
      { label: "자바스크립트 실행", text: '<%*\ntR += "결과"\n%>' },
    ],
  },
];

export const dailyExample = (format = "YYYY-MM-DD"): Pick<TemplateBody, "name" | "title" | "content" | "daily" | "daily_auto"> => ({
  name: "데일리",
  title: format === "YYYY-MM-DD" ? "{{date}}" : `{{date:${format}}}`,
  content: `# {{date:YYYY년 M월 D일 dddd}}

## 할 일
${carryOver(format)}- [ ] <% tp.file.cursor() %>

## 기록
`,
  daily: true,
  daily_auto: true,
});
