import Foundation
import UIKit

@MainActor final class PendantMonitor {
    static let shared = PendantMonitor()
    private var token: String?
    private var busy = false
    private var next = Date.distantPast
    private var previous: String?
    private var recovery = WatchRecovery()
    private let network = URLSession(configuration: .ephemeral)

    func registered(_ data: Data) {
        token = data.map { String(format: "%02x", $0) }.joined()
        next = .distantPast
    }

    func observe(_ model: CollectorModel, force: Bool = false) {
        guard model.hasPairedPendant, model.session.signedIn, !busy else { return }
        let now = Date()
        let current = model.isConnected && !CollectionFeedback.stale(model.storageObservedAt, now: now)
        let flags = model.captureAlerts.monitorFlags

        let key = "\(model.enabled)-\(flags.enabled)-\(flags.delivered)"
        guard force || now >= next || previous != key else { return }
        // Do not publish an empty inventory before the first sync at launch.
        if previous == nil && model.enabled && !current && !force {
            if next == .distantPast { next = now.addingTimeInterval(30) }
            if now < next { return }
        }
        guard let host = Bundle.main.object(forInfoDictionaryKey:"WatchHost") as? String,
              !host.isEmpty, let url = URL(string:"https://" + host + "/rest/v1/rpc/pendant_heartbeat"),
              url.host == host,
              let api = Bundle.main.object(forInfoDictionaryKey:"WatchPublishableKey") as? String,
              api.hasPrefix("sb_publishable_") else { return }
        busy = true
        previous = key
        next = now.addingTimeInterval(300)
        var report: [String:Any] = ["enabled":model.enabled,"connected":model.isConnected,
            "mask":flags.enabled,"local":flags.delivered,"sandbox":(Bundle.main.object(forInfoDictionaryKey:"WatchEnvironment") as? String) == "development"]
        report["token"] = token
        report["contact"] = model.lastDeviceContact.map { Int($0.timeIntervalSince1970) }
        report["imported"] = model.lastAudioReceived.map { Int($0.timeIntervalSince1970) }
        report["audio"] = model.captureHealth.audioAt.map { Int($0.timeIntervalSince1970) }
        report["upload"] = model.lastUpload.map { Int($0.timeIntervalSince1970) }
        if !CollectionFeedback.stale(model.localQueueObservedAt, now: now, after: 60) {
            report["pending"] = model.pendingUploads
        }
        if current {
            report["recording"] = model.recordingState
            report["missing"] = model.missingPageCount
            report["total"] = model.monitorTotal
            report["used"] = model.progress.retainedPages
            if let battery = model.battery, !CollectionFeedback.stale(model.batteryObservedAt, now: now, after: 180) {
                report["battery"] = battery.percent
                if battery.chargeStatus != .unknown { report["charging"] = battery.charging }
            }
        }
        BackgroundWork.perform { [self] in
            defer { busy = false }
            do {
                var request = URLRequest(url:url,timeoutInterval:15)
                request.httpMethod = "POST"
                request.setValue("application/json",forHTTPHeaderField:"Content-Type")
                request.setValue(api,forHTTPHeaderField:"apikey")
                request.setValue("Bearer " + (try await model.session.accessToken()),forHTTPHeaderField:"Authorization")
                request.httpBody = try JSONSerialization.data(withJSONObject:["report":report])
                let (data,response) = try await network.data(for:request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw NetworkError.invalidResponse }
                let result = try JSONSerialization.jsonObject(with:data) as? [String:Any]
                if let reason = result?["retry"] as? String { await recover(reason,model:model) }
            } catch { next = Date().addingTimeInterval(60) }
        }
    }

    func recover(_ reason: String, model: CollectorModel) async {
        guard model.enabled, model.hasPairedPendant,
              recovery.begin(reason, at: Date(), lastAudio: model.lastAudioReceived,
                             lastUpload: model.lastUpload, missing: model.missingPageCount,
                             pending: model.pendingUploads) else { return }
        if reason == "upload" {
            do {
                try await model.session.refreshAccessToken()
                await BackgroundUploads.shared.reauthorizeUnsent()
            } catch { return }
        } else if reason == "import" && !model.isConnected {
            model.refreshConnection()
        }
        await model.backgroundWake()
    }
}
