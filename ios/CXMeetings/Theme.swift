import CoreText
import SwiftUI
import UIKit

/// The Mac's colors. The mini sends the vault palette the desktop wears. These
/// defaults are that palette, for a launch before the mini answers.
///
/// Corners: capsule for controls, 12 for fields, 20 for cards, 28 for the hero.
struct Palette: Equatable {
  var background = Color(rgb: [26, 26, 26])
  var card = Color(rgb: [34, 35, 34])
  var raised = Color(rgb: [50, 50, 48])
  var line = Color(rgb: [50, 50, 48])
  var text = Color(rgb: [217, 217, 207])
  var secondary = Color(rgb: [152, 153, 141])
  var faint = Color(rgb: [133, 133, 127])
  var accent = Color(rgb: [255, 69, 58])
  var onAccent = Color(rgb: [26, 26, 26])
  let done = Color(rgb: [143, 194, 138])
  let current = Color(rgb: [217, 178, 106])
  var light = false

  init() {}
  init(_ look: Appearance) {
    func value(_ name: String) -> [Double]? {
      let rgb = (look.tokens[name] ?? "").split(separator: " ").compactMap { Double($0) }
      return rgb.count == 3 ? rgb : nil
    }
    light = look.mode == "light"
    // The vault's text colors are tuned for a Mac at arm's length. On the
    // phone they move a step away from the background.
    func stronger(_ rgb: [Double]?, _ amount: Double) -> Color? {
      let edge = light ? 0.0 : 255.0
      return rgb.map { Color(rgb: $0.map { $0 + (edge - $0) * amount }) }
    }
    func plain(_ name: String) -> Color? { value(name).map { Color(rgb: $0) } }
    background = plain("bg-primary") ?? background
    card = plain("bg-elevated") ?? card
    raised = plain("border-default") ?? raised
    line = plain("border-default") ?? line
    text = stronger(value("text-primary"), 0.35) ?? text
    secondary = plain("text-secondary") ?? secondary
    faint = stronger(value("text-muted"), 0.18) ?? faint
    accent = plain("accent") ?? accent
    onAccent = plain("accent-ink") ?? onAccent
  }
}

extension Color {
  fileprivate init(rgb: [Double]) {
    self.init(.sRGB, red: rgb[0] / 255, green: rgb[1] / 255, blue: rgb[2] / 255)
  }
}

extension EnvironmentValues {
  @Entry var palette = Palette()
}

/// JetBrains Mono at the few sizes the app uses. Each follows Dynamic Type.
extension Font {
  static let display = mono(30, .semibold, .largeTitle)
  static let hero = mono(25, .semibold, .title)
  static let say = mono(23, .medium, .title2)
  static let heading = mono(18, .semibold, .title3)
  static let reading = mono(15, .regular, .body)
  static let strong = mono(15, .semibold, .body)
  static let small = mono(13, .regular, .footnote)
  static let smallStrong = mono(13, .semibold, .footnote)
  static let tiny = mono(12, .regular, .caption)

  private static func mono(_ size: CGFloat, _ weight: Font.Weight, _ style: TextStyle) -> Font {
    .custom(Typeface.name(weight), size: size, relativeTo: style)
  }
}

enum Typeface {
  static func name(_ weight: Font.Weight) -> String {
    switch weight {
    case .semibold: "JetBrainsMono-SemiBold"
    case .medium: "JetBrainsMono-Medium"
    default: "JetBrainsMono-Regular"
    }
  }

  /// The same web fonts the dashboard uses. Core Text reads WOFF2 directly.
  @MainActor static func register() {
    let files = Bundle.main.urls(forResourcesWithExtension: "woff2", subdirectory: nil) ?? []
    CTFontManagerRegisterFontURLs(files as CFArray, .process, true, nil)
    func font(_ size: CGFloat, _ weight: Font.Weight, _ style: UIFont.TextStyle) -> UIFont {
      let base =
        UIFont(name: name(weight), size: size) ?? .systemFont(ofSize: size, weight: .semibold)
      return UIFontMetrics(forTextStyle: style).scaledFont(for: base)
    }
    let bar = UINavigationBar.appearance()
    bar.titleTextAttributes = [.font: font(15, .semibold, .headline)]
    bar.largeTitleTextAttributes = [.font: font(30, .semibold, .largeTitle)]
    let tabs = UISegmentedControl.appearance()
    // “Transcript” needs more room than “To do”.
    tabs.apportionsSegmentWidthsByContent = true
    tabs.setTitleTextAttributes([.font: font(13, .regular, .footnote)], for: .normal)
    tabs.setTitleTextAttributes([.font: font(13, .semibold, .footnote)], for: .selected)
  }
}

/// The one red button on a screen.
struct PrimaryButton: ButtonStyle {
  var compact = false
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var enabled
  @Environment(\.dynamicTypeSize) private var type
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(compact ? .smallStrong : .strong)
      .lineLimit(type.isAccessibilitySize ? 3 : 1).minimumScaleFactor(0.8)
      .multilineTextAlignment(.center).padding(.vertical, type.isAccessibilitySize ? 8 : 0)
      .foregroundStyle(palette.onAccent)
      .padding(.horizontal, compact ? 18 : 22)
      .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? 44 : 50)
      .background(palette.accent, in: .capsule)
      .contentShape(.capsule)
      .opacity(enabled ? 1 : 0.4)
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

