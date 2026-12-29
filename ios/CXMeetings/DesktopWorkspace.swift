import SwiftUI
import WebKit

enum DashboardOrigin {
  static var root: URL { Mini.base.deletingLastPathComponent() }

  static func matches(_ url: URL) -> Bool {
    url.scheme == root.scheme && url.host == root.host && url.port == root.port
      && url.user == nil && url.password == nil
  }

  static func reader(_ url: URL) -> Bool {
    matches(url)
      && url.path.range(
        of: #"^/present/(action/[a-zA-Z0-9_-]+|evidence/[0-9]+)/view$"#,
        options: .regularExpression) != nil
  }
}

/// The desktop dashboard itself, for everything the native screens leave out:
/// follow-up, drafts, publishing, Stage, evidence and Settings.
struct DesktopWorkspace: View {
  var session: String?
  var pane = ""
  @Binding var simple: Bool
  @State private var failed = false
  @State private var loading = true
  @State private var reload = UUID()
  @State private var reader: Reader?
  @Environment(\.palette) private var palette

  struct Reader: Identifiable {
    let url: URL
    var id: URL { url }
  }

  var body: some View {
    GeometryReader { geometry in
      ZStack {
        DesktopPage(
          spread: Spread.layout(geometry), simple: $simple,
          failed: $failed, loading: $loading, reader: $reader, session: session, pane: pane
        )
        .id(reload)
        .opacity(loading ? 0 : 1)
        if loading { ProgressView() }
        if failed {
          ContentUnavailableView {
            Label("Can’t reach the mini", systemImage: "macmini")
          } description: {
            Text("Check Tailscale and the mini. If a call was live, it may still be recording.")
          } actions: {
            Button("Try again") {
              failed = false
              loading = true
              reload = UUID()
            }.buttonStyle(GlassButton(compact: true))
          }.background(palette.background)
        }
      }
    }
    .background(palette.background.ignoresSafeArea())
    .navigationBarTitleDisplayMode(.inline)
    .sheet(item: $reader) { item in
      NavigationStack {
        DesktopPage(
          spread: nil, simple: .constant(false), failed: .constant(false),
          loading: .constant(false), reader: .constant(nil), document: item.url
        )
        .background(palette.background)
        .navigationTitle("Meeting card").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark") { reader = nil }
          }
        }
      }
      .privacySensitive()
    }
  }
}

/// The meeting's chat thread, with attachments, web answers and task drafts.
struct ChatSheet: View {
  let session: String?
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    NavigationStack {
      DesktopWorkspace(session: session, pane: "chat", simple: .constant(false))
        .navigationTitle("Chat")
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark") { dismiss() }
          }
        }
    }
    .presentationDetents([.large])
    .privacySensitive()
  }
}

