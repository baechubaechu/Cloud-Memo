"use client";
// "화면 모드" 단추와 메뉴. 왼쪽 막대의 것은 메모 창을, 바탕화면 위젯의 것은 위젯만 바꾼다.

import {
  setThemeChoice, setWidgetThemeChoice, useThemeChoice, useWidgetThemeChoice, type ThemeChoice, type WidgetThemeChoice,
} from "@/lib/theme";
import { ChoiceMenu } from "./ChoiceMenu";
import { IconMoon } from "./Icons";

const CHOICES: Array<{ value: ThemeChoice; label: string }> = [
  { value: "system", label: "기기 설정대로" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];

const WIDGET_CHOICES: Array<{ value: WidgetThemeChoice; label: string }> = [{ value: "app", label: "메모 창과 같게" }, ...CHOICES];

export function ThemeButton(props: { className: string; labelClassName: string }) {
  return <ChoiceMenu icon={<IconMoon size={16} />} {...props} label="화면 모드" choices={CHOICES} choice={useThemeChoice()} onChoose={setThemeChoice} />;
}

export function WidgetThemeButton({ className }: { className: string }) {
  return (
    <ChoiceMenu icon={<IconMoon size={16} />} below className={className} labelClassName="sr-only" label="위젯 화면 모드"
      choices={WIDGET_CHOICES} choice={useWidgetThemeChoice()} onChoose={setWidgetThemeChoice} />
  );
}