struct GlassButton: ButtonStyle {
  var compact = false
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var enabled
  @Environment(\.dynamicTypeSize) private var type
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(compact ? .smallStrong : .strong)
      .lineLimit(type.isAccessibilitySize ? 3 : 1)
      .multilineTextAlignment(.center).padding(.vertical, type.isAccessibilitySize ? 8 : 0)
      .foregroundStyle(palette.text)
      .padding(.horizontal, compact ? 15 : 22)
      .frame(minHeight: compact ? 44 : 50)
      .glassEffect(.regular.interactive(), in: .capsule)
      .contentShape(.capsule)
      .opacity(enabled ? 1 : 0.45)
  }
}

/// A word or a symbol on its own that is still a full-size touch target.
struct TapButton: ButtonStyle {
  var edge = Alignment.center
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .frame(minWidth: 44, minHeight: 44, alignment: edge).contentShape(.rect)
      .opacity(!enabled ? 0.4 : configuration.isPressed ? 0.5 : 1)
  }
}

/// A row that answers a touch with its background, not with motion.
struct RowButton: ButtonStyle {
  @Environment(\.palette) private var palette
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(.rect)
      .background {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(palette.card.opacity(configuration.isPressed ? 1 : 0))
          .padding(.horizontal, -10)
      }
  }
}

struct Panel<Content: View>: View {
  @Environment(\.palette) private var palette
  @ViewBuilder var content: Content
  var body: some View {
    content
      .padding(18)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(palette.card, in: .rect(cornerRadius: 20, style: .continuous))
  }
}

private struct Floor: ViewModifier {
  @Environment(\.palette) private var palette
  func body(content: Content) -> some View {
    content.frame(maxWidth: .infinity).padding(.top, 6).background {
      VStack(spacing: 0) {
        LinearGradient(
          colors: [palette.background.opacity(0), palette.background], startPoint: .top, endPoint: .bottom
        ).frame(height: 28)
        palette.background
      }
      .padding(.top, -28).ignoresSafeArea(edges: .bottom).allowsHitTesting(false)
    }
  }
}

struct Rule: View {
  @Environment(\.palette) private var palette
  var body: some View { palette.line.frame(height: 0.7).accessibilityHidden(true) }
}

struct Caption: View {
  let text: String
  @Environment(\.palette) private var palette
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text).font(.smallStrong).foregroundStyle(palette.secondary)
      .accessibilityAddTraits(.isHeader)
  }
}

/// The recording mark. It moves only while the mini hears the call.
struct Waveform: View {
  var active: Bool
  var height: CGFloat = 18
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var still
  private static let rest: [CGFloat] = [0.4, 0.85, 0.55, 0.95, 0.35]
  var body: some View {
    TimelineView(.animation(minimumInterval: 0.08, paused: !active || still)) { context in
      let time = context.date.timeIntervalSinceReferenceDate
      HStack(spacing: height / 6) {
        ForEach(0..<5, id: \.self) { i in
          let wave = 0.62 + 0.38 * sin(time * (3.1 + Double(i) * 0.7) + Double(i) * 1.9)
          Capsule()
            .fill(active ? palette.accent : palette.faint)
            .frame(
              width: height / 6,
              height: height * Self.rest[i] * (active && !still ? wave : active ? 1 : 0.45))
        }
      }
      .frame(height: height)
    }
    .accessibilityHidden(true)
  }
}

extension String {
  /// As much as fits when the mini counts it, and never half a character.
  func fitting(_ units: Int) -> String {
    var text = self
    while text.utf16.count > units { text.removeLast() }
    return text
  }
}

/// What a screen says when it has nothing to show. The system view sets its words
/// in San Francisco unless each one names its font.
struct EmptyNote: View {
  @Environment(\.palette) private var palette
  let title: String
  let symbol: String
  let message: String
  let retry: (() -> Void)?
  init(_ title: String, symbol: String, _ message: String, retry: (() -> Void)? = nil) {
    self.title = title
    self.symbol = symbol
    self.message = message
    self.retry = retry
  }
  var body: some View {
    ContentUnavailableView {
      Label {
        Text(title).font(.heading).foregroundStyle(palette.text)
      } icon: {
        Image(systemName: symbol).foregroundStyle(palette.secondary)
      }
    } description: {
      Text(message).font(.small).foregroundStyle(palette.secondary)
    } actions: {
      if let retry { Button("Try again", action: retry).buttonStyle(GlassButton(compact: true)) }
    }
  }
}

extension View {
  /// Long lines are hard to read across the open Duo.
  func column(_ width: CGFloat = 640) -> some View {
    frame(maxWidth: width, alignment: .leading).frame(maxWidth: .infinity)
  }

  /// Controls that stay at the bottom while the page fades out above them.
  func floor(@ViewBuilder _ bar: () -> some View) -> some View {
    let bar = bar()
    return safeAreaInset(edge: .bottom, spacing: 0) { bar.modifier(Floor()) }
  }
}