private struct DesktopPage: UIViewRepresentable {
  let spread: Spread?
  @Binding var simple: Bool
  @Binding var failed: Bool
  @Binding var loading: Bool
  @Binding var reader: DesktopWorkspace.Reader?
  var document: URL?
  var session: String?
  var pane = ""
  @Environment(\.openURL) var openURL
  @Environment(\.dismiss) var dismiss

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    // Keep focus and theme across launches. The server marks meeting data
    // no-store. Card readers get neither persistent state nor native actions.
    if document == nil {
      config.userContentController.addScriptMessageHandler(
        context.coordinator, contentWorld: .page, name: "desktop")
    } else {
      config.websiteDataStore = .nonPersistent()
    }
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = context.coordinator
    web.uiDelegate = context.coordinator
    web.scrollView.keyboardDismissMode = .interactive
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.allowsLinkPreview = false
    web.isOpaque = false
    web.backgroundColor = .clear
    context.coordinator.load(web)
    return web
  }

  func updateUIView(_ web: WKWebView, context: Context) {
    let previous = context.coordinator.parent.spread
    context.coordinator.parent = self
    if previous != spread { context.coordinator.updateLayout(web) }
  }

  static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
    web.stopLoading()
    web.navigationDelegate = nil
    web.uiDelegate = nil
    web.configuration.userContentController.removeScriptMessageHandler(
      forName: "desktop", contentWorld: .page)
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate,
    WKScriptMessageHandlerWithReply
  {
    var parent: DesktopPage
    let client = Mini()
    init(_ parent: DesktopPage) { self.parent = parent }

    /// The fragment tells the page it sits inside native navigation.
    private var page: URL {
      var url = URLComponents(
        url: DashboardOrigin.root.appending(path: "present"), resolvingAgainstBaseURL: false)!
      if let session = parent.session, UUID(uuidString: session) != nil {
        url.queryItems = [.init(name: "session", value: session)]
      }
      url.fragment = "app" + (parent.pane.isEmpty ? "" : "-" + parent.pane)
      return url.url!
    }

    func load(_ web: WKWebView) {
      var request = URLRequest(url: parent.document ?? page)
      request.timeoutInterval = 20
      request.setValue("ios-desktop", forHTTPHeaderField: "X-CXMeetings")
      web.load(request)
    }

    func updateLayout(_ web: WKWebView) {
      guard parent.document == nil else { return }
      let layout = parent.spread
      web.evaluateJavaScript(
        """
        document.documentElement.style.setProperty('--left', '\(layout?.left ?? 260)px');
        document.documentElement.style.setProperty('--gap', '\(layout?.gap ?? 0)px');
        """)
    }

    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      guard let url = action.request.url else {
        decisionHandler(.cancel)
        return
      }
      if action.targetFrame?.isMainFrame == false {
        let embedded =
          url.scheme == "about" || url.scheme == "blob"
          || (DashboardOrigin.matches(url) && url.path.hasPrefix("/present/evidence/"))
        decisionHandler(embedded ? .allow : .cancel)
        return
      }
      if DashboardOrigin.matches(url), action.targetFrame != nil,
        parent.document == nil ? url.path == "/present" : url == parent.document
      {
        decisionHandler(.allow)
        return
      }
      decisionHandler(.cancel)
      guard action.sourceFrame.isMainFrame else { return }
      if DashboardOrigin.reader(url) {
        parent.reader = .init(url: url)
      } else if url.scheme == "cxtasks", url.host == "task", url.query == nil,
        url.path.range(of: #"^/[a-zA-Z0-9-]{1,80}$"#, options: .regularExpression) != nil
      {
        parent.openURL(url)
      } else if url.scheme == "https" && !DashboardOrigin.matches(url) {
        parent.openURL(url)
      }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      guard parent.document == nil else { return }
      updateLayout(webView)
      webView.evaluateJavaScript("!!(window.cxDuo && window.startSession)") { ok, _ in
        self.parent.failed = (ok as? Bool) != true
        self.parent.loading = false
      }
    }

    func webView(
      _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
      withError error: Error
    ) { fail(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
      fail(error)
    }
    func fail(_ error: Error) {
      guard (error as NSError).code != NSURLErrorCancelled else { return }
      parent.loading = false
      parent.failed = true
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load(webView) }

    func webView(
      _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
      initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void
    ) {
      guard frame.isMainFrame, parent.document == nil,
        let presenter = webView.window?.rootViewController,
        presenter.presentedViewController == nil
      else {
        completionHandler(false)
        return
      }
      let alert = UIAlertController(title: "CXMeetings", message: message, preferredStyle: .alert)
      alert.addAction(
        UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
      alert.addAction(
        UIAlertAction(title: "Continue", style: .default) { _ in completionHandler(true) })
      presenter.present(alert, animated: true)
    }

    func userContentController(
      _ userContentController: WKUserContentController,
      didReceive message: WKScriptMessage,
      replyHandler: @escaping @MainActor (Any?, String?) -> Void
    ) {
      guard let web = message.webView, message.frameInfo.isMainFrame,
        let url = web.url, DashboardOrigin.matches(url), url.path == "/present",
        message.frameInfo.securityOrigin.host == url.host,
        message.frameInfo.securityOrigin.port == url.port,
        message.frameInfo.securityOrigin.protocol == url.scheme,
        var body = message.body as? [String: Any], let action = body["action"] as? String
      else {
        replyHandler(nil, "Invalid dashboard")
        return
      }
      let setup = Setup(link: body["code"] as? String ?? "", minutes: body["minutes"] as? Int ?? 60)
      switch action {
      case "status":
        Task {
          await LiveStatus.shared.update(body)
          replyHandler(UserDefaults.standard.bool(forKey: "deadlineAlerts"), nil)
        }
        return
      case "alerts":
        Task {
          if UserDefaults.standard.bool(forKey: "deadlineAlerts") {
            UserDefaults.standard.set(false, forKey: "deadlineAlerts")
            replyHandler(false, nil)
          } else {
            replyHandler(await LiveStatus.shared.authorize(), nil)
          }
        }
        return
      case "simple":
        replyHandler(true, nil)
        parent.simple = true
        return
      case "close":
        replyHandler(true, nil)
        parent.dismiss()
        return
      case "draft":
        guard let id = body["id"] as? String, let uuid = UUID(uuidString: id),
          let url = URL(string: "cxmail://draft/" + uuid.uuidString.lowercased())
        else {
          replyHandler(false, nil)
          return
        }
        parent.openURL(url) { opened in replyHandler(opened, nil) }
        return
      case "open":
        if let url = setup.url { parent.openURL(url) }
        replyHandler(setup.url != nil, nil)
        return
      case "start":
        guard setup.code != nil, body["consent"] as? Bool == true,
          [2, 15, 30, 60, 90, 120].contains(setup.minutes)
        else {
          replyHandler(nil, "Invalid meeting")
          return
        }
        body["informed"] = true
        body["desktop"] = true
      case "stop":
        guard let id = body["id"] as? String, UUID(uuidString: id) != nil else {
          replyHandler(nil, "Invalid session")
          return
        }
        body = ["id": id]
      default:
        replyHandler(nil, "Unsupported action")
        return
      }
      guard let presenter = web.window?.rootViewController, presenter.presentedViewController == nil
      else {
        replyHandler(false, nil)
        return
      }
      let starting = action == "start"
      let alert = UIAlertController(
        title: starting ? "Join \(setup.code ?? "") on the mini?" : "Stop and leave on the mini?",
        message: starting
          ? "Up to \(setup.minutes) minutes, muted. Confirm everyone knows about transcription and AI. Meeting text and selected context go to Claude. History syncs to your Mac. Notes are stored with the meeting."
          : "Your Duo stays in Google Meet. CXMeetings will finish the notes and review.",
        preferredStyle: .alert)
      alert.addAction(
        UIAlertAction(title: "Cancel", style: .cancel) { _ in replyHandler(false, nil) })
      alert.addAction(
        UIAlertAction(
          title: starting ? "Participants informed — Start" : "Stop and leave",
          style: starting ? .default : .destructive
        ) { _ in
          Task { @MainActor in
            do {
              _ = try await self.client.send("desktop/" + action, body: body)
              replyHandler(true, nil)
            } catch { replyHandler(nil, "Could not confirm the request") }
          }
        })
      presenter.present(alert, animated: true)
    }
  }
}
