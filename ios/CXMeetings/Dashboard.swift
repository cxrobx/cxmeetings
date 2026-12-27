import SwiftUI
import WebKit

// Use the Mac's actual dashboard shell and stylesheet. The desktop controller
// depends on privileged localhost endpoints, so only the Duo controller runs.
// All assets, including the fonts and Markdown parser, ship inside the app.
struct DashboardPage {
  let html: String
  let script: String
  static let bundled = Result { try DashboardPage() }

  init(bundle: Bundle = .main) throws {
    func url(_ name: String) throws -> URL {
      guard let url = bundle.url(forResource: name, withExtension: nil) else {
        throw CocoaError(.fileNoSuchFile)
      }
      return url
    }
    func read(_ name: String) throws -> String {
      try String(contentsOf: url(name), encoding: .utf8)
    }
    var fonts = try read("fonts.css")
    for file in bundle.urls(forResourcesWithExtension: "woff2", subdirectory: nil) ?? [] {
      let data = try Data(contentsOf: file)
      fonts = fonts.replacingOccurrences(
        of: "/vendor/fonts/" + file.lastPathComponent,
        with: "data:font/woff2;base64," + data.base64EncodedString())
    }
    let template = try read("dashboard.html")
    guard let start = template.range(of: "<body>"),
      let end = template.range(of: "<script>@@SCRIPT@@</script>"),
      start.upperBound < end.lowerBound,
      !fonts.contains("/vendor/fonts/")
    else { throw CocoaError(.fileReadCorruptFile) }
    let body = String(template[start.upperBound..<end.lowerBound])
      .replacingOccurrences(of: #"\s+on\w+="[^"]*""#, with: "", options: .regularExpression)
    html = try """
    <!doctype html><html lang="en" data-theme="dark"><head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
    <style>\(fonts)\n\(read("dashboard.css"))\n\(read("duo.css"))</style>
    </head><body>\(body)\(read("duo.html"))</body></html>
    """
    script = try ["marked.min.js", "purify.min.js", "duo.js"].map(read).joined(separator: "\n;\n")
  }
}

private struct Snapshot: Encodable {
  let online: Bool
  let offline: String?
  let account: String?
  let item: Meeting?
  let library: [Meeting]
  let replies: [Card]
  let command: String?
  let pending: String?
  let loading: String?
  let spread: Spread?
  let appearance: Appearance?
  let theme: String?

