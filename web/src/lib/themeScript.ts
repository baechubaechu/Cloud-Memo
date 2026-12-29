export const STORAGE_KEY = "cloud_memo_theme";
export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** 첫 그림이 나오기 전에 <head> 에서 돈다. 화면이 밝게 번쩍였다가 어두워지지 않게 한다. */
export const THEME_SCRIPT = `(function(){var c=null;try{c=localStorage.getItem("${STORAGE_KEY}")}catch(e){}
document.documentElement.dataset.theme=c==="dark"||(c!=="light"&&matchMedia("${DARK_QUERY}").matches)?"dark":"light"})()`;
