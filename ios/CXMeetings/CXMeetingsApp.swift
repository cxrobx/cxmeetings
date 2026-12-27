import SwiftUI

extension Color {
  static let canvas = Color(red: 28 / 255, green: 26 / 255, blue: 23 / 255)
  static let pane = Color(red: 35 / 255, green: 32 / 255, blue: 28 / 255)
  static let surface = Color(red: 42 / 255, green: 39 / 255, blue: 34 / 255)
  static let signal = Color(red: 1, green: 69 / 255, blue: 58 / 255)
  static let sage = Color(red: 139 / 255, green: 209 / 255, blue: 169 / 255)
}
struct Primary: ButtonStyle {
  @Environment(\.isEnabled) var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.headline).frame(maxWidth: .infinity).frame(minHeight: 50)
      .foregroundStyle(.black).background(Color.signal, in: .rect(cornerRadius: 14))
      .opacity(enabled ? configuration.isPressed ? 0.7 : 1 : 0.43)
  }
}
struct Kicker: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text.uppercased()).font(.caption2.weight(.bold)).tracking(1.1).foregroundStyle(.secondary)
  }
}
struct Spread {
  let left: CGFloat
  let gap: CGFloat
  static func resolve(size: CGSize, fold: CGRect?) -> Spread? {
    guard size.width >= 740, size.height >= 490 else { return nil }
    if let fold, fold.height > fold.width, fold.minX >= 310, size.width - fold.maxX >= 310 {
      return Spread(left: fold.minX, gap: max(1, fold.width))
    }
    return Spread(left: floor(size.width * 0.47), gap: 1)
  }
  static func layout(_ proxy: GeometryProxy) -> Spread? {
    if #available(iOS 27.1, *) {
      return resolve(size: proxy.size, fold: proxy.reservedRegions(kind: .division).first?.frame)
    }
    return resolve(size: proxy.size, fold: nil)
  }
}

@main struct CXMeetingsApp: App {
  @State private var store: Store = {
    #if DEBUG && targetEnvironment(simulator)
      if CommandLine.arguments.contains("--fixtures") || NSClassFromString("XCTestCase") != nil {
        return Store(api: Fixtures())
      }
    #endif
    return Store(api: Mini())
  }()
  @Environment(\.scenePhase) var scene
  var body: some Scene {
    WindowGroup {
      Root(store: store)
        .preferredColorScheme(.dark).tint(.signal)
        .overlay {
          if scene != .active { Color.canvas.ignoresSafeArea().overlay { Image("MeetingsMark") } }
        }
        .task(id: scene) {
          guard scene == .active else { return }
          await store.refresh(library: true)
          while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(store.active == nil ? 8 : 1))
            guard !Task.isCancelled else { return }
            await store.refresh()
          }
        }
    }
  }
}

struct Root: View {
  @Bindable var store: Store
  @State private var query = ""
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        if store.selected != nil && store.active == nil {
          Button {
            store.selected = nil
            store.replies = []
          } label: {
            Image(systemName: "chevron.left").font(.title3.weight(.semibold)).frame(
              width: 34, height: 44)
          }
          .accessibilityLabel("Back to meetings")
        } else {
          Image("MeetingsMark").resizable().scaledToFit().frame(width: 40, height: 42)
            .accessibilityHidden(true)
        }
        Text("CXMeetings").font(.title3.bold()).tracking(-0.6)
        Spacer()
        HStack(spacing: 6) {
          Circle().fill(store.online ? Color.sage : Color.orange).frame(width: 7, height: 7)
          Text(store.online ? "Mac mini" : store.offline != nil ? "Offline" : "Connecting").font(
            .caption.weight(.medium))
        }.foregroundStyle(.secondary)
      }.padding(.horizontal, 16).frame(minHeight: 59)
      Divider()
      if let warning = store.offline {
        HStack {
          Text(warning).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
          Button("Retry") { Task { await store.refresh(library: true) } }.font(.footnote.bold())
            .disabled(store.refreshing)
        }.foregroundStyle(.orange).padding(14).background(.orange.opacity(0.09))
      }
      GeometryReader { proxy in
        let spread = Spread.layout(proxy)
        if let item = store.active ?? store.selected {
          Dashboard(store: store, item: item, spread: spread).id(item.id)
        } else if let spread {
          HStack(spacing: 0) {
            LibraryView(store: store, query: $query, compact: false).frame(width: spread.left)
            Color.white.opacity(0.09).frame(width: spread.gap)
            SetupView(store: store, embedded: true)
          }
        } else {
          LibraryView(store: store, query: $query, compact: true)
        }
      }
    }
    .background(Color.canvas.ignoresSafeArea())
    .sheet(isPresented: $store.showingSetup, onDismiss: { store.draft.informed = false }) {
      SetupView(store: store, embedded: false).presentationBackground(Color.canvas)
    }
    .alert(
      "CXMeetings",
      isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(store.error ?? "")
    }
  }
}

