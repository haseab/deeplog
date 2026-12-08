import SwiftUI
import UIKit

struct CollectorRoot: View {
    let model: CollectorModel
    @ObservedObject var session: CollectorSession
    @Environment(\.scenePhase) private var scenePhase
    @State private var selection = 0
    @AppStorage("collector.cellular") private var cellular = true
    var body: some View {
        Group {
            if session.signedIn || model.hasPairedPendant {
                TabView(selection: $selection) {
                    Group {
                        if session.signedIn {ArchiveTimelineScreen(model:model,session:session,selection:$selection)}
                        else{SignInView(session:session)}
                    }
                        .tabItem { Label("Timeline", systemImage: "rectangle.stack") }.tag(0)
                    PendantDeviceView(model: model, session: session)
                        .tabItem { Label("Pendant", systemImage: "waveform") }.tag(1)
                    PendantSettingsView(model:model,session:session)
                        .tabItem { Label("Settings",systemImage:"gearshape") }.tag(2)
                }
            } else { SignInView(session: session) }
        }
        .tint(DeepTheme.accent)
        .foregroundStyle(DeepTheme.text)
        .preferredColorScheme(.dark)
        .toolbarBackground(DeepTheme.background, for: .tabBar)
        .toolbarColorScheme(.dark, for: .tabBar)
        .onOpenURL { url in Task { await session.receive(url); if session.signedIn && model.enabled { model.start() } } }
        .task { model.refreshConnection() }
        .alert("Finish background recovery",isPresented:Binding(get:{model.setupNeedsRelaunch},set:{model.setupNeedsRelaunch=$0})) {
            Button("OK",role:.cancel){}
        } message:{Text("Close Pendant from the app switcher, then reopen it and tap Enable background recovery. Your recordings and pairing stay intact.")}
        .onChange(of:cellular){_,_ in model.cellularPolicyChanged()}
        .onChange(of:model.needsAccessorySetup){_,needed in if needed {selection=1}}
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { model.refresh() }
            else if phase == .background { model.persistTransferActivity(force:true);BackgroundWork.perform { await model.backgroundWake() } }
        }
    }
}

struct SignInView: View {
    @ObservedObject var session: CollectorSession
    @State private var requesting = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Image(systemName: "waveform")
                        .font(.system(size: 32, weight: .medium))
                        .foregroundStyle(DeepTheme.accent)
                        .frame(width: 64, height: 64)
                        .background(DeepTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 16))
                        .padding(.top, 48)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("DeepLog").font(.largeTitle.bold())
                        Text("Your conversations, remembered.")
                            .font(.title3).foregroundStyle(DeepTheme.muted)
                    }
                    DeepCard {
                        VStack(alignment: .leading, spacing: 16) {
                            Text("Sign in").font(.headline)
                            TextField("Email address", text: $session.email)
                                .keyboardType(.emailAddress).textContentType(.emailAddress)
                                .autocorrectionDisabled().textInputAutocapitalization(.never)
                                .padding(12)
                                .background(DeepTheme.elevated.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
                                .accessibilityLabel("Email address")
                            DisclosureGroup("Server") {
                                TextField("https://example.com", text: $session.server)
                                    .keyboardType(.URL).textContentType(.URL).autocorrectionDisabled()
                                    .textInputAutocapitalization(.never).padding(.top, 12)
                                    .accessibilityLabel("Server address")
                            }.font(.subheadline).foregroundStyle(DeepTheme.muted)
                            Button {
                                requesting = true
                                Task { await session.signIn(); requesting = false }
                            } label: {
                                HStack(spacing: 8) {
                                    if requesting { ProgressView().tint(.white) }
                                    Text("Email me a sign-in link")
                                }.frame(maxWidth: .infinity)
                            }
                            .buttonStyle(DeepButtonStyle())
                            .disabled(requesting || session.email.isEmpty)
                        }
                    }
                    Text(session.message.isEmpty ? "A private archive, accessible only to your account." : session.message)
                        .font(.footnote).foregroundStyle(DeepTheme.muted)
                    Text("Version "+CollectorBuild.label).font(.caption).foregroundStyle(DeepTheme.muted).monospacedDigit()
                }.padding(24).frame(maxWidth: 520)
                    .frame(maxWidth: .infinity)
            }
            .modifier(DeepNavigationStyle()).navigationBarTitleDisplayMode(.inline)
        }
    }
}

