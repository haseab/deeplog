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
    let model: CollectorModel
    @ObservedObject var session: CollectorSession
    @Environment(\.scenePhase) private var scenePhase
    @State private var selection = 0
    var body: some View {
        Group {
            if session.signedIn {
                TabView(selection: $selection) {
                    ArchiveTimelineScreen(model:model,session:session,selection:$selection)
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
    let model: CollectorModel
    var label: String {
        if model.needsAccessorySetup { return "Finish background setup" }
        if !model.enabled { return "Sync paused" }
        if !model.isConnected { return "Reconnecting to Pendant" }
        return model.recordingState == 1 ? "Recording" : model.recordingState == 2 ? "Listening" : "Pendant connected"
    }
    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(model.enabled && model.isConnected ? Color.green : Color.orange).frame(width: 7, height: 7)
            Text(label).font(.caption.weight(.medium))
            Spacer()
            if let battery = model.battery {
                Image(systemName: battery.charging ? "battery.100percent.bolt" : "battery.75percent")
                Text("\(battery.percent)%").monospacedDigit()
            }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
        }.foregroundStyle(DeepTheme.ink).padding(.horizontal,13).padding(.vertical,11)
            .background(DeepTheme.ink.opacity(0.055), in: RoundedRectangle(cornerRadius: 12))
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
    @State private var model = CollectorModel.shared
    var body: some Scene { WindowGroup { CollectorRoot(model: model, session: model.session) } }
}
