import SwiftUI
import UIKit

enum DeepTheme {
    static let background = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.075, green: 0.09, blue: 0.11, alpha: 1)
        : UIColor(red: 0.982, green: 0.979, blue: 0.967, alpha: 1) })
    static let card = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.13, green: 0.15, blue: 0.17, alpha: 1) : .white })
    static let ink = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.68, green: 0.82, blue: 0.90, alpha: 1)
        : UIColor(red: 0.22, green: 0.29, blue: 0.33, alpha: 1) })
    static let line = Color.primary.opacity(0.08)
}

struct DeepCard<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        content.padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(DeepTheme.card, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(DeepTheme.line, lineWidth: 1))
    }
}

struct CollectorRoot: View {
    @ObservedObject var model: CollectorModel
    @ObservedObject var session: CollectorSession
    @Environment(\.scenePhase) private var scenePhase
    @State private var selection = 0
    var body: some View {
        Group {
            if session.signedIn {
                TabView(selection: $selection) {
                    TimelineView(model: model, session: session, selection: $selection)
                        .tabItem { Label("Timeline", systemImage: "rectangle.stack") }.tag(0)
                    PendantDeviceView(model: model, session: session)
                        .tabItem { Label("Pendant", systemImage: "waveform") }.tag(1)
                }
            } else { SignInView(session: session) }
        }
        .tint(DeepTheme.ink)
        .onOpenURL { url in Task { await session.receive(url); if session.signedIn && model.enabled { model.start() } } }
        .task { model.refreshConnection() }
        .onChange(of:model.needsAccessorySetup){_,needed in if needed {selection=1}}
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { model.refresh() }
            else if phase == .background { BackgroundWork.perform { await model.backgroundWake() } }
        }
    }
}

struct SignInView: View {
    @ObservedObject var session: CollectorSession
    @State private var requesting = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    Image(systemName: "waveform").font(.system(size: 44, weight: .light)).foregroundStyle(DeepTheme.ink)
                        .padding(.top, 60)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("DeepLog").font(.largeTitle.bold())
                        Text("Sign in to your private transcript archive.").foregroundStyle(.secondary)
                    }
                    DeepCard {
                        VStack(alignment: .leading, spacing: 18) {
                            TextField("Email address", text: $session.email)
                                .keyboardType(.emailAddress).textContentType(.emailAddress).autocorrectionDisabled().textInputAutocapitalization(.never)
                            Divider()
                            DisclosureGroup("Server") {
                                TextField("https://example.com", text: $session.server)
                                    .keyboardType(.URL).textContentType(.URL).autocorrectionDisabled().textInputAutocapitalization(.never)
                            }.font(.subheadline).foregroundStyle(.secondary)
                            Button {
                                requesting = true
                                Task { await session.signIn(); requesting = false }
                            } label: {
                                HStack { if requesting { ProgressView() }; Text("Email me a sign-in link").frame(maxWidth: .infinity) }
                            }.buttonStyle(.borderedProminent).disabled(requesting || session.email.isEmpty)
                        }
                    }
                    if !session.message.isEmpty { Text(session.message).font(.callout).foregroundStyle(.secondary) }
                }.padding(24)
            }.background(DeepTheme.background).navigationBarTitleDisplayMode(.inline)
        }
    }
}

struct CaptureIndicator: View {
    @ObservedObject var model: CollectorModel
    var label: String {
        if model.needsAccessorySetup { return "Finish background setup" }
        if !model.enabled { return "Sync paused" }
        if !model.isConnected { return "Reconnecting to Pendant" }
        return model.recordingState == 1 ? "Recording" : model.recordingState == 2 ? "Listening" : "Pendant connected"
    }
    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(model.enabled && model.isConnected ? Color.green : Color.orange).frame(width: 7, height: 7)
            Text(label).font(.subheadline.weight(.medium))
            Spacer()
            if let battery = model.battery {
                Image(systemName: battery.charging ? "battery.100percent.bolt" : "battery.75percent")
                Text("\(battery.percent)%").monospacedDigit()
            }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
        }.foregroundStyle(DeepTheme.ink).padding(14)
            .background(DeepTheme.ink.opacity(0.055), in: RoundedRectangle(cornerRadius: 12))
    }
}

struct DayPicker: View {
    @Binding var day: Date
    @State private var calendar = false
    var body: some View {
        HStack {
            Button { day = Calendar.current.date(byAdding: .day, value: -1, to: day)! } label: {
                Image(systemName: "chevron.left").frame(width: 32, height: 36)
            }.accessibilityLabel("Previous day")
            Spacer()
            Button { calendar = true } label: {
                HStack(spacing: 8) {
                    Text(Calendar.current.isDateInToday(day) ? "Today" : day.formatted(.dateTime.month(.abbreviated).day().year()))
                        .font(.headline)
                    Image(systemName: "calendar").font(.subheadline)
                }
            }
            Spacer()
            Button { day = Calendar.current.date(byAdding: .day, value: 1, to: day)! } label: {
                Image(systemName: "chevron.right").frame(width: 32, height: 36)
            }.disabled(Calendar.current.isDateInToday(day)).accessibilityLabel("Next day")
        }
        .sheet(isPresented: $calendar) {
            NavigationStack {
                DatePicker("Recording date", selection: $day, in: ...Date(), displayedComponents: .date)
                    .datePickerStyle(.graphical).padding()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { calendar = false } } }
            }.presentationDetents([.medium])
        }
    }
}

