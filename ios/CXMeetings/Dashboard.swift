import SwiftUI

struct Dashboard: View {
  @Bindable var store: Store
  let item: Meeting
  let spread: Spread?
  @State private var pane = 0
  @State private var search = ""
  @State private var question = ""
  @State private var stop = false
  @State private var clear = false
  @State private var follow = true
  @State private var action: CoachAction?
  var cards: [Card] {
    var ids = Set<String>()
    return (store.replies + (item.cards ?? [])).filter { ids.insert($0.id).inserted }
  }
  var body: some View {
    VStack(spacing: 0) {
      if let spread {
        HStack(spacing: 0) {
          VStack(alignment: .leading, spacing: 0) {
            header
            Divider()
            transcript
          }.frame(width: spread.left).background(Color.pane)
          Color.white.opacity(0.09).frame(width: spread.gap)
          coach
        }
      } else {
        header
        Picker("Dashboard", selection: $pane) {
          Text("Transcript").tag(0)
          Text("Coach & cards").tag(1)
        }.pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 8)
        if pane == 0 { transcript } else { coach }
      }
      if item.phase != nil { controls }
    }
    .confirmationDialog(
      "Stop transcription and leave on the mini?", isPresented: $stop, titleVisibility: .visible
    ) {
      Button("Stop and leave", role: .destructive) { Task { await store.control("stop") } }
    } message: {
      Text("Your Duo will stay in Google Meet.")
    }
    .confirmationDialog(
      "Clear the unsaved transcript?", isPresented: $clear, titleVisibility: .visible
    ) {
      Button("Clear transcript", role: .destructive) { Task { await store.control("clear") } }
    }
    .confirmationDialog(
      "Use the desktop coach?",
      isPresented: Binding(get: { action != nil }, set: { if !$0 { action = nil } }),
      titleVisibility: .visible, presenting: action
    ) { selected in
      Button(selected.name) {
        let text = question
        if selected == .ask { question = "" }
        Task { await store.ask(selected, about: item, text: text) }
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("This sends meeting text to Claude through your subscription. No audio is sent.")
    }
  }
  var header: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack {
        Text(item.title).font(.title2.bold()).lineLimit(2)
        Spacer()
        if !item.transcript.isEmpty {
          Button {
            UIPasteboard.general.setItems(
              [["public.utf8-plain-text": item.transcript]],
              options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(300)])
          } label: {
            Image(systemName: "doc.on.doc").frame(width: 38, height: 40)
          }.accessibilityLabel("Copy transcript")
        }
      }
      HStack(spacing: 8) {
        if item.live {
          Text(item.paused == true ? "PAUSED" : "● REC").font(.caption.bold()).foregroundStyle(
            item.paused == true ? Color.orange : Color.signal)
          TimelineView(.periodic(from: .now, by: 1)) { t in
            Text(Meeting.clock(t.date.timeIntervalSince(item.start) * 1000)).monospacedDigit()
          }
        } else if item.startedAt != nil {
          Text(item.start.formatted(.dateTime.month().day().year()))
          if let duration = item.duration { Text("· " + duration) }
        }
        if item.startedAt != nil { Text("· \(item.words) words").monospacedDigit() }
      }.font(.caption).foregroundStyle(.secondary)
      if let message = item.message {
        HStack(spacing: 8) {
          if item.phase == "joining" || item.phase == "stopping" {
            ProgressView().controlSize(.small)
          }
          Text(message).font(.footnote).foregroundStyle(
            item.ended || item.heard == true ? Color.secondary : Color.orange)
        }
      }
      if let n = item.dropped, n > 0 {
        Text("\(n) audio clips were unreadable. The transcript may have gaps.").font(.caption)
          .foregroundStyle(.orange)
      }
    }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 18).padding(
      .vertical, 12)
  }
  var transcript: some View {
    let rows = (item.segments ?? []).filter {
      search.isEmpty || $0.text.localizedCaseInsensitiveContains(search)
    }
    return VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField("Search transcript", text: $search).autocorrectionDisabled()
        if !search.isEmpty {
          Button {
            search = ""
          } label: {
            Image(systemName: "xmark.circle.fill")
          }.accessibilityLabel("Clear search")
        }
        if item.live {
          Button {
            follow.toggle()
          } label: {
            Image(
              systemName: follow ? "arrow.down.to.line.circle.fill" : "arrow.down.to.line.circle"
            ).font(.title3)
          }.accessibilityLabel("Follow live transcript")
        }
      }.padding(.horizontal, 12).frame(minHeight: 43).background(
        Color.surface, in: .rect(cornerRadius: 11)
      ).padding(.horizontal, 16).padding(.vertical, 10)
      ScrollViewReader { reader in
        ScrollView {
          if rows.isEmpty {
            ContentUnavailableView(
              search.isEmpty ? item.live ? "Waiting for speech" : "No words yet" : "No matches",
              systemImage: "waveform",
              description: Text(
                search.isEmpty && item.live ? "Make sure your mic is on in Google Meet." : ""))
          }
          LazyVStack(alignment: .leading, spacing: 21) {
            ForEach(rows) { row in
              VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                  Text(row.source == "mic" ? "You" : row.label.isEmpty ? "Meeting" : row.label)
                    .font(.caption.bold()).foregroundStyle(
                      row.source == "mic" ? Color.signal : Color.sage)
                  Text(Meeting.clock(row.timestamp - (item.startedAt ?? 0))).font(
                    .caption.monospacedDigit()
                  ).foregroundStyle(.secondary)
                }
                Text(row.text).font(.body).lineSpacing(3).textSelection(.enabled).fixedSize(
                  horizontal: false, vertical: true)
              }.frame(maxWidth: .infinity, alignment: .leading).id(row.id)
            }
          }.padding(.horizontal, 19).padding(.vertical, 10)
        }
        .onChange(of: rows.last?.id, initial: true) {
          if item.live && follow && search.isEmpty, let id = rows.last?.id {
            reader.scrollTo(id, anchor: .bottom)
          }
        }
        .onChange(of: follow) {
          if follow, let id = rows.last?.id { reader.scrollTo(id, anchor: .bottom) }
        }
        .scrollDismissesKeyboard(.immediately)
      }
    }.frame(maxHeight: .infinity, alignment: .top).accessibilityElement(children: .contain)
      .accessibilityIdentifier("transcriptPane")
  }
  var coach: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack {
            Text("Coach").font(.title2.bold())
            Spacer()
            Kicker("Quick actions")
          }
          VStack(spacing: 10) {
            if item.live {
              Button {
                action = .suggest
              } label: {
                Label(CoachAction.suggest.name, systemImage: CoachAction.suggest.symbol)
              }.buttonStyle(Primary())
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 138), spacing: 9)], spacing: 9) {
              ForEach([CoachAction.checkin, .missed, .wrapup, .summary]) { kind in
                Button {
                  action = kind
                } label: {
                  HStack(spacing: 7) {
                    Image(systemName: kind.symbol).foregroundStyle(Color.signal)
                    Text(kind.name).font(.subheadline.weight(.medium)).minimumScaleFactor(0.85)
                  }.frame(maxWidth: .infinity, minHeight: 46).background(
                    Color.surface, in: .rect(cornerRadius: 12))
                }.buttonStyle(.plain)
              }
            }
          }.disabled(store.questionPending != nil || item.words == 0 || !store.online)
          if let pending = store.questionPending {
            HStack {
              ProgressView()
              Text(pending.name + "…")
            }.font(.callout)
          }
          if let agenda = item.agenda, !agenda.isEmpty {
            DisclosureGroup("Agenda") {
              Text(agenda).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
            }.padding(14).background(Color.surface, in: .rect(cornerRadius: 12))
          }
          if cards.isEmpty {
            Text(
              "Suggestions, meeting notes and answers appear here. Each request uses your Claude subscription."
            ).font(.subheadline).foregroundStyle(.secondary)
          }
          ForEach(cards) { card in
            VStack(alignment: .leading, spacing: 9) {
              HStack {
                Kicker(card.type)
                Spacer()
                Text(
                  Date(timeIntervalSince1970: card.at / 1000).formatted(
                    date: .omitted, time: .shortened)
                ).font(.caption).foregroundStyle(.secondary)
              }
              Text(card.title).font(.headline)
              Text(card.body).lineSpacing(3).textSelection(.enabled).fixedSize(
                horizontal: false, vertical: true)
            }.padding(16).background(Color.surface, in: .rect(cornerRadius: 15))
          }
        }.padding(16)
      }.scrollDismissesKeyboard(.interactively)
      HStack {
        TextField("Ask about this meeting", text: $question, axis: .vertical).lineLimit(1...4)
        Button {
          action = .ask
        } label: {
          Image(systemName: "arrow.up.circle.fill").font(.title).frame(width: 40, height: 42)
        }
        .accessibilityLabel("Ask").disabled(
          store.questionPending != nil
            || question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || item.words == 0
            || !store.online)
      }.padding(.leading, 14).padding(.trailing, 5).padding(.vertical, 4).background(
        Color.surface, in: .rect(cornerRadius: 17)
      ).padding(12)
    }.accessibilityElement(children: .contain).accessibilityIdentifier("coachPane")
  }
  var controls: some View {
    VStack(spacing: 9) {
      Divider()
      if item.ended {
        Text(
          item.save == true && item.saveError != true && item.words > 0
            ? "Transcript saved on the mini." : "This result clears after five minutes."
        ).font(.caption).foregroundStyle(.secondary)
        Button("Done") {
          if (item.save != true || item.saveError == true) && item.words > 0 {
            clear = true
          } else {
            Task { await store.control("clear") }
          }
        }.buttonStyle(.borderedProminent).controlSize(.large).foregroundStyle(.black)
      } else {
        HStack(spacing: 8) {
          if item.live {
            if let until = item.ends {
              TimelineView(.periodic(from: .now, by: 1)) { t in
                Text(Meeting.clock(until - t.date.timeIntervalSince1970 * 1000) + " left").font(
                  .caption.monospacedDigit()
                ).foregroundStyle(.secondary)
              }
            }
            Spacer(minLength: 0)
            let paused = item.paused == true
            Button {
              Task { await store.control(paused ? "resume" : "pause") }
            } label: {
              if spread == nil {
                Text(paused ? "Resume" : "Pause").lineLimit(1).minimumScaleFactor(0.8)
              } else {
                Label(paused ? "Resume" : "Pause", systemImage: paused ? "play.fill" : "pause.fill")
              }
            }.buttonStyle(.bordered).tint(.white)
          }
          Button {
            if item.live { stop = true } else { Task { await store.control("stop") } }
          } label: {
            if spread == nil {
              Text(item.live ? "Stop" : "Cancel").lineLimit(1).minimumScaleFactor(0.8)
            } else {
              Label(item.live ? "Stop" : "Cancel", systemImage: "stop.fill")
            }
          }.foregroundStyle(.black).buttonStyle(.borderedProminent)
        }.controlSize(.large).padding(.horizontal, 16)
      }
    }.disabled(store.command != nil || item.phase == "stopping").padding(.bottom, 9)
  }
}
