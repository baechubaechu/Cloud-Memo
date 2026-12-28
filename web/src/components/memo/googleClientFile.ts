// 구글 콘솔에서 받은 OAuth 클라이언트 JSON 읽기 (React·DOM 없음).

export type ClientFile = { id: string; secret: string; warning: string | null };

export function readClientFile(text: string, redirectUri: string): ClientFile {
  let data: { web?: Record<string, unknown>; installed?: unknown } | null = null;
  try {
    data = JSON.parse(text);
  } catch {
    // 아래에서 알린다
  }
  if (data?.installed) throw new Error("데스크톱 앱용 파일입니다. 구글에서 유형을 '웹 애플리케이션'으로 만든 뒤 그 파일을 골라 주세요.");
  const web = data?.web;
  if (typeof web?.client_id !== "string" || typeof web.client_secret !== "string") {
    throw new Error("구글 클라이언트 파일이 아닙니다. 구글에서 받은 JSON 파일을 골라 주세요.");
  }
  const uris = Array.isArray(web.redirect_uris) ? web.redirect_uris : [];
  return {
    id: web.client_id,
    secret: web.client_secret,
    warning: uris.includes(redirectUri)
      ? null
      : `이 파일에는 리디렉션 주소가 없습니다. 구글의 '승인된 리디렉션 URI'에 ${redirectUri} 를 넣었는지 확인한 뒤 연결하세요.`,
  };
}