  @MainActor init(_ store: Store, spread: Spread?) {
    online = store.online
    offline = store.offline
    account = store.status?.account
    item = store.active ?? store.selected
    library = item == nil ? store.meetings : []
    replies = store.replies
    command = store.command
    pending = store.questionPending?.rawValue
    loading = store.loadingID
    self.spread = spread
    appearance = store.appearance
    theme = store.theme
  }
}

@MainActor struct Dashboard: UIViewRepresentable {
  let store: Store
  let spread: Spread?
  @Binding var confirmation: Decision?
  @Environment(\.openURL) private var openURL

  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let controller = config.userContentController
    controller.add(context.coordinator, contentWorld: .defaultClient, name: "duo")
    let view = WKWebView(frame: .zero, configuration: config)
    view.navigationDelegate = context.coordinator
    view.isOpaque = false
    view.scrollView.contentInsetAdjustmentBehavior = .never
    view.scrollView.keyboardDismissMode = .interactive
    view.allowsLinkPreview = false
    do {
      let page = try DashboardPage.bundled.get()
      controller.addUserScript(
        WKUserScript(
          source: page.script, injectionTime: .atDocumentEnd,
          forMainFrameOnly: true, in: .defaultClient))
      view.loadHTMLString(page.html, baseURL: nil)
    } catch { Task { context.coordinator.failed() } }
    return view
  }
  func updateUIView(_ view: WKWebView, context: Context) {
    context.coordinator.parent = self
    let snapshot = Snapshot(store, spread: spread)
    context.coordinator.update(snapshot, view)
  }
  static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "duo", contentWorld: .defaultClient)
    view.navigationDelegate = nil
  }

  @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    var parent: Dashboard
    private var ready = false
    private var last: String?
    private let encoder: JSONEncoder = {
      let e = JSONEncoder()
      e.outputFormatting = .sortedKeys
      return e
    }()
    init(_ parent: Dashboard) { self.parent = parent }
    func failed() {
      parent.store.displayFailed = true
      parent.store.error =
        "The dashboard couldn’t load. Reload to reconnect. A live call may still be recording."
    }
    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      decisionHandler(
        action.request.url?.absoluteString == "about:blank"
          && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      ready = false
      last = nil
      if let page = try? DashboardPage.bundled.get() {
        webView.loadHTMLString(page.html, baseURL: nil)
      } else {
        failed()
      }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      ready = true
      update(Snapshot(parent.store, spread: parent.spread), webView)
    }
    fileprivate func update(_ snapshot: Snapshot, _ view: WKWebView) {
      guard ready, let data = try? encoder.encode(snapshot),
        let value = String(data: data, encoding: .utf8), value != last
      else { return }
      last = value
      view.callAsyncJavaScript(
        "window.duoUpdate(JSON.parse(value))", arguments: ["value": value],
        in: nil, in: .defaultClient
      ) { [weak self] result in
        if case .failure = result, self?.ready == true { self?.failed() }
      }
    }

    func userContentController(
      _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
    ) {
      guard message.frameInfo.isMainFrame,
        let body = message.body as? [String: Any],
        let action = body["action"] as? String
      else { return }
      let store = parent.store
      let id = body["id"] as? String
      switch action {
      case "refresh":
        Task {
          await store.refresh(library: true)
          await store.loadAppearance()
        }
      case "theme":
        store.theme = store.theme != nil ? nil : (store.light ? "dark" : "light")
      case "open":
        guard store.active == nil, let record = store.meetings.first(where: { $0.id == id }) else {
          return
        }
        Task { await store.open(record) }
      case "meet", "start":
        guard store.active == nil, store.selected == nil, let link = body["link"] as? String else {
          return
        }
        var draft = Setup(link: link)
        guard let url = draft.url else {
          store.error = "Enter a Google Meet link or its 10-letter code."
          return
        }
        if action == "meet" {
          parent.openURL(url)
          return
        }
        guard store.online, store.command == nil,
          let minutes = body["minutes"] as? Int, [2, 15, 30, 60, 90, 120].contains(minutes)
        else { return }
        draft.title = body["title"] as? String ?? ""
        draft.attendees = body["attendees"] as? String ?? ""
        draft.agenda = body["agenda"] as? String ?? ""
        draft.minutes = minutes
        draft.save = body["save"] as? Bool == true
        parent.confirmation = .start(draft)
      default:
        guard let item = store.active ?? store.selected, item.id == id else { return }
        switch action {
        case "back" where store.active == nil:
          store.selected = nil
          store.replies = []
        case "copy":
          UIPasteboard.general.setItems(
            [["public.utf8-plain-text": item.transcript]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(300)])
        case "stop" where store.active != nil:
          if item.live {
            parent.confirmation = .stop(item.id)
          } else if item.phase == "joining" {
            Task { await store.control("stop") }
          }
        case "clear" where item.ended:
          if (item.save != true || item.saveError == true) && item.words > 0 {
            parent.confirmation = .clear(item.id)
          } else {
            Task { await store.control("clear") }
          }
        case "pause", "resume":
          if item.live { Task { await store.control(action) } }
        case "coach":
          guard let name = body["kind"] as? String, let kind = CoachAction(rawValue: name),
            store.questionPending == nil, kind != .suggest || item.live
          else { return }
          let text = (body["question"] as? String ?? "").trimmingCharacters(
            in: .whitespacesAndNewlines)
          if kind == .ask && text.isEmpty { return }
          parent.confirmation = .coach(item.id, kind, text)
        default: break
        }
      }
    }
  }
}