struct TimelineView: View {
    @ObservedObject var model: CollectorModel
    @ObservedObject var session: CollectorSession
    @Binding var selection: Int
    @StateObject private var archive = ArchiveModel()
    @Environment(\.scenePhase) private var scenePhase
    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    Button { selection = 1 } label: { CaptureIndicator(model: model) }.buttonStyle(.plain)
                    DayPicker(day: $archive.day)
                    if !archive.error.isEmpty { Text(archive.error).font(.caption).foregroundStyle(.secondary) }
                    if archive.loading && archive.entries.isEmpty { ProgressView().frame(maxWidth: .infinity).padding(40) }
                    if archive.entries.isEmpty && !archive.loading {
                        ContentUnavailableView("No transcripts for this day", systemImage: "text.bubble",
                            description: Text("Conversations appear here after your recordings are transcribed."))
                    }
                    ForEach(archive.conversations) { conversation in
                        NavigationLink {
                            TranscriptView(conversation: conversation, session: session)
                        } label: {
                            DeepCard {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack {
                                        Text(conversation.start, style: .time).font(.caption.weight(.medium)).monospacedDigit()
                                        if conversation.end.timeIntervalSince(conversation.start) >= 60 {
                                            Text("· " + duration(conversation.end.timeIntervalSince(conversation.start))).font(.caption)
                                        }
                                        Spacer()
                                        if conversation.entries.contains(where: { $0.is_starred == true }) {
                                            Image(systemName: "star.fill").font(.caption).foregroundStyle(.orange)
                                        }
                                        Image(systemName: "chevron.right").font(.caption2)
                                    }.foregroundStyle(.secondary)
                                    Text(conversation.title).font(.headline).foregroundStyle(.primary).lineLimit(2)
                                }
                            }
                        }.buttonStyle(.plain)
                    }
                    if archive.nextCursor != nil {
                        Button("Load earlier conversations") { Task { await archive.load(session, append: true) } }
                            .frame(maxWidth: .infinity).padding().disabled(archive.loading)
                    }
                    if let at = archive.cachedAt {
                        Text("Updated " + at.formatted(date: .omitted, time: .shortened))
                            .font(.caption2).foregroundStyle(.tertiary).frame(maxWidth: .infinity).padding(.vertical, 8)
                    }
                }.padding(.horizontal, 20).padding(.bottom, 24)
            }
            .background(DeepTheme.background).navigationTitle("Your archive")
            .refreshable { await archive.load(session) }
            .task(id: Calendar.current.startOfDay(for: archive.day)) { await archive.load(session) }
            .task(id: scenePhase) {
                guard scenePhase == .active else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(20))
                    if !Task.isCancelled { await archive.load(session, refresh: true) }
                }
            }
        }
    }
    private func duration(_ seconds: TimeInterval) -> String {
        let minutes = Int(seconds / 60)
        return minutes >= 60 ? "\(minutes / 60)h \(minutes % 60)m" : "\(minutes)m"
    }
}

struct TranscriptView: View {
    let conversation: Conversation
    @ObservedObject var session: CollectorSession
    @StateObject private var transcript = TranscriptModel()
    @State private var copied = false
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(conversation.title).font(.title2.weight(.semibold))
                    Text(conversation.start.formatted(date: .abbreviated, time: .shortened)).font(.subheadline).foregroundStyle(.secondary)
                }
                if transcript.loading { ProgressView("Loading transcript").font(.caption) }
                if !transcript.error.isEmpty { Text(transcript.error).font(.callout).foregroundStyle(.orange) }
                LazyVStack(alignment: .leading, spacing: 20) {
                    ForEach(transcript.parts) { part in
                        if let text = part.segment.content, !text.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    if let speaker = part.segment.speaker_name { Text(speaker).fontWeight(.medium) }
                                    if let at = ArchiveTime.date(part.segment.start_time) { Text(at, style: .time).monospacedDigit() }
                                }.font(.caption).foregroundStyle(.secondary)
                                Text(text).font(part.segment.type.hasPrefix("heading") ? .headline : .body)
                                    .lineSpacing(6).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                if !transcript.loading && transcript.parts.isEmpty && transcript.error.isEmpty {
                    ContentUnavailableView("No recognized speech", systemImage: "waveform",
                        description: Text("The original recording is retained for recovery."))
                }
            }.padding(24)
        }
        .background(DeepTheme.background).navigationTitle("Transcript").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    UIPasteboard.general.string = transcript.text; copied = true
                    Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
                    .accessibilityLabel("Copy transcript").disabled(transcript.loading || !transcript.complete || transcript.text.isEmpty)
                ShareLink(item: transcript.text) { Image(systemName: "square.and.arrow.up") }
                    .disabled(transcript.loading || !transcript.complete || transcript.text.isEmpty)
            }
        }
        .task(id: conversation.id) { await transcript.load(conversation, session: session) }
        .refreshable { await transcript.load(conversation, session: session) }
    }
}

@main struct PendantCollectorApp: App {
    @UIApplicationDelegateAdaptor(CollectorAppDelegate.self) var appDelegate
    @StateObject private var model = CollectorModel.shared
    var body: some Scene { WindowGroup { CollectorRoot(model: model, session: model.session) } }
}