struct LibraryView: View {
  @Bindable var store: Store
  @Binding var query: String
  let compact: Bool
  private var results: [Meeting] {
    store.meetings.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
  }
  private func group(_ date: Date) -> String {
    if Calendar.current.isDateInToday(date) { return "Today" }
    if Calendar.current.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(.dateTime.month(.wide).year())
  }
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 17) {
        HStack(alignment: .lastTextBaseline) {
          Text("Meetings").font(.largeTitle.bold()).tracking(-1)
          Spacer()
          if !store.meetings.isEmpty {
            Text("\(store.meetings.count)").monospacedDigit().foregroundStyle(.secondary)
          }
        }
        if compact {
          Button {
            store.showingSetup = true
          } label: {
            Label("Join a Google Meet", systemImage: "video.fill")
          }
          .buttonStyle(Primary()).disabled(!store.online)
        }
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
          TextField("Search meetings", text: $query).autocorrectionDisabled()
          if !query.isEmpty {
            Button {
              query = ""
            } label: {
              Image(systemName: "xmark.circle.fill")
            }.accessibilityLabel("Clear search")
          }
        }.padding(12).background(Color.surface, in: .rect(cornerRadius: 12))
        if store.refreshing && store.meetings.isEmpty {
          ProgressView("Loading meetings…").frame(maxWidth: .infinity).padding(.top, 50)
        } else if results.isEmpty {
          ContentUnavailableView(
            query.isEmpty ? "No meetings yet" : "No matches", systemImage: "waveform",
            description: Text(
              query.isEmpty
                ? "Saved Duo and desktop meetings appear here." : "Try a different title."))
        }
        let rows = results
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(Array(rows.enumerated()), id: \.element.id) { index, item in
            if index == 0 || group(rows[index - 1].start) != group(item.start) {
              Kicker(group(item.start)).padding(.top, index == 0 ? 5 : 23).padding(.bottom, 5)
            }
            Button {
              Task { await store.open(item) }
            } label: {
              HStack(spacing: 12) {
                VStack(spacing: 3) {
                  Text(item.start.formatted(.dateTime.month(.abbreviated))).font(
                    .caption2.weight(.semibold)
                  ).textCase(.uppercase).foregroundStyle(Color.signal)
                  Text(item.start.formatted(.dateTime.day())).font(.title3.weight(.semibold))
                    .monospacedDigit()
                }.frame(width: 50, height: 54).background(
                  Color.surface, in: .rect(cornerRadius: 11))
                VStack(alignment: .leading, spacing: 6) {
                  Text(item.title).font(.body.weight(.semibold)).lineLimit(2)
                    .multilineTextAlignment(.leading)
                  Text(
                    [
                      item.start.formatted(date: .omitted, time: .shortened), item.duration,
                      item.source,
                    ].compactMap { $0 }.joined(separator: "  ·  ")
                  ).foregroundStyle(.secondary).font(.caption)
                }
                Spacer(minLength: 0)
                if store.loadingID == item.id {
                  ProgressView()
                } else {
                  Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                }
              }.padding(.vertical, 13).contentShape(.rect)
            }.buttonStyle(.plain)
            Divider()
          }
        }
      }.padding(20)
    }.scrollDismissesKeyboard(.immediately).refreshable { await store.refresh(library: true) }
      .background(compact ? Color.canvas : Color.pane)
  }
}

