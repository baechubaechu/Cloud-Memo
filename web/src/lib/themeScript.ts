export const STORAGE_KEY = "cloud_memo_theme";
/** 바탕화면 위젯만 따로 고른 값. 없으면 메모 창(STORAGE_KEY)과 같다. */
export const WIDGET_KEY = "cloud_memo_widget_theme";
export const WIDGET_PATH = "/widget";
export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** 첫 그림이 나오기 전에 <head> 에서 돈다. 화면이 밝게 번쩍였다가 어두워지지 않게 한다. */
export const THEME_SCRIPT = `(function(){var c=null;try{c=location.pathname.indexOf("${WIDGET_PATH}")===0&&localStorage.getItem("${WIDGET_KEY}")||localStorage.getItem("${STORAGE_KEY}")}catch(e){}
document.documentElement.dataset.theme=c==="dark"||(c!=="light"&&matchMedia("${DARK_QUERY}").matches)?"dark":"light"})()`;
