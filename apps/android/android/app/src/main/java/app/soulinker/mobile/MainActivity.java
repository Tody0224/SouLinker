package app.soulinker.mobile;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.HashMap;
import java.util.Map;

/**
 * Activity principal do SouLinker Android.
 * Injeta cabeçalhos COOP/COEP nas respostas locais do WebView para habilitar
 * SharedArrayBuffer e execução multithread dos núcleos WebAssembly (mGBA / Tela Dupla).
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.setWebViewClient(new BridgeWebViewClient(this.bridge) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    WebResourceResponse response = super.shouldInterceptRequest(view, request);
                    if (response != null) {
                        Map<String, String> headers = response.getResponseHeaders() != null
                            ? new HashMap<>(response.getResponseHeaders())
                            : new HashMap<>();
                        headers.put("Cross-Origin-Opener-Policy", "same-origin");
                        headers.put("Cross-Origin-Embedder-Policy", "require-corp");
                        headers.put("Cross-Origin-Resource-Policy", "same-origin");
                        response.setResponseHeaders(headers);
                    }
                    return response;
                }
            });
        }
    }
}
