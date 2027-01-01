import Foundation
import UIKit
import Observation
#if SWIFT_PACKAGE
import CollectorCore
#endif

@MainActor final class UploadLease {
    @ObservationIgnored private var identifier = UIBackgroundTaskIdentifier.invalid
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

@MainActor @Observable final class BackgroundUploads: NSObject, @preconcurrency URLSessionDataDelegate {
    static let shared = BackgroundUploads()
    static let identifier = (Bundle.main.bundleIdentifier ?? "PendantCollector") + ".uploads"
    private(set) var activeTransfers=0
    private(set) var scheduledTransfers=0
    private(set) var lastProgressAt:Date?
    private(set) var nextRetryAt:Date?
    private(set) var lastProblem:String?
    @ObservationIgnored private var sendingIDs=Set<String>()
    @ObservationIgnored private var committingIDs=Set<String>()
    var store: PageStore?
    var completion: (() -> Void)?
    var onResult: ((Bool, Int?) async -> Void)?
    @ObservationIgnored private var received = [Int: Data]()
    @ObservationIgnored private var cellularMetrics = [String: Bool]()
    @ObservationIgnored private var backgroundTasks = [String: URLSessionTask]()
    private struct LiveTransfer { let task: URLSessionUploadTask; let lease: UploadLease }
    @ObservationIgnored private var liveTasks = [String: LiveTransfer]()
    @ObservationIgnored private var scheduling = false
    @ObservationIgnored private var systemFallbackIDs=Set<String>()
    @ObservationIgnored private var handoffIDs=Set<String>()
    @ObservationIgnored private var migrateQueuedTransfers=UserDefaults.standard.integer(forKey:"collector.uploadRouteRevision")<2
    @ObservationIgnored private var processingResults = 0
    @ObservationIgnored private var finishedEvents = false
    @ObservationIgnored private var retries: [String: UploadRetry] = {
        guard let data = UserDefaults.standard.data(forKey: "collector.uploadRetries") else { return [:] }
        return (try? JSONDecoder().decode([String: UploadRetry].self, from: data)) ?? [:]
    }()
    @ObservationIgnored private lazy var session: URLSession = {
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
    @ObservationIgnored private lazy var immediate: URLSession = {
        let c = URLSessionConfiguration.default
        c.allowsCellularAccess = true
        c.allowsExpensiveNetworkAccess = true
        c.allowsConstrainedNetworkAccess = true
        c.waitsForConnectivity = false
        c.httpMaximumConnectionsPerHost = 2
        c.timeoutIntervalForRequest = 30
        c.timeoutIntervalForResource = 60
        return URLSession(configuration: c, delegate: self, delegateQueue: .main)
    }()

    func schedule(_ uploads: [PendingUpload], base: URL, token: String) async {
        guard !scheduling else { return }
        scheduling = true; defer { scheduling = false }
        // One reconciliation per batch, rather than an IPC request per file.
        let existing = await session.allTasks
        guard let store,let current=try? await store.pending() else{return}
        let pendingIDs=Set(current.map(\.id))
        systemFallbackIDs.formIntersection(pendingIDs);handoffIDs.formIntersection(pendingIDs)
        if migrateQueuedTransfers {
            migrateQueuedTransfers=false
            UserDefaults.standard.set(2,forKey:"collector.uploadRouteRevision")
            for task in existing where task.countOfBytesSent==0 && task.state != .completed && task.state != .canceling {
                guard let id=task.taskDescription,pendingIDs.contains(id) else{continue}
                // Wait for cancellation completion before using another transport.
                handoffIDs.insert(id);task.cancel()
            }
        }
        for task in existing {
            if task.state == .canceling,let id=task.taskDescription,pendingIDs.contains(id) {handoffIDs.insert(id)}
            if let id=task.taskDescription,!pendingIDs.contains(id){task.cancel()}
        }
        backgroundTasks = Dictionary(existing.compactMap { task -> (String, URLSessionTask)? in
            guard let id = task.taskDescription,pendingIDs.contains(id),task.state != .completed, task.state != .canceling else { return nil }
            return (id, task)
        }, uniquingKeysWith: { _, b in b })
        scheduledTransfers=backgroundTasks.count
        nextRetryAt=current.compactMap{retries[$0.id]?.after}.filter{$0>Date()}.min()
        let cellular = UserDefaults.standard.object(forKey: "collector.cellular") as? Bool ?? true
        for upload in uploads {
            guard pendingIDs.contains(upload.id),!committingIDs.contains(upload.id),retries[upload.id]?.isDue(at:Date()) != false else{continue}
            let request = UploadPolicy.request(base: base, token: token, cellular: cellular)
            switch CollectorEnergy.transport(backgroundFallback:systemFallbackIDs.contains(upload.id),
                hasBackground:backgroundTasks[upload.id] != nil,hasImmediate:liveTasks[upload.id] != nil,immediateCount:liveTasks.count,handoffPending:handoffIDs.contains(upload.id),
                thermalLimited:ProcessInfo.processInfo.thermalState == .serious || ProcessInfo.processInfo.thermalState == .critical) {
            case .background:
                let task = session.uploadTask(with: request, fromFile: upload.file)
                task.taskDescription = upload.id
                task.countOfBytesClientExpectsToSend = (try? upload.file.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init) ?? NSURLSessionTransferSizeUnknown
                task.countOfBytesClientExpectsToReceive = 4096
                backgroundTasks[upload.id] = task
                scheduledTransfers=backgroundTasks.count
                task.resume()
            case .immediate:startImmediate(upload,request:request)
            case .none:break
            }
        }
    }
    private func startImmediate(_ upload: PendingUpload, request: URLRequest) {
        var request = request; request.timeoutInterval = 30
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
    func isActivelySending(at now:Date)->Bool {activeTransfers>0 && (lastProgressAt.map{now.timeIntervalSince($0)<15} ?? false)}
    func retryNow(){retries.removeAll();systemFallbackIDs.removeAll();lastProblem=nil;saveRetries()}
    // Preserve every file and allow requests that sent bytes to finish.
    func reauthorizeUnsent() async {
        guard !scheduling else { return }
        scheduling = true
        defer { scheduling = false }
        for task in await session.allTasks where task.countOfBytesSent == 0 &&
            task.state != .completed && task.state != .canceling {
            guard let id = task.taskDescription else { continue }
            handoffIDs.insert(id)
            task.cancel()
        }
    }
    func policyChanged() async {
        for transfer in liveTasks.values { transfer.task.cancel() }
        for task in await session.allTasks { task.cancel() }
    }
    private func saveRetries() {
        nextRetryAt=retries.values.map(\.after).filter{$0>Date()}.min()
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
    func urlSession(_ session:URLSession,task:URLSessionTask,didSendBodyData bytesSent:Int64,totalBytesSent:Int64,totalBytesExpectedToSend:Int64) {
        guard bytesSent>0,let id=task.taskDescription else{return}
        sendingIDs.insert(id)
        let now=Date()
        if lastProgressAt.map({now.timeIntervalSince($0)>=0.5}) ?? true {lastProgressAt=now}
        activeTransfers=sendingIDs.count
    }
    func urlSession(_ session:URLSession,taskIsWaitingForConnectivity task:URLSessionTask) {
        if let id=task.taskDescription{sendingIDs.remove(id);activeTransfers=sendingIDs.count}
        lastProblem="Waiting for a network connection."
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
        if backgroundTasks[id]?.taskIdentifier == task.taskIdentifier {backgroundTasks[id]=nil;scheduledTransfers=backgroundTasks.count}
        processingResults += 1
        Task { @MainActor in
            await finish(id: id, data: body, response: task.response, error: error, cellular: cellular, transport: "background")
            processingResults -= 1
            finishIfReady()
        }
    }
    private func finish(id: String, data: Data?, response: URLResponse?, error: Error?, cellular: Bool?, transport: String) async {
        sendingIDs.remove(id);activeTransfers=sendingIDs.count
        let handedOff=handoffIDs.remove(id) != nil
        if (error as? URLError)?.code == .cancelled {
            if transport=="immediate" {systemFallbackIDs.insert(id)}
            else if handedOff {systemFallbackIDs.remove(id)}
            await onResult?(false,nil);return
        }
        if transport=="immediate",error != nil {systemFallbackIDs.insert(id)}
        if committingIDs.contains(id){return}
        let http = response as? HTTPURLResponse
        let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        let success = error == nil && http?.statusCode == 200 && body?["stored"] as? Bool == true
        // The other transport may already have committed this exact file.
        if !success, let pending = try? await store?.pending(), !pending.contains(where: { $0.id == id }) { return }
        var saved = false
        if success {
            committingIDs.insert(id);defer{committingIDs.remove(id)}
            do {
                guard let store else { throw NetworkError.invalidConfiguration }
                try await store.markUploaded(id: id)
                saved = true; retries[id] = nil;systemFallbackIDs.remove(id);lastProblem=nil
                UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "collector.lastUpload")
                if transport == "immediate" { backgroundTasks[id]?.cancel() }
                else { liveTasks[id]?.task.cancel() }
            } catch {
                retries[id] = UploadRetry(attempts: (retries[id]?.attempts ?? 0) + 1, now: Date())
            }
        } else {
            switch http?.statusCode ?? 0 {
            case 401,403:lastProblem="Refreshing sign-in before retrying."
            case 409:lastProblem="A saved recording needs conflict recovery. Original copies are retained."
            case 429:lastProblem="The server requested a delayed retry."
            case 500...599:lastProblem="The server is unavailable. Saved audio will retry."
            default:lastProblem=error == nil ? "The upload was not confirmed and will retry.":"Connection interrupted. Saved audio will retry."
            }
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
        application.registerForRemoteNotifications()
        return true
    }
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        guard identifier == BackgroundUploads.identifier else { completionHandler(); return }
        _ = CollectorModel.shared
        BackgroundUploads.shared.completion = completionHandler
        BackgroundUploads.shared.activate()
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
        PendantMonitor.shared.registered(data)
    }
    func application(_ application: UIApplication, didReceiveRemoteNotification info: [AnyHashable:Any],
                     fetchCompletionHandler completion: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let reason = info["pendantWake"] as? String else { completion(.noData); return }
        Task { @MainActor in
            let model = CollectorModel.shared
            await PendantMonitor.shared.recover(reason,model:model)
            PendantMonitor.shared.observe(model,force:true)
            completion(.noData)
        }
    }
    func applicationDidEnterBackground(_ application: UIApplication) {
        BackgroundWork.schedule()
        BackgroundWork.perform { await CollectorModel.shared.backgroundWake() }
    }
}
