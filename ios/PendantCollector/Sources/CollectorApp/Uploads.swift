import Foundation
import UIKit
#if SWIFT_PACKAGE
import CollectorCore
#endif

@MainActor final class UploadLease {
    private var identifier = UIBackgroundTaskIdentifier.invalid
    init(cancel: @escaping () -> Void) {
        identifier = UIApplication.shared.beginBackgroundTask(withName: "Upload saved recordings") { [weak self] in
            Task { @MainActor in cancel(); self?.end() }
        }
    }
    func end() {
        guard identifier != .invalid else { return }
        let value = identifier; identifier = .invalid
        UIApplication.shared.endBackgroundTask(value)
    }
}

@MainActor final class BackgroundUploads: NSObject, @preconcurrency URLSessionDataDelegate {
    static let shared = BackgroundUploads()
    static let identifier = (Bundle.main.bundleIdentifier ?? "PendantCollector") + ".uploads"
    var store: PageStore?
    var completion: (() -> Void)?
    var onResult: ((Bool, Int?) async -> Void)?
    private var received = [Int: Data]()
    private var cellularMetrics = [String: Bool]()
    private var backgroundTasks = [String: URLSessionTask]()
    private struct LiveTransfer { let task: URLSessionUploadTask; let lease: UploadLease }
    private var liveTasks = [String: LiveTransfer]()
    private var scheduling = false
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
    private lazy var immediate: URLSession = {
        let c = URLSessionConfiguration.default
        c.allowsCellularAccess = true
        c.allowsExpensiveNetworkAccess = true
        c.allowsConstrainedNetworkAccess = true
        c.waitsForConnectivity = false
        c.httpMaximumConnectionsPerHost = 2
        c.timeoutIntervalForRequest = 8
        c.timeoutIntervalForResource = 10
        return URLSession(configuration: c, delegate: self, delegateQueue: .main)
    }()

    func schedule(_ uploads: [PendingUpload], base: URL, token: String) async {
        guard !scheduling else { return }
        scheduling = true; defer { scheduling = false }
        // One reconciliation per batch, rather than an IPC request per file.
        let existing = await session.allTasks
        backgroundTasks = Dictionary(existing.compactMap { task -> (String, URLSessionTask)? in
            guard let id = task.taskDescription, task.state != .completed, task.state != .canceling else { return nil }
            return (id, task)
        }, uniquingKeysWith: { _, b in b })
        let cellular = UserDefaults.standard.object(forKey: "collector.cellular") as? Bool ?? true
        for upload in uploads {
            guard retries[upload.id]?.isDue(at: Date()) != false else { continue }
            let request = UploadPolicy.request(base: base, token: token, cellular: cellular)
            if backgroundTasks[upload.id] == nil {
                let task = session.uploadTask(with: request, fromFile: upload.file)
                task.taskDescription = upload.id
                task.countOfBytesClientExpectsToSend = (try? upload.file.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init) ?? NSURLSessionTransferSizeUnknown
                task.countOfBytesClientExpectsToReceive = 4096
                backgroundTasks[upload.id] = task
                task.resume()
            }
            // CoreBluetooth grants execution for a real accessory event. Use
            // that opportunity immediately; the OS queue remains the fallback.
            if liveTasks.count < 2, liveTasks[upload.id] == nil {
                startImmediate(upload, request: request)
            }
        }
    }
    private func startImmediate(_ upload: PendingUpload, request: URLRequest) {
        var request = request; request.timeoutInterval = 8
        let id = upload.id
        let task = immediate.uploadTask(with: request, fromFile: upload.file) { [weak self] data, response, error in
            Task { @MainActor in
                guard let self else { return }
                let transfer = self.liveTasks.removeValue(forKey: id)
                defer { transfer?.lease.end() }
                let key = transfer.map { self.metricsKey(self.immediate, $0.task) }
                let cellular = key.flatMap { self.cellularMetrics.removeValue(forKey: $0) }
                await self.finish(id: id, data: data, response: response, error: error, cellular: cellular, transport: "immediate")
            }
        }
        task.taskDescription = id
        let lease = UploadLease { task.cancel() }
        liveTasks[id] = LiveTransfer(task: task, lease: lease)
        task.resume()
    }
    func retryNow() { retries.removeAll(); saveRetries() }
    func policyChanged() async {
        for transfer in liveTasks.values { transfer.task.cancel() }
        for task in await session.allTasks { task.cancel() }
    }
    private func saveRetries() {
        if let data = try? JSONEncoder().encode(retries) {
            UserDefaults.standard.set(data, forKey: "collector.uploadRetries")
        }
    }
    private func metricsKey(_ session: URLSession, _ task: URLSessionTask) -> String {
        (session.configuration.identifier ?? "immediate") + ":" + String(task.taskIdentifier)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard session.configuration.identifier != nil else { return }
        if (received[dataTask.taskIdentifier]?.count ?? 0) + data.count <= 65536 {
            received[dataTask.taskIdentifier, default: Data()].append(data)
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        if !metrics.transactionMetrics.isEmpty {
            cellularMetrics[metricsKey(session, task)] = metrics.transactionMetrics.contains { $0.isCellular }
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // Completion-handler tasks on the immediate session are handled above.
        guard session.configuration.identifier != nil, let id = task.taskDescription else { return }
        let body = received.removeValue(forKey: task.taskIdentifier)
        let cellular = cellularMetrics.removeValue(forKey: metricsKey(session, task))
        if backgroundTasks[id]?.taskIdentifier == task.taskIdentifier { backgroundTasks[id] = nil }
        processingResults += 1
        Task { @MainActor in
            await finish(id: id, data: body, response: task.response, error: error, cellular: cellular, transport: "background")
            processingResults -= 1
            finishIfReady()
        }
    }
    private func finish(id: String, data: Data?, response: URLResponse?, error: Error?, cellular: Bool?, transport: String) async {
        if (error as? URLError)?.code == .cancelled { return }
        let http = response as? HTTPURLResponse
        let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        let success = error == nil && http?.statusCode == 200 && body?["stored"] as? Bool == true
        // The other transport may already have committed this exact file.
        if !success, let pending = try? await store?.pending(), !pending.contains(where: { $0.id == id }) { return }
        var saved = false
        if success {
            do {
                guard let store else { throw NetworkError.invalidConfiguration }
                try await store.markUploaded(id: id)
                saved = true; retries[id] = nil
                UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "collector.lastUpload")
                if transport == "immediate" { backgroundTasks[id]?.cancel() }
                else { liveTasks[id]?.task.cancel() }
            } catch {
                retries[id] = UploadRetry(attempts: (retries[id]?.attempts ?? 0) + 1, now: Date())
            }
        } else {
            let retryAfter = http?.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init)
            retries[id] = UploadRetry(attempts: (retries[id]?.attempts ?? 0) + 1, now: Date(), retryAfter: retryAfter)
        }
        saveRetries()
        let chunkID = (body?["chunkId"] as? String).flatMap(UUID.init(uuidString:))?.uuidString.lowercased()
        try? await store?.observeUpload(cellular: cellular, httpStatus: http?.statusCode, stored: saved,
            transport: transport, inBackground: UIApplication.shared.applicationState == .background, chunkID: chunkID)
        await onResult?(saved, http?.statusCode)
    }
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        finishedEvents = true; finishIfReady()
    }
    private func finishIfReady() {
        guard finishedEvents, processingResults == 0, let completion else { return }
        self.completion = nil; finishedEvents = false; completion()
    }
    func activate() { _ = session }
}

final class CollectorAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        AppLaunch.restoringBluetooth = launchOptions?[.bluetoothCentrals] != nil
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
