#if DEBUG
import Foundation

/// Offline UI fixture for `-one-chat-preview`: answers the exchange and side-job
/// reads from `OneChatPreviewPages.json`, and refuses every other request.
final class OneChatPreviewProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let path = request.url?.path ?? ""
        let key = path.contains("/exchange/") ? "exchange" : path.split(separator: "/").dropFirst(2).first.map(String.init) ?? ""
        guard let url = Bundle.main.url(forResource: "OneChatPreviewPages", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let pages = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let page = pages[key],
              let body = try? JSONSerialization.data(withJSONObject: page) else {
            client?.urlProtocol(self, didFailWithError: URLError(.resourceUnavailable))
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
#endif
