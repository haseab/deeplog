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
    private(set) var label="Checking permissions"
    private let delegate=CaptureNotificationDelegate()
    private var current=CaptureHealth()
    private var sending=false
    private let identifier="pendant.capture.failure"
    init() {UNUserNotificationCenter.current().delegate=delegate}
    func refresh() async {
        let settings=await UNUserNotificationCenter.current().notificationSettings()
        label=[.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus) ? "Enabled":"Not enabled"
    }
    func request() async {
        _=try? await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound])
        await refresh()
        await update(current)
    }
    func storageChanged(_ message:String?) async {
        let center=UNUserNotificationCenter.current()
        let key="pendant.storage.warning"
        guard let message else {
            center.removeDeliveredNotifications(withIdentifiers:[key])
            UserDefaults.standard.removeObject(forKey:key)
            return
        }
        guard UserDefaults.standard.string(forKey:key) != message else{return}
        let settings=await center.notificationSettings()
        guard [.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus) else{return}
        let content=UNMutableNotificationContent()
        content.title="Pendant storage needs attention"
        content.body=message
        content.sound = .default
        do {
            try await center.add(UNNotificationRequest(identifier:key,content:content,trigger:nil))
            UserDefaults.standard.set(message,forKey:key)
        }catch {label="Alert delivery failed"}
    }
    func test() async {
        let content=UNMutableNotificationContent()
        content.title="Pendant alert test"
        content.body="Capture alerts are allowed on this iPhone. This is a test, not a recording failure."
        content.sound = .default
        do {try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:"pendant.capture.test",content:content,trigger:nil))}
        catch {label="Alert test failed"}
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
