import Foundation
import UIKit
#if SWIFT_PACKAGE
import CollectorCore
#endif

@MainActor final class BackgroundUploads: NSObject, @preconcurrency URLSessionDataDelegate {
    static let shared = BackgroundUploads()
    static let identifier = (Bundle.main.bundleIdentifier ?? "PendantCollector") + ".uploads"
    var store: PageStore?
    var completion: (() -> Void)?
    var onResult: ((Bool, Int?) async -> Void)?
    var onWaiting: (() -> Void)?
    private var received = [Int: Data]()
    private var cellularMetrics=[Int:Bool]()
    private var scheduling = Set<String>()
    private var processingResults = 0
    private var finishedEvents = false
    private var retries: [String: UploadRetry] = {
        guard let data = UserDefaults.standard.data(forKey: "collector.uploadRetries") else { return [:] }
        return (try? JSONDecoder().decode([String: UploadRetry].self, from: data)) ?? [:]
    }()
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        c.sessionSendsLaunchEvents = true
        c.isDiscretionary = false
        c.allowsCellularAccess = true
        c.allowsExpensiveNetworkAccess = true
        c.allowsConstrainedNetworkAccess = true
        c.waitsForConnectivity = true
        c.httpMaximumConnectionsPerHost = 2
        c.timeoutIntervalForRequest = 60
        c.timeoutIntervalForResource = 7 * 24 * 60 * 60
        return URLSession(configuration: c, delegate: self, delegateQueue: .main)
    }()
    func schedule(_ upload: PendingUpload, base: URL, token: String) async {
        guard !scheduling.contains(upload.id), retries[upload.id]?.isDue(at: Date()) != false else { return }
        scheduling.insert(upload.id)
        defer { scheduling.remove(upload.id) }
        let existing = await session.allTasks
        guard !existing.contains(where: { $0.taskDescription == upload.id }) else { return }
        let cellular = UserDefaults.standard.object(forKey: "collector.cellular") as? Bool ?? true
        let task = session.uploadTask(with: UploadPolicy.request(base: base, token: token, cellular: cellular), fromFile: upload.file)
        task.taskDescription = upload.id
        task.countOfBytesClientExpectsToSend = (try? upload.file.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init) ?? NSURLSessionTransferSizeUnknown
        task.countOfBytesClientExpectsToReceive = 4096
        task.resume()
    }
    func retryNow() { retries.removeAll(); saveRetries() }
    func policyChanged() async {
        // Only transport is canceled. Durable files remain queued for rescheduling.
        for task in await session.allTasks { task.cancel() }
    }
    private func saveRetries() {
        if let data = try? JSONEncoder().encode(retries) {
            UserDefaults.standard.set(data, forKey: "collector.uploadRetries")
        }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if (received[dataTask.taskIdentifier]?.count ?? 0) + data.count <= 65536 {
            received[dataTask.taskIdentifier, default: Data()].append(data)
        }
    }
    func urlSession(_ session: URLSession, taskIsWaitingForConnectivity task: URLSessionTask) { onWaiting?() }
    func urlSession(_ session:URLSession,task:URLSessionTask,didFinishCollecting metrics:URLSessionTaskMetrics) {
        if !metrics.transactionMetrics.isEmpty {cellularMetrics[task.taskIdentifier]=metrics.transactionMetrics.contains{$0.isCellular}}
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let body = received.removeValue(forKey: task.taskIdentifier)
        let cellular=cellularMetrics.removeValue(forKey:task.taskIdentifier)
        let response = task.response as? HTTPURLResponse
        let success = error == nil && response?.statusCode == 200 &&
            (body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["stored"] as? Bool == true
        guard let id = task.taskDescription else { return }
        processingResults += 1
        Task { @MainActor in
            var saved = false
            if success {
                do {
                    guard let store else { throw NetworkError.invalidConfiguration }
                    try await store.markUploaded(id: id)
                    saved = true
                    retries[id] = nil
                    UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "collector.lastUpload")
                } catch {
                    retries[id] = UploadRetry(attempts: (retries[id]?.attempts ?? 0) + 1, now: Date())
                }
            } else if (error as? URLError)?.code != .cancelled {
                let retryAfter = response?.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init)
                retries[id] = UploadRetry(attempts: (retries[id]?.attempts ?? 0) + 1, now: Date(), retryAfter: retryAfter)
            }
            saveRetries()
            try? await store?.observeUpload(cellular:cellular,httpStatus:response?.statusCode,stored:saved)
            await onResult?(saved, response?.statusCode)
            processingResults -= 1
            finishIfReady()
        }
    }
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        finishedEvents = true
        finishIfReady()
    }
    private func finishIfReady() {
        guard finishedEvents, processingResults == 0, let completion else { return }
        self.completion = nil
        finishedEvents = false
        completion()
    }
    func activate() { _ = session }
}

final class CollectorAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        AppLaunch.restoringBluetooth=launchOptions?[.bluetoothCentrals] != nil
        BackgroundWork.register()
        return true
    }
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        guard identifier == BackgroundUploads.identifier else { completionHandler(); return }
        _ = CollectorModel.shared
        BackgroundUploads.shared.completion = completionHandler
        BackgroundUploads.shared.activate()
    }
    func applicationDidEnterBackground(_ application: UIApplication) {
        BackgroundWork.schedule()
        BackgroundWork.perform { await CollectorModel.shared.backgroundWake() }
    }
}