struct CaptureIndicator: View {
    let model: CollectorModel
    var label: String {
        if model.needsAccessorySetup { return "Finish background setup" }
        if !model.enabled { return "Collection paused" }
        if !model.isConnected { return "Reconnecting to Pendant" }
        if model.captureHealth.needsAttention {return "Pendant audio failed · view details"}
        if model.savingPages>512 || !model.issue.isEmpty {return "Saving needs attention · view details"}
        if !CollectionFeedback.stale(model.serverContact,now:Date()),model.serverProgress?.diagnostics?.errorCode != nil {return "Processing needs attention · view details"}
        if let pages=model.progress.pagesToDownload,pages>0 {return "Catching up · \(pages.formatted()) pages"}
        if CollectionFeedback.stale(model.captureHealth.audioAt,now:Date(),after:120) {return "Connected · waiting for saved audio"}
        return model.recordingState == 1 ? "Recording" : model.recordingState == 2 ? "Listening" : "Pendant connected"
    }
    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(model.enabled && model.isConnected && !model.captureHealth.needsAttention && model.issue.isEmpty && !CollectionFeedback.stale(model.captureHealth.audioAt,now:Date(),after:120) && (model.progress.pagesToDownload ?? 1)==0 && model.serverProgress?.diagnostics?.errorCode == nil ? DeepTheme.success : DeepTheme.warning).frame(width: 7, height: 7)
            Text(label).font(.caption.weight(.medium))
            Spacer()
            if let battery = model.battery {
                Image(systemName: battery.charging ? "battery.100percent.bolt" : "battery.75percent")
                Text("\(battery.percent)%").monospacedDigit()
            }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
        }.foregroundStyle(DeepTheme.muted).padding(.horizontal,12).padding(.vertical,12)
            .background(DeepTheme.accent.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(DeepTheme.accent.opacity(0.2), lineWidth: 1))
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
                    Text(conversation.title).font(.title.weight(.bold))
                    Text(conversation.start.formatted(date: .abbreviated, time: .shortened))
                        .font(.subheadline).foregroundStyle(DeepTheme.muted)
                    HStack(spacing: 12) {
                        Label(conversation.isCapture ? "Pendant" : "Archive",
                            systemImage: conversation.isCapture ? "waveform" : "text.alignleft")
                        if conversation.end > conversation.start {
                            Label(AudioTime.text(conversation.end.timeIntervalSince(conversation.start)), systemImage: "clock")
                        }
                    }.font(.caption).foregroundStyle(DeepTheme.accent).padding(.top, 4)
                    Rectangle().fill(DeepTheme.line).frame(height: 1).padding(.top, 12)
                }
                if transcript.loading { ProgressView("Loading transcript").font(.caption) }
                if !transcript.error.isEmpty { Text(transcript.error).font(.callout).foregroundStyle(DeepTheme.warning) }
                LazyVStack(alignment: .leading, spacing: 20) {
                    ForEach(transcript.parts) { part in
                        if let text = part.segment.content, !text.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    if let speaker = part.segment.speaker_name { Text(speaker).fontWeight(.medium) }
                                    if let at = ArchiveTime.date(part.segment.start_time) { Text(at, style: .time).monospacedDigit() }
                                }.font(.caption).foregroundStyle(DeepTheme.muted)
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
        .modifier(DeepNavigationStyle()).navigationTitle("Transcript").navigationBarTitleDisplayMode(.inline)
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