struct SetupView: View {
  @Bindable var store: Store
  let embedded: Bool
  @State private var details = false
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        HStack {
          Text("New meeting").font(.title.bold()).tracking(-0.7)
          Spacer()
          if !embedded {
            Button("Cancel") {
              store.draft.informed = false
              dismiss()
            }
          }
        }
        VStack(alignment: .leading, spacing: 10) {
          Kicker("Google Meet")
          TextField("Meet link or abc-defg-hij", text: $store.draft.link)
            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            .padding(13).background(Color.surface, in: .rect(cornerRadius: 12))
            .onChange(of: store.draft.link) { store.draft.informed = false }
          if !store.draft.link.isEmpty && store.draft.code == nil {
            Text("Enter a Google Meet link or its 10-letter code.").font(.footnote).foregroundStyle(
              .orange)
          }
          Text(
            "Join on the Duo first as **\(store.status?.account ?? "your CX Ventures account")**. Keep the call open, then return here."
          ).font(.subheadline).foregroundStyle(.secondary)
          if let url = store.draft.url {
            Link(destination: url) {
              Label("Open Google Meet", systemImage: "arrow.up.right.square").font(.headline).frame(
                minHeight: 40)
            }
          }
        }
        VStack(alignment: .leading, spacing: 12) {
          TextField("Meeting title (optional)", text: $store.draft.title).frame(minHeight: 36)
          Divider()
          DisclosureGroup("Agenda and attendees", isExpanded: $details) {
            TextField("What do you want to cover?", text: $store.draft.agenda, axis: .vertical)
              .lineLimit(2...5).padding(.vertical, 8)
            Divider()
            TextField("Attendees", text: $store.draft.attendees).padding(.vertical, 8)
          }
          Divider()
          HStack {
            Text("Auto-stop")
            Spacer()
            Picker("Auto-stop", selection: $store.draft.minutes) {
              ForEach([2, 15, 30, 60, 90, 120], id: \.self) { m in
                Text(m == 2 ? "2 min test" : "\(m) min").tag(m)
              }
            }.labelsHidden()
          }
          Divider()
          Toggle("Save transcript on mini", isOn: $store.draft.save).tint(.signal)
          Text(
            store.draft.save
              ? "The transcript will appear in Meetings. Audio is never saved."
              : "The transcript clears five minutes after you stop. Audio is never saved."
          ).font(.footnote).foregroundStyle(.secondary)
        }.padding(15).background(Color.surface, in: .rect(cornerRadius: 16))
        Toggle(isOn: $store.draft.informed) {
          Text("I’m in the call and everyone knows it will be transcribed.").font(
            .subheadline.weight(.medium))
        }.tint(.signal).accessibilityIdentifier("consent")
        if let error = store.error, !embedded {
          Text(error).font(.footnote).foregroundStyle(.orange)
        }
        Button {
          Task { await store.control("start") }
        } label: {
          Label("Join on the mini", systemImage: "macmini")
        }.buttonStyle(Primary()).disabled(
          store.draft.request == nil || !store.online || store.command != nil)
        Text(
          "The mini joins muted with its camera off. If Meet stalls, unlock the mini and bring Zen forward. Stop the mini here before leaving Meet."
        ).font(.footnote).foregroundStyle(.secondary)
      }.padding(20)
    }.scrollDismissesKeyboard(.interactively)
  }
}
