import BackgroundTasks
import Foundation
import UIKit
import Network

@MainActor enum AppLaunch {static var restoringBluetooth=false}

@MainActor enum BackgroundWork {
    static let identifier = "app.deeplog.collector.refresh"
    static func perform(_ work: @escaping @MainActor () async -> Void) {
        var grant = UIBackgroundTaskIdentifier.invalid
        grant = UIApplication.shared.beginBackgroundTask(withName: "Save Pendant recordings") {
            if grant != .invalid { UIApplication.shared.endBackgroundTask(grant); grant = .invalid }
        }
        Task {
            await work()
            if grant != .invalid { UIApplication.shared.endBackgroundTask(grant); grant = .invalid }
        }
    }
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            let operation = Task { @MainActor in
                AppLaunch.restoringBluetooth=true
                schedule()
                await CollectorModel.shared.backgroundWake()
                task.setTaskCompleted(success: !Task.isCancelled)
            }
            task.expirationHandler = { operation.cancel() }
        }
    }
    static func schedule() {
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.requiresNetworkConnectivity = false
        request.requiresExternalPower = false
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        // This is a fallback opportunity. Bluetooth and upload events drive collection.
        try? BGTaskScheduler.shared.submit(request)
    }
}

@MainActor final class ConnectionMonitor {
    private let monitor = NWPathMonitor()
    private var last: String?
    var onChange: ((String, Bool) -> Void)?
    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            let name = !online ? "Offline" : path.usesInterfaceType(.cellular) ? "Mobile data" :
                path.usesInterfaceType(.wifi) ? "Wi-Fi" : "Connected"
            Task { @MainActor in
                guard let self, name != self.last else { return }
                self.last = name
                self.onChange?(name, online)
            }
        }
        monitor.start(queue: DispatchQueue(label: "Pendant.network"))
    }
}
