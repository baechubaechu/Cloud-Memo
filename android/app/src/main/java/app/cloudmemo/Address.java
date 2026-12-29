package app.cloudmemo;

import android.net.Uri;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** 주소와 파일 종류를 다듬는 작은 함수들. */
final class Address {
    private Address() { }

    /**
     * 적은 주소를 "https://host[:port]" 로 다듬는다. 쓸 수 없으면 null.
     * http 는 시험 빌드에서만 받는다. 노트를 기기에 보관하는 암호화는 https 에서만 켜진다.
     */
    static String clean(String typed, boolean allowHttp) {
        if (typed == null) return null;
        String text = typed.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "https://" + text;
        Uri url = Uri.parse(text);
        String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase(Locale.ROOT);
        String host = url.getHost();
        if (host == null || host.isEmpty() || url.getUserInfo() != null) return null;
        if (!scheme.equals("https") && !(allowHttp && scheme.equals("http"))) return null;
        if (!host.matches("[A-Za-z0-9.-]+")) return null;
        int port = url.getPort();
        return scheme + "://" + host.toLowerCase(Locale.ROOT) + (port > 0 ? ":" + port : "");
    }

    /** 그 주소의 "scheme://host[:port]". 웹 주소가 아니면 null. */
    static String origin(Uri url) {
        String scheme = url.getScheme();
        String host = url.getHost();
        if (scheme == null || host == null) return null;
        scheme = scheme.toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) return null;
        int port = url.getPort();
        return scheme + "://" + host.toLowerCase(Locale.ROOT) + (port > 0 ? ":" + port : "");
    }

    /** 화면의 accept 값("image/*", ".pdf,audio/*" 등)에서 파일 고르기에 넘길 종류만 고른다. 없으면 모든 파일. */
    static String[] mimeTypes(String[] accept) {
        List<String> types = new ArrayList<>();
        if (accept != null) {
            for (String entry : accept) {
                if (entry == null) continue;
                for (String part : entry.split(",")) {
                    String type = part.trim().toLowerCase(Locale.ROOT);
                    if (type.matches("[a-z0-9.+*-]+/[a-z0-9.+*-]+") && !types.contains(type)) types.add(type);
                    // ".pdf" 같은 확장자가 섞여 있으면 종류로 좁힐 수 없다.
                    else if (!type.isEmpty() && !types.contains(type)) return new String[] {"*/*"};
                }
            }
        }
        return types.isEmpty() ? new String[] {"*/*"} : types.toArray(new String[0]);
    }
}
