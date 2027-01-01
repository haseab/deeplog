import Foundation
import Observation
import UserNotifications
#if SWIFT_PACKAGE
import CollectorCore
#endif

private final class CaptureNotificationDelegate:NSObject,UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center:UNUserNotificationCenter,willPresent notification:UNNotification,
        withCompletionHandler completionHandler:@escaping (UNNotificationPresentationOptions)->Void) {
        completionHandler([.banner,.list,.sound])
    }
}

@MainActor @Observable final class CaptureAlerts {
    private(set) var label = "Checking permissions"
    private let delegate = CaptureNotificationDelegate()
    private var disabled = Set(UserDefaults.standard.stringArray(forKey: "collector.disabledAlerts") ?? [])
    private var policy = PendantAlertPolicy()
    private var incidents = AlertIncidents()
    private var desired: [PendantAlert: Int] = [:]
    private var sending = Set<PendantAlert>()
    private var stopped = false
    private var fault = false
    private var faultAt: Date?
    private var paused = false
    private var timeSensitive = false
    private var lastSaved = Date.distantPast
    private var observed: [PendantAlert: Date] = [:]
    private let center = UNUserNotificationCenter.current()
    private let defaults = UserDefaults.standard

    init() {
        center.delegate = delegate
        if let data = defaults.data(forKey: "collector.alertPolicy"),
           let saved = try? JSONDecoder().decode(PendantAlertPolicy.self, from: data) { policy = saved }
        if let data = defaults.data(forKey: "collector.alertIncidents"),
           let saved = try? JSONDecoder().decode(AlertIncidents.self, from: data) { incidents = saved }
        else if let prior = defaults.string(forKey: "pendant.storage.warning"), prior.contains("90%") {
            incidents.mark(.storage, level: 1)
            saveIncidents()
        }
    }

    var monitorFlags: (enabled: Int, delivered: Int) {
        var mask = 0, local = 0
        let flags: [(PendantAlert,Int)] = [(.stalledImport,1),(.upload,2),(.storage,4)]
        for (alert,bit) in flags {
            if enabled(alert) && label == "Enabled" { mask |= bit }
            if !incidents.shouldSend(alert, level: alert == .storage ? 2 : 1) { local |= bit }
        }
        return (mask,local)
    }

    func enabled(_ alert: PendantAlert) -> Bool { !disabled.contains(alert.rawValue) }

    func setEnabled(_ value: Bool, for alert: PendantAlert) {
        if value { disabled.remove(alert.rawValue) } else { disabled.insert(alert.rawValue) }
        defaults.set(Array(disabled), forKey: "collector.disabledAlerts")
        reconcile(alert)
    }

    func refresh() async {
        let settings = await center.notificationSettings()
        timeSensitive = settings.timeSensitiveSetting == .enabled
        label = [.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus) ? "Enabled" : "Not enabled"
        for alert in PendantAlert.allCases { reconcile(alert) }
    }

    func request() async {
        _ = try? await center.requestAuthorization(options: [.alert,.sound])
        await refresh()
    }

    func test() async {
        let content = UNMutableNotificationContent()
        content.title = "Pendant alert test"
        content.body = "Pendant notifications are enabled on this iPhone."
        content.sound = .default
        do { try await center.add(UNNotificationRequest(identifier:"pendant.capture.test",content:content,trigger:nil)) }
        catch { label = "Alert delivery failed" }
    }

    func pause() {
        paused = true
        policy = PendantAlertPolicy()
        savePolicy()
        stopped = false
        fault = false
        for alert in PendantAlert.allCases { set(alert, 0) }
    }

    func resume() { paused = false }

    func battery(_ value: Wire.Battery) {
        if !paused { set(.battery, PendantAlertPolicy.batteryLevel(value)) }
    }

    func queue(waiting: Bool, lastUpload: Date?) {
        guard !paused else { return }
        let previous = policy
        policy.queue(waiting: waiting, lastUpload: lastUpload, now: Date())
        if previous != policy { savePolicy() }
        if !waiting { set(.upload, 0) }
    }

    func capture(_ health: CaptureHealth) {
        guard !paused else { return }
        if !health.needsAttention { fault = false; faultAt = nil }
        else if health.shouldAlert(now: Date(), lastAlertedAt: nil) {
            fault = true
            faultAt = health.faultAt
        } else { return }
        set(.capture, fault || stopped ? 1 : 0)
    }

    func observe(missing: UInt64?, recording: UInt64?, lastImport: Date?, queueFresh: Bool,
                 used: UInt64?, total: UInt64?) {
        guard !paused else { return }
        let previous = policy
        let result = policy.observe(missing: missing, recording: recording, lastImport: lastImport,
                                    queueFresh: queueFresh, now: Date())
        // Bluetooth updates can arrive many times per second. Persist the
        // starting point immediately and coalesce later timing snapshots.
        if previous != policy && (previous.hasBacklog != policy.hasBacklog || Date().timeIntervalSince(lastSaved) >= 30) {
            savePolicy()
        }
        if let confirmed = result.stopped {
            stopped = confirmed
            set(.capture, fault || stopped ? 1 : 0)
        }
        set(.stalledImport, result.importLevel)
        set(.upload, result.uploadLevel)
        set(.storage, PendantAlert.storageLevel(used: used, total: total))
    }

    private func set(_ alert: PendantAlert, _ level: Int?) {
        guard let level else { return }
        let expired = CollectionFeedback.stale(observed[alert], now: Date(), after: 60)
        observed[alert] = Date()
        guard desired[alert] != level || expired else { return }
        desired[alert] = level
        reconcile(alert)
    }

    private func reconcile(_ alert: PendantAlert) {
        guard !sending.contains(alert) else { return }
        let level = enabled(alert) ? desired[alert] : 0
        guard let level else { return }
        if level == 0 {
            center.removeDeliveredNotifications(withIdentifiers: [alert.identifier])
            if !incidents.shouldSend(alert, level: 1) {
                incidents.mark(alert, level: 0)
                saveIncidents()
            }
            return
        }
        guard label == "Enabled", incidents.shouldSend(alert, level: level) else { return }
        guard !CollectionFeedback.stale(observed[alert], now: Date(), after: 60) else { return }
        if alert == .capture && !stopped && CollectionFeedback.stale(faultAt, now: Date(), after: 120) { return }
        sending.insert(alert)
        Task {
            defer { sending.remove(alert); reconcile(alert) }
            guard enabled(alert), desired[alert] == level else { return }
            let content = UNMutableNotificationContent()
            content.title = "Pendant · " + alert.title
            content.body = alert.message(level: level)
            content.sound = .default
            if timeSensitive && alert != .upload { content.interruptionLevel = .timeSensitive }
            do {
                try await center.add(UNNotificationRequest(identifier: alert.identifier, content: content, trigger: nil))
                incidents.mark(alert, level: level)
                saveIncidents()
            } catch { label = "Alert delivery failed" }
        }
    }

    private func saveIncidents() {
        defaults.set(try? JSONEncoder().encode(incidents), forKey: "collector.alertIncidents")
    }

    private func savePolicy() {
        lastSaved = Date()
        defaults.set(try? JSONEncoder().encode(policy), forKey: "collector.alertPolicy")
    }
}
