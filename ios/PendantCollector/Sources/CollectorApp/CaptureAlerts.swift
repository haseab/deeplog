import Foundation
import Observation
import UserNotifications
#if SWIFT_PACKAGE
import CollectorCore
#endif

@MainActor @Observable final class CaptureAlerts {
    private(set) var label="Checking permissions"
    private var current=CaptureHealth()
    private var sending=false
    private let identifier="pendant.capture.failure"
    func refresh() async {
        let settings=await UNUserNotificationCenter.current().notificationSettings()
        label=[.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus) ? "Enabled":"Not enabled"
    }
    func request() async {
        _=try? await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound])
        await refresh()
        await update(current)
    }
    func update(_ health:CaptureHealth) async {
        current=health
        let center=UNUserNotificationCenter.current()
        if !health.needsAttention {
            center.removePendingNotificationRequests(withIdentifiers:[identifier])
            center.removeDeliveredNotifications(withIdentifiers:[identifier])
            return
        }
        guard !sending else{return}
        sending=true;defer{sending=false}
        let settings=await center.notificationSettings()
        guard [.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus) else{return}
        let previous=(UserDefaults.standard.object(forKey:"collector.captureAlertAt") as? Double).map{Date(timeIntervalSince1970:$0)}
        guard current.shouldAlert(now:Date(),lastAlertedAt:previous),let at=current.faultAt else{return}
        let content=UNMutableNotificationContent()
        content.title="Pendant audio needs attention"
        content.body="Your Pendant reported an audio capture error. Open Pendant to check recording and recovery."
        content.sound = .default
        do {
            try await center.add(UNNotificationRequest(identifier:identifier,content:content,trigger:nil))
            UserDefaults.standard.set(at.timeIntervalSince1970,forKey:"collector.captureAlertAt")
        }catch {label="Alert delivery failed"}
    }
}
