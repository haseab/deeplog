import CoreBluetooth
import Foundation
import SwiftUI
import Observation
import UIKit
#if SWIFT_PACKAGE
import CollectorCore
#endif

@MainActor @Observable final class CollectorModel:NSObject,@preconcurrency CBCentralManagerDelegate,@preconcurrency CBPeripheralDelegate {
    static let shared=CollectorModel()
    let session=CollectorSession()
    let store:PageStore
    var status="Ready to connect."
    var pagesSaved=0
    private(set) var transferActivity=TransferActivity()
    private(set) var transferHistorySaveFailed=false
    @ObservationIgnored private var transferReceipts=TransferActivity()
    @ObservationIgnored private var transferHistorySavedAt=Date.distantPast
    @ObservationIgnored private var transferFeedbackTask:Task<Void,Never>?
    private(set) var gapRecovery=GapRecovery()
    private(set) var gapRecoverySaveFailed=false
    var autoDiscardUnreadable=UserDefaults.standard.bool(forKey:"collector.autoDiscardUnreadable") {
        didSet{UserDefaults.standard.set(autoDiscardUnreadable,forKey:"collector.autoDiscardUnreadable")}
    }
    @ObservationIgnored private var unreadableGap=UnreadableGap()
    @ObservationIgnored private var unreadableSavedRevision:UInt64=0
    @ObservationIgnored private var unreadableConnection=UUID().uuidString
    @ObservationIgnored private var unreadablePass=UUID().uuidString
    @ObservationIgnored private var gapReplay=GapRecovery()
    @ObservationIgnored private var gapHistorySavedAt=Date.distantPast
    @ObservationIgnored private var modeProbe:TransferModeProbe?=ProcessInfo.processInfo.arguments.contains("--pendant-dual-mode-probe") ? TransferModeProbe():nil
    @ObservationIgnored private var probeRequestedMode=0
    @ObservationIgnored private var probeRevision:UInt64=0
    @ObservationIgnored private var probeSavedAt=Date.distantPast
    @ObservationIgnored private var probeRun=UUID().uuidString
    @ObservationIgnored private var probeStartupAttempts=0
    @ObservationIgnored private var probeStartupAt=Date.distantPast
    private(set) var backfillActive=false
    private(set) var lastLivePageAt:Date?
    private(set) var liveThrough:UInt64?
    private(set) var transferCursors:TransferCursorSnapshot?
    @ObservationIgnored private var backfillCursor:ReplayCursor?
    @ObservationIgnored private var liveBoundary:UInt64?
    @ObservationIgnored private var nextBackfillAt=Date.distantPast
    @ObservationIgnored private var cursorSavedAt=Date.distantPast
    @ObservationIgnored private var liveFlush:Task<Void,Never>?
    var pendingUploads=0
    var pendingAudioSeconds:Double?=0
    private var control=CollectionControl()
    var enabled:Bool {control.wantsCollection}
    var hasPairedPendant:Bool {
        UserDefaults.standard.string(forKey:"collector.peripheral").flatMap(UUID.init(uuidString:)) != nil
    }
    var canCollectLocally:Bool {control.mayConnect(knownDevice:hasPairedPendant,signedIn:session.signedIn)}
    var recoveryMessage:String?
    private(set) var storageWarning:String?
    @ObservationIgnored private var storageWatch=StorageWatch()
    @ObservationIgnored private var nextPrefixCheck=Date.distantPast
    var collectionRetryAt:Date? {control.retryAfter}
    var manuallyPaused:Bool {control.pausedByUser}
    var issue=""
    private(set) var saveFailure:String?
    var priorGap=false
    var recordingState:UInt64?
    var deviceWifiConnected:Bool?
    var lastAudioReceived:Date?
    private(set) var captureHealth=CaptureHealth()
    let captureAlerts=CaptureAlerts()
    private(set) var lastPageReceived:Date?
    var localAudioWaiting=false
    var pendingAudioKnown=false
    var lastDeviceContact:Date?
    var battery:Wire.Battery?
    var batteryObservedAt:Date?
    var isConnected=false
    var networkName="Checking network"
    var needsAccessorySetup=false
    var setupNeedsRelaunch=false
    var backgroundRecoveryEnabled=false
    var progress=CollectionProgress(oldest:0,newest:nil,free:nil,total:nil,savedThrough:nil)
    var lastUpload:Date?
    var serverProgress:ServerProgress?
    var serverContact:Date?
    private let network=ConnectionMonitor()
    @ObservationIgnored private var accessorySetup:AnyObject?
    @ObservationIgnored private var tailFlush:Task<Void,Never>?
    @ObservationIgnored private var storageSnapshot:Wire.Storage?
    @ObservationIgnored private var storageConfirmedGeneration:UInt64?
    @ObservationIgnored private var storageObservations=StorageObservationGate()
    @ObservationIgnored private var central:CBCentralManager!
    @ObservationIgnored private var peripheral:CBPeripheral?
    @ObservationIgnored private var tx:CBCharacteristic?
    @ObservationIgnored private var stream:CollectorStream?
    @ObservationIgnored private var assembler=Wire.Reassembler()
    @ObservationIgnored private var writes=BluetoothCommandQueue()
    @ObservationIgnored private var health=TransportRecovery()
    @ObservationIgnored private var acknowledgements=AcknowledgementRecovery()
    @ObservationIgnored private var counters=DeviceCounterRecovery()
    @ObservationIgnored private var reconnectTask:Task<Void,Never>?
    @ObservationIgnored private var counterCheck:Task<Void,Never>?
    @ObservationIgnored private var verifyingCounters=false
    @ObservationIgnored private var coverageObservedAt=Date.distantPast
    @ObservationIgnored private var disconnectRequestedAt:Date?
    @ObservationIgnored private var counter:UInt64=0
    private(set) var downloading=false
    private var inBackground:Bool {UIApplication.shared.applicationState != .active}
    private var bundleThreshold:Int {CollectorEnergy.batchPages(inBackground:inBackground,backlog:progress.pagesToDownload ?? 0)}
    private(set) var coolingDown=false
    @ObservationIgnored private var cloudRequests=CloudRequestGate()
    @ObservationIgnored private var thermalObserver:NSObjectProtocol?
    @ObservationIgnored private var saving=0
    @ObservationIgnored private var peakSaving=0
    @ObservationIgnored private var feedbackGate=CollectorFeedbackGate()
    @ObservationIgnored private var saveMilliseconds:Double?
    @ObservationIgnored private var storeMilliseconds:Double?
    @ObservationIgnored private var queueMilliseconds:Double?
    @ObservationIgnored private var remainingReplayMissing:[ClosedRange<UInt64>]?
    @ObservationIgnored private var gapSavedRevision:UInt64=0
    private(set) var savingPages=0
    private(set) var saveQueuePeak=0
    private(set) var lastPageSaveMilliseconds:Double?
    private(set) var lastPageStoreMilliseconds:Double?
    private(set) var lastPageQueueMilliseconds:Double?
    private(set) var duplicatePages=0
    private(set) var uploadHandoffs=0
    @ObservationIgnored private var duplicatePageCount=0
    @ObservationIgnored private var uploadHandoffCount=0
    private(set) var savedPageCount:UInt64?
    private(set) var missingPageCount:UInt64?
    private(set) var missingPage:UInt64?
    private(set) var missingGapPages:UInt64=0
    private(set) var lastDurablePage:UInt64?
    private(set) var uploadedThrough:UInt64?
    private(set) var transcribedThrough:UInt64?
    private(set) var releasedThrough:UInt64?
    private(set) var processingConfirmedThrough:Date?
    private(set) var checkpointObservedAt:Date?
    var monitorTotal: UInt64? { storageSnapshot?.total }
    private(set) var storageObservedAt:Date?
    private(set) var serverStatusError:String?
    private(set) var localQueueObservedAt:Date?
    @ObservationIgnored private var readCount=0
    @ObservationIgnored private var timer:Timer?
    @ObservationIgnored private var synchronizing=false
    @ObservationIgnored private var syncAgain=false
    @ObservationIgnored private var handlingStorage=false
    @ObservationIgnored private var pendingStorage:(value:Wire.Storage,generation:UInt64,observation:UInt64)?
    @ObservationIgnored private var transportGeneration:UInt64=0
    @ObservationIgnored private var freshStreamOnConnect=false
    @ObservationIgnored private var receivedBluetoothState=false
    private static let service=CBUUID(string:"632DE001-604C-446B-A80F-7963E950F3FB")
    private static let writeID=CBUUID(string:"632DE002-604C-446B-A80F-7963E950F3FB")
    private static let notifyID=CBUUID(string:"632DE003-604C-446B-A80F-7963E950F3FB")

    override init() {
        let folder=FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("PendantCollector",isDirectory:true)
        do {store=try PageStore(root:folder)}catch{fatalError("Could not open the durable collection queue. Existing files were preserved.")}
        super.init()
        if let data=UserDefaults.standard.data(forKey:"collector.captureHealth"),let state=try? JSONDecoder().decode(CaptureHealth.self,from:data) {captureHealth=state}
        unreadableGap=store.initialUnreadableGap
        if store.autoDiscardRequested {autoDiscardUnreadable=true}
        if store.transferProbeRequested {modeProbe=TransferModeProbe()}
        persistModeProbe(force:true)
        transferReceipts=store.initialTransferActivity;transferActivity=transferReceipts
        gapReplay=store.initialGapRecovery;gapSavedRevision=gapReplay.revision;gapReplay.resumeAfterLaunch(at:Date());persistGapRecovery(force:true)
        if let at=UserDefaults.standard.object(forKey:"collector.lastAudioReceived") as? Double {lastAudioReceived=Date(timeIntervalSince1970:at)}
        BackgroundUploads.shared.store=store
        BackgroundUploads.shared.onResult={ [weak self] success,httpStatus in
            guard let self else{return}
            if !success {self.issue="Upload pending. Local recordings are retained for retry."}
            else if self.issue=="Upload pending. Local recordings are retained for retry." {self.issue=""}
            if success {self.lastUpload=Date();self.captureAlerts.queue(waiting:false,lastUpload:self.lastUpload)}
            if httpStatus==401 {try? await self.session.refreshAccessToken()}
            await self.sync()
        }
        BackgroundUploads.shared.activate()
        control=CollectionControl(pausedByUser:UserDefaults.standard.bool(forKey:"collector.manuallyPaused"))
        if manuallyPaused { captureAlerts.pause() } else { captureAlerts.capture(captureHealth) }
        Task { await captureAlerts.refresh() }
        UserDefaults.standard.set(enabled,forKey:"collector.enabled")
        freshStreamOnConnect=UserDefaults.standard.bool(forKey:"collector.freshPairing")
        if let at=UserDefaults.standard.object(forKey:"collector.lastUpload") as? Double {lastUpload=Date(timeIntervalSince1970:at)}
        network.onChange={ [weak self] name,online in
            guard let self else{return};self.networkName=name
            if online {BackgroundWork.perform{await self.backgroundWake()}}
        }
        prepareAccessoryAuthorization()
        Task{
            if let data=try? await store.activityStatus(),let saved=try? JSONDecoder().decode(ServerProgress.self,from:data){serverProgress=saved}
            try? await store.recoverBundles();await sync()
        }
        let ticker=Timer(timeInterval:15,repeats:true){[weak self] _ in Task{@MainActor in await self?.tick()}}
        ticker.tolerance=3
        timer=ticker;RunLoop.main.add(ticker,forMode:.common)
        thermalObserver=NotificationCenter.default.addObserver(forName:ProcessInfo.thermalStateDidChangeNotification,object:nil,queue:.main){[weak self] _ in
            Task{@MainActor in self?.updateThermalState()}
        }
        updateThermalState()
    }
    private func updateThermalState() {
        let thermal=ProcessInfo.processInfo.thermalState
        let pause=thermal == .serious || thermal == .critical
        guard pause != coolingDown else{return}
        coolingDown=pause
        if pause {
            gapReplay.finish(outcome:"thermal_pause",at:Date());persistGapRecovery(force:true)
            downloading=false;backfillActive=false;backfillCursor=nil
            liveFlush?.cancel();liveFlush=nil;tailFlush?.cancel();tailFlush=nil
            health.observeRead(lastComplete:nil,savedThrough:nil,at:Date())
            send(.recordOnly)
            recoveryMessage="Phone is cooling down. New recordings remain on Pendant."
            BackgroundWork.perform{await BackgroundUploads.shared.policyChanged();if self.saving==0 {await self.flush()}}
        }else{
            if recoveryMessage=="Phone is cooling down. New recordings remain on Pendant." {recoveryMessage=nil}
            cloudRequests.requestRefresh()
            BackgroundWork.perform{await self.backgroundWake()}
        }
        publishConnection()
    }
    private func prepareAccessoryAuthorization() {
        if #available(iOS 18.0,*) {
            let setup=PendantAccessorySetup();accessorySetup=setup
            setup.onReady={ [weak self] identifier in
                guard let self else{return}
                if let identifier {UserDefaults.standard.set(identifier.uuidString,forKey:"collector.peripheral")}
                self.needsAccessorySetup=false;self.backgroundRecoveryEnabled=true
                if self.central==nil {self.makeCentralManager()}else{self.refreshConnection()}
            }
            setup.onNeedsSetup={ [weak self] in
                guard let self else{return}
                self.needsAccessorySetup=true
                if AppLaunch.restoringBluetooth {
                    if self.central==nil {self.makeCentralManager()}
                }else{self.status="Enable background recovery to connect your Pendant."}
                self.publishConnection()
            }
            setup.onError={ [weak self] in
                self?.needsAccessorySetup=true
                self?.issue="Accessory setup was not completed. Your Pendant recordings are preserved."
            }
            setup.activate()
        }else{makeCentralManager()}
    }
    func setupAccessory() {
        guard #available(iOS 18.0,*),let setup=accessorySetup as? PendantAccessorySetup else{return}
        // Migration must begin before a central manager is created.
        guard central==nil else{setupNeedsRelaunch=true;return}
        issue="";setup.showPicker()
    }
    func backgroundWake()async {
        updateThermalState()
        session.restoreStoredSession()
        retryUnreadableGapIfNeeded()
        stopGapReplayIfNeeded()
        persistGapRecovery()
        checkTransportHealth()
        if canCollectLocally,central?.state == .poweredOn {discover()}
        if saving==0 {
            do{try await store.recoverBundles()}catch{issue="Saved recordings need upload recovery. Originals were retained."}
            if stream != nil {await flush()}else{await sync()}
        }else{await sync()}
    }
    func refresh() {
        observeSaveFeedback(force:true)
        transferActivity=transferReceipts;gapRecovery=gapReplay
        persistTransferCursors(force:true)
        cloudRequests.requestRefresh();serverContact=nil;refreshConnection()
        BackgroundWork.perform{await self.backgroundWake()}
    }
    func isDeviceTransferActive(at now:Date)->Bool {
        enabled && downloading && isConnected && (lastPageReceived.map{now.timeIntervalSince($0)<10} ?? false)
    }
    func isServerWorking(at now:Date)->Bool {
        guard let contacted=serverContact,now.timeIntervalSince(contacted)<45,
              let server=serverProgress,server.processing>0,server.workerAvailable==true else{return false}
        return true
    }
    func retryUploads() {
        BackgroundUploads.shared.retryNow()
        BackgroundWork.perform{await self.sync()}
    }
    func cellularPolicyChanged() {
        BackgroundWork.perform{await BackgroundUploads.shared.policyChanged();await self.sync()}
    }
    private func updateProgress()async {
        guard let storage=storageSnapshot,let stream else{return}
        let generation=transportGeneration, observed=storageObservedAt
        let through=try? await store.savedThrough(pendant:stream.pendant,stream:stream.id)
        guard generation==transportGeneration,self.stream?.id==stream.id else{return}
        lastDurablePage=through
        var missing:MissingPages?
        if let newest=storage.newest,newest>storage.oldest {
            missing=try? await store.missingPages(pendant:stream.pendant,stream:stream.id,oldest:storage.oldest,lastComplete:newest-1)
        }
        guard generation==transportGeneration,self.stream?.id==stream.id else{return}
        remainingReplayMissing=missing?.ranges
        savedPageCount=missing?.saved ?? (storage.newest==storage.oldest ? 0:nil)
        missingPageCount=missing?.count ?? (storage.newest==storage.oldest ? 0:nil)
        missingPage=missing?.first;missingGapPages=missing?.leadingGap ?? 0
        if let missing {
            // Only holes followed by saved pages need recovery. A normal live
            // tail should keep streaming without replay limits or cooldowns.
            let hole=missing.first.flatMap { first -> UInt64? in
                guard let newest=storage.newest,newest>first,newest-1-first>=missing.leadingGap else{return nil}
                return first
            }
            unreadableGap.configure(pendant:stream.pendant,stream:stream.id,first:hole,count:hole == nil ? 0:missing.leadingGap)
            persistUnreadableGap()
            gapReplay.observeGap(stream:stream.id,first:hole,count:hole == nil ? 0:missing.leadingGap,at:Date())
            if backfillActive,gapReplay.active==nil,let cursor=backfillCursor {gapReplay.begin(goal:cursor.goal,from:cursor.first,at:Date())}
            persistGapRecovery()
        }
        progress=CollectionProgress(oldest:storage.oldest,newest:storage.newest,free:storage.free,total:storage.total,savedThrough:through,missingPages:missing?.count)
        if storageConfirmedGeneration == generation, storageObservations.validated,
           !verifyingCounters, observed == storageObservedAt, peripheral?.state == .connected,
           !CollectionFeedback.stale(observed, now: Date(), after: 45) {
            captureAlerts.observe(missing: missingPageCount, recording: storage.recordingState,
                lastImport: lastAudioReceived, queueFresh: !CollectionFeedback.stale(localQueueObservedAt, now: Date(), after: 60),
                used: progress.retainedPages, total: storage.total)
        }
        health.observeRead(lastComplete:downloading && (backfillActive || backfillCursor?.awaitingReplayObservations==true) && modeProbe?.running != true ? backfillCursor?.goal:nil,
            savedThrough:nil,progress:backfillCursor?.observedCount,at:Date())
        persistTransferCursors()
    }
    private func observeContact() {
        let now=Date()
        if lastDeviceContact.map({now.timeIntervalSince($0)>=1}) ?? true {lastDeviceContact=now}
    }
    private func observeBattery(_ value:Wire.Battery?) {
        guard let value else{return}
        if battery != value {battery=value}
        captureAlerts.battery(value)
        batteryObservedAt=Date()
    }
    private func makeCentralManager() {
        receivedBluetoothState=false
        central=CBCentralManager(delegate:self,queue:nil,options:[CBCentralManagerOptionRestoreIdentifierKey:"PendantCollector.central"])
    }
    func refreshConnection() {
        guard let manager=central else{return}
        // Foregrounding is a separate recovery opportunity from delegate events.
        // Preserve a paused collector and never repeatedly recreate at startup.
        if canCollectLocally,receivedBluetoothState,
           (CBCentralManager.authorization == .allowedAlways || backgroundRecoveryEnabled),
           manager.state == .poweredOff || manager.state == .resetting || manager.state == .unknown {
            reconnect();return
        }
        applyBluetoothState(manager)
        Task{await sync()}
    }
    func reconnect() {
        guard canCollectLocally else{return}
        reconnectTask?.cancel();reconnectTask=nil;health.reset()
        if central?.state == .poweredOn {
            central.stopScan()
            if let device=peripheral {central.cancelPeripheralConnection(device)}
        }
        central?.delegate=nil;peripheral?.delegate=nil
        peripheral=nil;resetTransport();central=nil
        status="Checking Bluetooth…"
        publishConnection()
        // Release the previous manager before recreating its restoration identity.
        Task{@MainActor [weak self] in
            await Task.yield()
            guard let self,self.central==nil else{return}
            self.makeCentralManager()
            await self.sync()
        }
    }
    private func publishConnection() {
        let radio:String
        switch central?.state {
        case .poweredOn:radio="poweredOn"
        case .poweredOff:radio="poweredOff"
        case .unauthorized:radio="unauthorized"
        case .unsupported:radio="unsupported"
        case .resetting:radio="resetting"
        default:radio="initializing"
        }
        let authorization=String(describing:CBCentralManager.authorization)
        let collecting=enabled,connected=peripheral?.state == .connected,contact=lastDeviceContact
        if isConnected != connected {isConnected=connected}
        let uploads=BackgroundUploads.shared,formatter=ISO8601DateFormatter()
        let diagnostic=CollectionDiagnostics(manuallyPaused:manuallyPaused,transferActive:downloading && enabled,
            pendingUploads:pendingUploads,pendingAudioSeconds:pendingAudioSeconds,activeUploads:uploads.activeTransfers,
            scheduledUploads:uploads.scheduledTransfers,nextUploadRetryAt:uploads.nextRetryAt.map{formatter.string(from:$0)},
            collectionRetryAt:collectionRetryAt.map{formatter.string(from:$0)},uploadProblem:uploads.lastProblem,issue:issue,saveFailure:saveFailure,
            captureFaultCode:captureHealth.faultCode,captureFaultAt:captureHealth.faultAt.map{formatter.string(from:$0)},
            latestCapturedAudioAt:captureHealth.audioAt.map{formatter.string(from:$0)},
            savingPages:saving,peakSavingPages:peakSaving,lastPageSaveMilliseconds:saveMilliseconds,
            lastPageStoreMilliseconds:storeMilliseconds,lastPageQueueMilliseconds:queueMilliseconds,
            duplicatePages:duplicatePageCount,uploadHandoffs:uploadHandoffCount,missingPages:missingPageCount,
            firstMissingPage:missingPage,firstMissingRangePages:missingGapPages,
            automaticDiscardLimit:autoDiscardUnreadable ? 499:nil,unreadableCompletePasses:unreadableGap.completePasses.count,
            unreadableReconnectSeen:Set(unreadableGap.completePasses.map(\.connection)).count>=2)
        Task{try? await store.observeConnection(radio:radio,authorization:authorization,
            collecting:collecting,connected:connected,lastContact:contact,backgroundRecovery:backgroundRecoveryEnabled,
            setupNeeded:needsAccessorySetup,audioReceivedAt:lastAudioReceived,diagnostics:diagnostic)}
    }
    func start() {
        guard session.signedIn || hasPairedPendant else{return}
        reconnectTask?.cancel();reconnectTask=nil;health.reset()
        control.start();captureAlerts.resume();issue="";UserDefaults.standard.set(false,forKey:"collector.manuallyPaused");UserDefaults.standard.set(true,forKey:"collector.enabled");BackgroundUploads.shared.retryNow()
        if needsAccessorySetup {setupAccessory()}else if central?.state == .poweredOn {discover()}
        Task{await sync()}
    }
    func pairPendant() {
        guard session.signedIn else{return}
        reconnectTask?.cancel();reconnectTask=nil;health.reset()
        let previous=stream
        let device=peripheral
        peripheral?.delegate=nil;resetTransport();peripheral=nil;stream=nil
        freshStreamOnConnect=true;captureAlerts.pause();control.start();captureAlerts.resume();issue=""
        UserDefaults.standard.set(true,forKey:"collector.freshPairing")
        UserDefaults.standard.set(false,forKey:"collector.manuallyPaused")
        UserDefaults.standard.set(true,forKey:"collector.enabled")
        UserDefaults.standard.removeObject(forKey:"collector.peripheral")
        if central?.state == .poweredOn {
            central.stopScan()
            if let device {central.cancelPeripheralConnection(device)}
            status="Finding Pendant for pairing…";discover()
        }
        Task {
            if let previous {
                do{while let _=try await store.bundle(pendant:previous.pendant,stream:previous.id) {}}
                catch{issue="Earlier saved recordings were retained for recovery."}
            }
            await sync()
        }
    }
    func pause() {
        reconnectTask?.cancel();reconnectTask=nil;health.reset()
        control.pause();captureAlerts.pause();UserDefaults.standard.set(true,forKey:"collector.manuallyPaused");UserDefaults.standard.set(false,forKey:"collector.enabled")
        if let device=peripheral,central?.state == .poweredOn {central.cancelPeripheralConnection(device)}
        resetTransport()
        PendantMonitor.shared.observe(self, force:true)
        status="Collection paused by you. Saved recordings continue uploading."
        BackgroundWork.perform{if self.saving==0 {await self.flush()}else{await self.sync()}}
    }
    func centralManagerDidUpdateState(_ central:CBCentralManager) {
        guard central === self.central else{return}
        receivedBluetoothState=true
        applyBluetoothState(central)
    }
    private func applyBluetoothState(_ central:CBCentralManager) {
        defer{publishConnection()}
        if central.state == .poweredOn {
            if canCollectLocally {status="Finding Pendant…";discover()}
            else {status="Collection paused by you. Saved recordings continue uploading."}
        }else{
            peripheral?.delegate=nil;resetTransport();peripheral=nil
            switch central.state {
            case .poweredOff:status="Bluetooth is off. Collection will reconnect when it is on."
            case .unauthorized:status="Bluetooth access is disabled for Pendant. Enable it in Settings."
            case .unsupported:status="Bluetooth is not supported on this device."
            default:status="Bluetooth is restarting. Saved pages remain queued."
            }
            Task{if self.saving==0 {await self.flush()}else{await self.sync()}}
        }
    }
    func centralManager(_ central:CBCentralManager,willRestoreState dict:[String:Any]) {
        guard central === self.central else{return}
        guard let devices=dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral],let device=devices.first else{return}
        peripheral=device;device.delegate=self
        if device.state == .connected {health.enter(.services,at:Date());device.discoverServices([Self.service])}
    }
    private func discover() {
        guard let central,central.state == .poweredOn,canCollectLocally else{return}
        if let retry=health.retryAt,retry>Date() {scheduleReconnect(at:retry);return}
        if let device=peripheral {
            switch device.state {
            case .connected:
                if tx != nil,health.stage == .ready {send(.status)}
                else if health.stage == .idle || health.stage == .connecting || (tx==nil && health.stage == .ready) {
                    health.enter(.services,at:Date());device.discoverServices([Self.service])
                }
            case .disconnected:status="Reconnecting…";health.enter(.connecting,at:Date());central.connect(device)
            case .connecting:status="Connecting…"
            case .disconnecting:status="Waiting to reconnect…"
            @unknown default:break
            }
            return
        }
        let devices=central.retrieveConnectedPeripherals(withServices:[Self.service])
        let saved=UserDefaults.standard.string(forKey:"collector.peripheral")
        if let device=devices.first(where:{$0.identifier.uuidString==saved}) ?? (devices.count==1 ? devices.first:nil) {attach(device);return}
        if devices.count>1 {issue="More than one Pendant is connected. Disconnect the extra device before continuing.";return}
        if let saved,let identifier=UUID(uuidString:saved),let device=central.retrievePeripherals(withIdentifiers:[identifier]).first {
            attach(device);return
        }
        status="Finding Pendant…";central.scanForPeripherals(withServices:[Self.service])
    }
    private func attach(_ device:CBPeripheral) {
        guard peripheral==nil else{return}
        central.stopScan();peripheral=device;device.delegate=self
        UserDefaults.standard.set(device.identifier.uuidString,forKey:"collector.peripheral")
        status="Connecting…";health.enter(.connecting,at:Date());central.connect(device)
    }
    func centralManager(_ central:CBCentralManager,didDiscover device:CBPeripheral,advertisementData:[String:Any],rssi:NSNumber){guard central === self.central,canCollectLocally else{return};attach(device)}
    func centralManager(_ central:CBCentralManager,didConnect device:CBPeripheral){
        guard central === self.central,peripheral === device else{return}
        reconnectTask?.cancel();reconnectTask=nil
        health.enter(.services,at:Date());publishConnection();device.discoverServices([Self.service])
    }
    func centralManager(_ central:CBCentralManager,didFailToConnect device:CBPeripheral,error:Error?){
        guard central === self.central,peripheral === device else{return}
        recoverConnection("The Pendant connection could not be completed.")
    }
    func centralManager(_ central:CBCentralManager,didDisconnectPeripheral device:CBPeripheral,error:Error?){guard central === self.central else{return};lostConnection(device)}
    private func resetTransport(){
        battery=nil; batteryObservedAt=nil
        if modeProbe?.startedAt != nil,modeProbe?.running==true {modeProbe?.interrupted(at:Date());persistModeProbe(force:true)}
        gapReplay.finish(outcome:"connection_interrupted",at:Date());persistGapRecovery(force:true)
        unreadableConnection=UUID().uuidString;unreadablePass=UUID().uuidString
        transportGeneration &+= 1
        tx=nil;writes.reset();counter=0;assembler=Wire.Reassembler();downloading=false
        backfillActive=false;backfillCursor=nil;liveBoundary=nil;nextBackfillAt=Date.distantPast
        liveFlush?.cancel();liveFlush=nil
        tailFlush?.cancel();tailFlush=nil;counterCheck?.cancel();counterCheck=nil
        health.resetLink();acknowledgements.resetLink();counters.reset();storageObservations.reset();verifyingCounters=false;storageConfirmedGeneration=nil
        pendingStorage=nil;coverageObservedAt=Date.distantPast
        uploadedThrough=nil;transcribedThrough=nil;releasedThrough=nil;processingConfirmedThrough=nil;checkpointObservedAt=nil
    }
    private func lostConnection(_ device:CBPeripheral){
        guard peripheral === device else{return}
        resetTransport()
        status=manuallyPaused ? "Collection paused by you. Saved recordings continue uploading.":"Disconnected. Local recordings remain queued."
        disconnectRequestedAt=nil
        if canCollectLocally,central?.state == .poweredOn {
            // A pending connection belongs to CoreBluetooth and survives suspension.
            peripheral=device
            if let retry=health.retryAt,retry>Date(){scheduleReconnect(at:retry)}
            else{health.enter(.connecting,at:Date());central.connect(device)}
        }else{peripheral=nil}
        publishConnection();Task{await sync()}
    }
    func peripheral(_ device:CBPeripheral,didDiscoverServices error:Error?) {
        guard peripheral === device,device.state == .connected else{return}
        guard error==nil,let service=device.services?.first(where:{$0.uuid==Self.service}) else{recoverConnection("Pendant service could not be read.");return}
        health.enter(.characteristics,at:Date())
        device.discoverCharacteristics([Self.writeID,Self.notifyID],for:service)
    }
    func peripheral(_ device:CBPeripheral,didDiscoverCharacteristicsFor service:CBService,error:Error?) {
        guard peripheral === device,device.state == .connected else{return}
        guard error==nil,let control=service.characteristics?.first(where:{$0.uuid==Self.writeID}),
            let notify=service.characteristics?.first(where:{$0.uuid==Self.notifyID}) else{recoverConnection("Pendant connection is incomplete.");return}
        tx=control
        if notify.isNotifying {health.enter(.ready,at:Date());send(.syncClock(UInt64(Date().timeIntervalSince1970*1000)))}
        else{health.enter(.notifications,at:Date());device.setNotifyValue(true,for:notify)}
    }
    func peripheral(_ device:CBPeripheral,didUpdateNotificationStateFor characteristic:CBCharacteristic,error:Error?) {
        guard peripheral === device,device.state == .connected else{return}
        guard characteristic.uuid==Self.notifyID else{return}
        guard error==nil,characteristic.isNotifying else{recoverConnection("Could not receive Pendant data.");return}
        health.enter(.ready,at:Date())
        send(.syncClock(UInt64(Date().timeIntervalSince1970*1000)))
    }
    func peripheral(_ device:CBPeripheral,didWriteValueFor characteristic:CBCharacteristic,error:Error?) {
        guard peripheral === device,device.state == .connected else{return}
        guard characteristic.uuid==Self.writeID,let command=writes.completed() else{return}
        if error != nil {
            if case .acknowledge=command {acknowledgements.failed(at:Date())}
            recoverConnection("A Bluetooth request was interrupted.");return
        }
        if modeProbe?.running==true {
            if case .download=command {modeProbe?.written(mode:probeRequestedMode==2 ? 2:0,at:Date());persistModeProbe(force:true)}
            if case .downloadAndLive=command {modeProbe?.written(mode:1,at:Date());persistModeProbe(force:true)}
        }
        if case .manualDelete=command {send(.status)}
        if case .syncClock=command {send(.info)}
        if case .info=command {send(.status)}
        if case .acknowledge=command {
            acknowledgements.writeSucceeded(at:Date())
            let generation=transportGeneration
            if let storage=storageSnapshot,let state=stream {
                BackgroundWork.perform {
                    do{try await self.confirmAcknowledgement(storage:storage,state:state,generation:generation);await self.sync()}
                    catch{self.issue="Device storage confirmation will retry. Saved recordings are retained."}
                }
            }
            send(.status)
        }
        pumpWrites()
    }
    func peripheral(_ device:CBPeripheral,didUpdateValueFor characteristic:CBCharacteristic,error:Error?) {
        guard peripheral === device,device.state == .connected,characteristic.uuid==Self.notifyID else{return}
        if error != nil {recoverConnection("Bluetooth data could not be read.");return}
        guard let data=characteristic.value,let payload=assembler.accept(data) else{return}
        advanceModeProbe()
        if modeProbe?.running==true,let live=Wire.liveAudio(payload) {
            let generation=transportGeneration,run=probeRun
            Task {
                do {
                    try await store.saveLiveProbePacket(payload,run:run)
                    guard generation==transportGeneration else{return}
                    modeProbe?.liveSaved(bytes:live.data.count);persistModeProbe()
                    send(.acknowledgeLive(live.sequence))
                }catch {
                    modeProbe?.saveFailed();modeProbe?.interrupted(at:Date());persistModeProbe(force:true)
                    probeRequestedMode=2;send(.download)
                }
            }
            return
        }
        if downloading,let receipt=Wire.storageReceipt(payload) {
            switch receipt {
            case .page(let index):persistPage(payload,index:index)
            case .rejected(let page,let reason,let code):
                observeContact()
                if backfillActive {
                    unreadableGap.rejected(page:page,reason:reason,code:code,pass:unreadablePass,connection:unreadableConnection)
                    persistUnreadableGap()
                }
                gapReplay.rejected(page:page,reason:reason,firmwareCode:code)
                if reason=="firmware_read_error",let page {backfillCursor?.receive(page,at:Date())}
                persistGapRecovery()
                retryUnreadableGapIfNeeded()
                stopGapReplayIfNeeded()
            }
            return
        }
        guard let reply=Wire.Reply(payload) else{return}
        observeContact()
        switch reply {
        case .firmware:break
        case .battery(let battery):observeBattery(battery)
        case .storage(let storage):
            health.receivedStatus(at:Date(),transportReady:tx != nil)
            if recoveryMessage=="Connection interrupted. Retrying automatically." {recoveryMessage=nil}
            let observation=storageObservations.begin(),generation=transportGeneration
            storageConfirmedGeneration=nil
            BackgroundWork.perform{await self.handleStorage(storage,generation:generation,observation:observation)}
        case .page:break
        }
    }
    private func observeSaveFeedback(milliseconds:Double?=nil,serviceMilliseconds:Double?=nil,force:Bool=false) {
        if let milliseconds {saveMilliseconds=milliseconds}
        if let serviceMilliseconds,let milliseconds {
            storeMilliseconds=serviceMilliseconds;queueMilliseconds=max(0,milliseconds-serviceMilliseconds)
        }
        guard feedbackGate.permits(at:Date(),inBackground:inBackground,force:force) else{return}
        savingPages=saving;saveQueuePeak=peakSaving
        lastPageSaveMilliseconds=saveMilliseconds;lastPageStoreMilliseconds=storeMilliseconds
        lastPageQueueMilliseconds=queueMilliseconds
        duplicatePages=duplicatePageCount;uploadHandoffs=uploadHandoffCount
    }
    private func publishTransferActivity() {
        guard !inBackground else{persistTransferActivity();return}
        guard transferFeedbackTask==nil else{return}
        transferFeedbackTask=Task{[weak self] in
            try? await Task.sleep(for:.seconds(1))
            guard let self else{return}
            if !self.inBackground {self.transferActivity=self.transferReceipts}
            self.persistTransferActivity()
            self.transferFeedbackTask=nil
        }
    }
    func persistTransferActivity(force:Bool=false) {
        let now=Date()
        guard transferReceipts.revision>0,force || now.timeIntervalSince(transferHistorySavedAt)>=5 else{return}
        transferHistorySavedAt=now
        let snapshot=transferReceipts
        BackgroundWork.perform {
            do {try await self.store.saveTransferActivity(snapshot);self.transferHistorySaveFailed=false}
            catch {self.transferHistorySaveFailed=true}
        }
    }
    private func persistPage(_ payload:Data,index:UInt64) {
        guard downloading,let stream else{return}
        let generation=transportGeneration
        // Stored-page telemetry describes recording time, not the current device.
        observeContact()
        if lastPageReceived.map({Date().timeIntervalSince($0)>=1}) ?? true {lastPageReceived=Date()}
        let liveCandidate=index>(backfillCursor?.goal ?? liveBoundary ?? UInt64.max)
        let pageSeconds=Wire.audioDuration(payload)
        let saveStarted=Date()
        saving+=1
        peakSaving=max(peakSaving,saving)
        observeSaveFeedback()
        Task {
            var handedOff=false
            var serviceMilliseconds:Double?
            do {
                let result=try await store.appendForCollection(payload,index:index,pendant:stream.pendant,stream:stream.id,minimumPages:bundleThreshold)
                if generation==transportGeneration,self.stream?.id==stream.id {
                    control.clearRetry();saveFailure=nil
                    if issue=="A recording could not be saved. Originals are retained; transfer will retry automatically." {issue=""}
                    gapReplay.received(page:index,inserted:result.inserted)
                    backfillCursor?.receive(index,at:Date())
                    if liveCandidate {
                        liveThrough=max(liveThrough ?? index,index)
                        if result.inserted,(pageSeconds ?? 0)>0 {lastLivePageAt=Date()}
                    }
                    persistTransferCursors()
                    modeProbe?.page(index:index,recordedMs:Wire.pageRecordedMs(payload),audio:(pageSeconds ?? 0)>0,at:Date())
                    persistModeProbe()
                }
                if result.inserted,generation==transportGeneration,self.stream?.id==stream.id {
                    var snapshot=captureHealth
                    snapshot.observe(Wire.captureEvidence(payload),pendant:stream.pendant,now:Date())
                    if snapshot != captureHealth {
                        captureHealth=snapshot
                        if let data=try? JSONEncoder().encode(snapshot) {UserDefaults.standard.set(data,forKey:"collector.captureHealth")}
                        captureAlerts.capture(snapshot)
                    }
                }
                transferReceipts.record(inserted:result.inserted)
                publishTransferActivity()
                serviceMilliseconds=result.serviceMilliseconds
                if !result.inserted {duplicatePageCount+=1}
                handedOff=result.bundled
                if result.bundled {uploadHandoffCount+=1}
                if generation==transportGeneration,self.stream?.id==stream.id,downloading,modeProbe?.running != true {
                    health.observeRead(lastComplete:(backfillActive || backfillCursor?.awaitingReplayObservations==true) ? backfillCursor?.goal:nil,savedThrough:nil,
                        progress:backfillCursor?.observedCount,at:Date())
                }
                if result.inserted,
                generation==transportGeneration,self.stream?.id==stream.id {
                pagesSaved+=1;readCount+=1
                if liveCandidate {scheduleLiveFlush()}
                if let seconds=pageSeconds,seconds>0,
                   lastAudioReceived.map({Date().timeIntervalSince($0)>=1}) ?? true {
                    lastAudioReceived=Date()
                    UserDefaults.standard.set(lastAudioReceived!.timeIntervalSince1970,forKey:"collector.lastAudioReceived")
                }
            }}
            catch {
                if let custody=error as? CustodyError {
                    switch custody {
                    case .invalidPage:saveFailure="invalid_page"
                    case .conflictingPage:saveFailure="source_conflict"
                    case .missingPage:saveFailure="source_missing"
                    case .unknownStream:saveFailure="stream_unavailable"
                    case .checkpointBeyondLocalCopy:saveFailure="checkpoint_conflict"
                    }
                }else{saveFailure="file_error_"+String((error as NSError).code)}
                if generation==transportGeneration,self.stream?.id==stream.id {
                    modeProbe?.saveFailed();persistModeProbe()
                    gapReplay.rejected(page:index,reason:"save_error")
                    gapReplay.finish(outcome:"save_failed",at:Date());persistGapRecovery(force:true)
                    control.storageFailure(at:Date());downloading=false;backfillActive=false;health.observeRead(lastComplete:nil,savedThrough:nil,at:Date());send(.recordOnly)
                }
                issue="A recording could not be saved. Originals are retained; transfer will retry automatically."
                status="Transfer interrupted. Retrying automatically."
            }
            saving-=1
            let drained=saving==0
            observeSaveFeedback(milliseconds:Date().timeIntervalSince(saveStarted)*1000,serviceMilliseconds:serviceMilliseconds)
            if saving==0,issue=="Saving is falling behind. Collection will retry from retained Pendant pages." {issue=""}
            guard generation==transportGeneration,self.stream?.id==stream.id else {
                if saving==0 {try? await store.recoverBundles();await sync()}
                return
            }
            if Date().timeIntervalSince(coverageObservedAt)>=2 {
                coverageObservedAt=Date();await updateProgress()
            }
            if backfillActive,backfillCursor?.stopReason(at:Date(),savesDrained:saving==0,remainingMissing:remainingReplayMissing) != nil {
                await updateProgress()
                guard generation==transportGeneration,self.stream?.id==stream.id else{return}
                stopGapReplayIfNeeded()
            }
            if handedOff {BackgroundWork.perform{await self.sync()}}
            // Capture the drain before yielding above. A new Bluetooth burst must
            // not erase the opportunity to package the previous burst's tail.
            if drained,readCount>0 {
                if !downloading {
                    readCount=0;tailFlush?.cancel();tailFlush=nil;await flush()
                }else if readCount>=bundleThreshold {
                    readCount=0;tailFlush?.cancel();tailFlush=nil;await flush(complete:false)
                }else if tailFlush==nil {
                    tailFlush=Task { @MainActor [weak self] in
                        try? await Task.sleep(for:.seconds(CollectorEnergy.tailDelay(inBackground:self?.inBackground ?? true)))
                        guard !Task.isCancelled,let self else{return}
                        self.tailFlush=nil
                        guard self.saving==0 else{return}
                        self.readCount=0
                        BackgroundWork.perform{await self.flush()}
                    }
                }
            }
        }
        if saving>512 {
            downloading=false;backfillActive=false;health.observeRead(lastComplete:nil,savedThrough:nil,at:Date());send(.recordOnly);issue="Saving is falling behind. Collection will retry from retained Pendant pages."
        }
    }
    private func handleStorage(_ storage:Wire.Storage,generation:UInt64,observation:UInt64)async {
        guard generation==transportGeneration,storageObservations.isCurrent(observation) else{return}
        pendingStorage=(storage,generation,observation)
        guard !handlingStorage else{return}
        handlingStorage=true;defer{handlingStorage=false}
        while let next=pendingStorage {
            pendingStorage=nil
            await processStorage(next.value,generation:next.generation,observation:next.observation)
        }
    }
    private func processStorage(_ storage:Wire.Storage,generation:UInt64,observation:UInt64)async {
        guard generation==transportGeneration,storageObservations.isCurrent(observation),
              let device=peripheral,device.state == .connected else{return}
        do {
            let pendant=device.identifier.uuidString.lowercased()
            try await store.observeDevice(storage)
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            storageSnapshot=storage;storageObservedAt=Date();observeBattery(storage.battery)
            recordingState=storage.recordingState;deviceWifiConnected=storage.wifiConnected
            if storage.newest==nil,stream==nil,!freshStreamOnConnect,!(await store.hasStream(pendant:pendant)) {status="Waiting for recorded audio.";BackgroundWork.perform{await self.sync()};return}
            if !freshStreamOnConnect {
                let evidence=try await store.counterEvidence(pendant:pendant)
                guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
                switch counters.observe(oldest:storage.oldest,newest:storage.newest,savedBoundary:evidence?.highest,
                    first:evidence?.first,acknowledged:evidence?.acknowledged,at:Date()) {
                case .unchanged:verifyingCounters=false
                case .confirm:
                    verifyingCounters=true;storageConfirmedGeneration=nil;acknowledgements.resetLink();writes.removePendingAcknowledgements()
                    if downloading {downloading=false;backfillActive=false;health.observeRead(lastComplete:nil,savedThrough:nil,at:Date());send(.recordOnly)}
                    status="Checking recorded audio after a device restart…"
                    if counterCheck==nil {
                        counterCheck=Task{@MainActor [weak self] in
                            try? await Task.sleep(for:.seconds(2))
                            guard !Task.isCancelled,let self,generation==self.transportGeneration else{return}
                            self.counterCheck=nil;self.send(.status)
                        }
                    }
                    return
                case .restarted:
                    guard saving==0,let newest=storage.newest else{return}
                    if let previous=stream {while try await store.bundle(pendant:previous.pendant,stream:previous.id) != nil {}}
                    guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
                    let restarted=try await store.beginResetStream(pendant:pendant,first:storage.oldest,newest:newest)
                    guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
                    stream=restarted
                    nextPrefixCheck=Date.distantPast
                    verifyingCounters=false;acknowledgements.resetLink()
                    recoveryMessage="Pendant recording history restarted. Earlier saved audio was retained."
                    // Invalidate every async response and queued command from the old epoch.
                    recoverConnection("Pendant recording history restarted.")
                    return
                }
            }
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            if autoDiscardUnreadable,saving==0,let current=stream,let newest=storage.newest,newest>storage.oldest,
               !verifyingCounters,health.stage == .ready,tx != nil {
                _=try await store.authorizeAutomaticDiscard(unreadableGap,pendant:pendant,stream:current.id,oldest:storage.oldest,lastComplete:newest-1)
            }
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            if let current=stream,storageObservations.isCurrent(observation),!verifyingCounters,health.stage == .ready,tx != nil,
               let cleanup=try await store.manualCleanupStep(pendant:pendant,stream:current.id,oldest:storage.oldest,automaticEnabled:autoDiscardUnreadable) {
                guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
                switch cleanup {
                case .delete(let page):
                    if backfillActive || !downloading {send(.liveOnly)}
                    downloading=true;backfillActive=false;backfillCursor=nil
                    health.observeRead(lastComplete:nil,savedThrough:nil,at:Date())
                    status="Clearing approved unreadable pages…";send(.manualDelete(page));return
                case .waiting:return
                case .failed:
                    issue="Manual cleanup stopped. Inspect the maintenance result before retrying.";return
                case .finished:
                    downloading=false;backfillActive=false;backfillCursor=nil;send(.recordOnly)
                    recoveryMessage="Approved unreadable pages were removed. Saved audio was retained."
                }
            }
            let recover=try await store.needsGapRecovery(pendant:pendant,deviceOldest:storage.oldest)
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            if downloading,saving==0,recover {downloading=false;send(.recordOnly)}
            let fresh=freshStreamOnConnect
            let state:CollectorStream
            if fresh {state=try await store.beginStream(pendant:pendant,first:storage.oldest)}
            else{state=try await store.prepare(pendant:pendant,first:storage.oldest,allowGapRecovery:!downloading && saving==0)}
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            if fresh {freshStreamOnConnect=false;UserDefaults.standard.set(false,forKey:"collector.freshPairing")}
            guard storageObservations.accept(observation) else{return}
            if stream?.id != state.id {
                backfillActive=false;backfillCursor=nil;liveBoundary=nil;nextBackfillAt=Date.distantPast
                liveFlush?.cancel();liveFlush=nil
                uploadedThrough=nil;transcribedThrough=nil;releasedThrough=nil;processingConfirmedThrough=nil;checkpointObservedAt=nil;lastDurablePage=nil
            }
            stream=state;storageConfirmedGeneration=generation;priorGap=state.precedingGap != nil;lastDeviceContact=Date()
            if state.resetFrom != nil {
                recoveryMessage="Pendant recording history restarted. Saved audio is retained; recordings not yet transferred may be missing."
            }
            publishConnection()
            try await confirmAcknowledgement(storage:storage,state:state,generation:generation)
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            await updateProgress()
            guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
            if !coolingDown,control.mayTransfer(at:Date()),saving==0,tx != nil,health.stage == .ready,storage.newest != nil {
                if let newest=storage.newest {
                    let warning=storageWatch.warning(stream:state.id,newest:newest,used:progress.retainedPages,
                        total:storage.total,duplicates:duplicatePageCount,now:Date())
                    if warning != storageWarning { storageWarning=warning }
                    if state.resetFrom != nil,missingPage==state.first,newest>storage.oldest,
                       newest-storage.oldest>=missingGapPages+16,Date()>=nextPrefixCheck {
                        // The first attempt can precede receipt of the 16 matching pages.
                        nextPrefixCheck=Date().addingTimeInterval(15)
                        let restored=try await store.restoreResetPrefix(pendant:pendant,stream:state.id,
                            oldest:storage.oldest,lastComplete:newest-1)
                        if restored>0 {await updateProgress();BackgroundWork.perform{await self.sync()}}
                        guard generation==transportGeneration,storageObservations.isCurrent(observation),peripheral === device else{return}
                    }
                }
                let canReplay=gapReplay.mayBegin(at:Date(),transferRunning:downloading,
                    traversalIncomplete:backfillCursor?.awaitingReplayObservations ?? false,
                    hasAdditionalMissing:remainingReplayMissing?.dropFirst().contains{$0.upperBound < (progress.lastCompletePage ?? 0)} ?? false)
                let shouldBackfill=modeProbe?.running==true || ((missingPageCount ?? 0)>0 && Date()>=nextBackfillAt && canReplay)
                if !downloading {
                    downloading=true;readCount=0;liveBoundary=progress.lastCompletePage
                    if shouldBackfill {beginBackfill(storage:storage)}
                    else {send(.liveOnly);status="Receiving stored recordings."}
                }else if !backfillActive,shouldBackfill {beginBackfill(storage:storage)}
                await updateProgress()
            }
            if recoveryMessage=="Connection interrupted. Retrying automatically." {recoveryMessage=nil}
            BackgroundWork.perform{await self.sync()}
            if issue=="Collection state needs attention. Existing recordings were preserved." {issue=""}
        }catch {issue="Collection state needs attention. Existing recordings were preserved."}
    }
    private func confirmAcknowledgement(storage:Wire.Storage,state:CollectorStream,generation:UInt64)async throws {
        guard generation==transportGeneration,self.stream?.id==state.id,
              storageConfirmedGeneration==generation,storageObservations.validated,!verifyingCounters,
              let target=acknowledgements.through,let limit=acknowledgements.verifiedThrough,
              let through=acknowledgements.provedThrough(oldest:storage.oldest),through==target,through>=state.first else{return}
        try await store.confirmAcknowledgement(pendant:state.pendant,stream:state.id,through:through,verifiedThrough:limit)
        guard generation==transportGeneration,self.stream?.id==state.id else{return}
        guard acknowledgements.through==target,acknowledgements.verifiedThrough==limit else{return}
        acknowledgements.confirmed()
        if target<limit,session.signedIn,canCollectLocally,!coolingDown,!verifyingCounters,
           storageObservations.validated,storageConfirmedGeneration==generation,health.stage == .ready,
           peripheral?.state == .connected,peripheral?.identifier.uuidString.lowercased()==state.pendant,
           tx != nil,let newest=storage.newest,limit<newest,
           let next=acknowledgements.beginBatch(oldest:storage.oldest,verified:limit,at:Date()) {
            send(.acknowledge(next))
        }
    }
    private func flush(complete:Bool=true,readThrough:UInt64?=nil)async {
        guard var stream else{return}
        let generation=transportGeneration
        do {
            if let readThrough {
                stream=try await store.resolveInitialOrigin(pendant:stream.pendant,stream:stream.id,readThrough:readThrough)
                if generation==transportGeneration,self.stream?.id==stream.id {self.stream=stream}
            }
            while let _=try await store.bundle(pendant:stream.pendant,stream:stream.id,minimumPages:complete ? 1:bundleThreshold) {}
        }
        catch {
            // Keep a bounded tail retry eligible even if packaging failed after
            // the raw write. Verified duplicate arrivals may wake that retry.
            readCount=max(readCount,1)
            issue="Could not prepare a durable upload. Local recordings were retained.";return
        }
        await updateProgress()
        await sync()
    }
    func sync()async {
        if synchronizing {syncAgain=true;return}
        synchronizing=true
        defer{
            synchronizing=false
            if syncAgain {syncAgain=false;BackgroundWork.perform{await self.sync()}}
        }
        do {
            let pending=try await store.pending();pendingUploads=pending.count
            let waiting=try await store.pendingAudio();pendingAudioSeconds=waiting.seconds;localAudioWaiting=waiting.hasRecordings;pendingAudioKnown=true;localQueueObservedAt=Date()
            captureAlerts.queue(waiting: !pending.isEmpty, lastUpload: lastUpload)
            PendantMonitor.shared.observe(self)
            pagesSaved=try await store.localPageCount()
            guard session.signedIn else{return}
            if !coolingDown,!pending.isEmpty {
                let token=try await session.accessToken(),base=try session.base()
                await BackgroundUploads.shared.schedule(pending,base:base,token:token)
            }
            let cloudWork = !pending.isEmpty || waiting.hasRecordings || (serverProgress?.processing ?? 0)>0 || (uploadedThrough ?? 0)>(transcribedThrough ?? 0)
            if !coolingDown,cloudRequests.begin(.status,at:Date(),inBackground:inBackground,hasWork:cloudWork) {
                if let data=try? await session.get("api/archive/status"),
                   let value=try? JSONDecoder().decode(ServerProgress.self,from:data) {
                    cloudRequests.completed(.status,success:true);serverProgress=value;serverContact=Date();serverStatusError=nil;try? await store.saveActivityStatus(data)
                }else{
                    cloudRequests.completed(.status,success:false)
                    serverStatusError="Server status could not be refreshed. Displayed values may be out of date."
                }
            }
            if canCollectLocally,!verifyingCounters,storageObservations.validated,storageConfirmedGeneration==transportGeneration,
               !coolingDown,health.stage == .ready,acknowledgements.mayBegin(at:Date()),let stream,
               cloudRequests.begin(.checkpoint,at:Date(),inBackground:inBackground,hasWork:cloudWork) {
                let context=AcknowledgementContext(transport:transportGeneration,stream:stream.id)
                let checkpoint:[String:Any]
                do {
                    checkpoint=try await session.checkpoint(pendant:stream.pendant,stream:stream.id)
                    cloudRequests.completed(.checkpoint,success:true)
                }catch{cloudRequests.completed(.checkpoint,success:false);throw error}
                if context.transport==transportGeneration,self.stream?.id==stream.id {
                    uploadedThrough=(checkpoint["durable_through_page"] as? NSNumber)?.uint64Value
                    transcribedThrough=(checkpoint["transcribed_through_page"] as? NSNumber)?.uint64Value
                    releasedThrough=(checkpoint["acknowledged_through_page"] as? NSNumber)?.uint64Value
                    processingConfirmedThrough=ArchiveTime.date(checkpoint["processed_through_recorded_at"] as? String)
                    checkpointObservedAt=Date()
                }
                if let through=(checkpoint["transcribed_through_page"] as? NSNumber)?.uint64Value,
                    let safe=try await store.maximumAcknowledgement(pendant:stream.pendant,stream:stream.id,transcribed:through) {
                    if context.permits(currentTransport:transportGeneration,currentStream:self.stream?.id,
                        storageGeneration:storageObservations.validated ? storageConfirmedGeneration:nil,verifyingCounters:verifyingCounters,
                        newest:storageSnapshot?.newest,through:safe),
                       peripheral?.state == .connected,tx != nil,
                       peripheral?.identifier.uuidString.lowercased()==stream.pendant,
                       let oldest=storageSnapshot?.oldest,
                       let target=acknowledgements.beginBatch(oldest:oldest,verified:safe,at:Date()) {
                        send(.acknowledge(target))
                        status="Transcript saved. Confirming Pendant storage…"
                    }
                }
            }
            for acknowledgement in try await store.pendingAcknowledgements().prefix(4) {
                try await session.recordAck(pendant:acknowledgement.pendant,stream:acknowledgement.stream,through:acknowledgement.through)
                try await store.markAcknowledgementReported(pendant:acknowledgement.pendant,stream:acknowledgement.stream,through:acknowledgement.through)
            }
            if issue=="Server unavailable. Local recordings are retained and will retry." {issue=""}
        }catch {issue="Server unavailable. Local recordings are retained and will retry."}
    }
    private func tick()async {
        updateThermalState()
        publishConnection()
        session.restoreStoredSession()
        if let retry=control.retryAfter,Date()>=retry,enabled {control.clearRetry()}
        if let manager=central,manager.state == .poweredOn,
           status=="Bluetooth is off. Collection will reconnect when it is on." {applyBluetoothState(manager)}
        await updateProgress()
        retryUnreadableGapIfNeeded()
        stopGapReplayIfNeeded()
        persistGapRecovery()
        checkTransportHealth()
        if canCollectLocally {
            if peripheral==nil {discover()}
            else if health.stage == .ready {send(.status)}
        }
        await sync()
    }
    private func persistModeProbe(force:Bool=false) {
        guard let probe=modeProbe,force || Date().timeIntervalSince(probeSavedAt)>=2 else{return}
        probeSavedAt=Date();probeRevision &+= 1
        let revision=probeRevision
        BackgroundWork.perform{try? await self.store.saveTransferProbe(probe,revision:revision)}
    }
    private func advanceModeProbe() {
        guard !coolingDown,modeProbe?.running==true else{return}
        guard let started=modeProbe?.startedAt else {
            // A restored connection can be marked downloading before a mode
            // write is acknowledged. Establish a fresh baseline explicitly.
            if downloading,stream != nil,storageObservations.validated,!verifyingCounters,
               peripheral?.state == .connected,tx != nil,health.stage == .ready,Date().timeIntervalSince(probeStartupAt)>=15 {
                probeStartupAt=Date();probeStartupAttempts += 1
                send(.recordOnly);send(.download)
                if probeStartupAttempts>=3 {modeProbe?.interrupted(at:Date());persistModeProbe(force:true)}
            }
            return
        }
        let desired=modeProbe!.desired(at:Date())
        if desired != probeRequestedMode,peripheral?.state == .connected,health.stage == .ready {
            probeRequestedMode=desired;send(desired==1 ? .downloadAndLive:.download)
        }
        modeProbe?.completeIfReady(at:Date())
        if modeProbe?.running==false {
            // The restored batch command must have been written before completion.
            persistModeProbe(force:true)
            send(backfillActive ? .downloadAndLive:.liveOnly)
        }else if Date().timeIntervalSince(started)>=180 {
            // Failure to restore promptly is explicit, never called a completed test.
            modeProbe?.interrupted(at:Date());probeRequestedMode=2;send(.download);persistModeProbe(force:true)
        }
    }
    private func persistUnreadableGap() {
        guard unreadableGap.revision != unreadableSavedRevision else{return}
        unreadableSavedRevision=unreadableGap.revision
        let evidence=unreadableGap
        BackgroundWork.perform{try? await self.store.saveUnreadableGap(evidence)}
    }
    private func retryUnreadableGapIfNeeded() {
        guard autoDiscardUnreadable,backfillActive,unreadableGap.stream==stream?.id,
              !unreadableGap.eligible,unreadableGap.passes.contains(where:{$0.id==unreadablePass && unreadableGap.complete($0)}) else{return}
        if unreadableGap.needsReconnect(connection:unreadableConnection) {
            recoverConnection("Retrying unreadable audio after reconnect.");return
        }
        gapReplay.finish(outcome:"unreadable_gap_retry",at:Date());persistGapRecovery(force:true)
        backfillActive=false;backfillCursor=nil
        health.observeRead(lastComplete:nil,savedThrough:nil,at:Date())
        nextBackfillAt=max(Date().addingTimeInterval(15),gapReplay.retryAt ?? Date())
        send(.liveOnly);status="Retrying an unreadable recording gap."
    }
    private func persistGapRecovery(force:Bool=false) {
        let now=Date()
        guard gapReplay.revision != gapSavedRevision,force || now.timeIntervalSince(gapHistorySavedAt)>=5 else{return}
        gapHistorySavedAt=now;gapSavedRevision=gapReplay.revision
        if !inBackground {gapRecovery=gapReplay}
        let snapshot=gapReplay
        BackgroundWork.perform {
            do {try await self.store.saveGapRecovery(snapshot);self.gapRecoverySaveFailed=false}
            catch {self.gapRecoverySaveFailed=true}
        }
    }
    private func beginBackfill(storage:Wire.Storage) {
        guard !coolingDown else{return}
        guard let goal=progress.lastCompletePage,let cursor=ReplayCursor(first:storage.oldest,goal:goal,at:Date()) else {
            send(.liveOnly);return
        }
        unreadablePass=UUID().uuidString
        remainingReplayMissing=nil
        backfillCursor=cursor;backfillActive=true;liveBoundary=goal
        gapReplay.begin(goal:goal,from:cursor.first,at:Date());persistGapRecovery(force:true)
        status="Receiving new and saved recordings."
        send(modeProbe?.running==true ? .download:.downloadAndLive,restartTransfer:true)
        persistTransferCursors(force:true)
    }
    private func stopGapReplayIfNeeded() {
        advanceModeProbe()
        if modeProbe?.running==true {return}
        guard downloading,backfillActive,let cursor=backfillCursor,
              let reason=cursor.stopReason(at:Date(),savesDrained:saving==0,remainingMissing:remainingReplayMissing) else{return}
        gapReplay.finish(outcome:reason,at:Date());persistGapRecovery(force:true)
        backfillActive=false
        nextBackfillAt=max(Date().addingTimeInterval(60),gapReplay.retryAt ?? Date())
        // The normal wire path is already a durable batch download. Changing
        // presentation/retry state must not restart that download at the old gap.
        health.observeRead(lastComplete:cursor.awaitingReplayObservations ? cursor.goal:nil,savedThrough:nil,progress:cursor.observedCount,at:Date())
        status="Collecting stored recordings; older gaps retry separately."
        persistTransferCursors(force:true)
        let through=(cursor.complete || cursor.completedAfterProvisionalZero) ? cursor.goal:nil
        BackgroundWork.perform{await self.flush(readThrough:through)}
    }
    private func scheduleLiveFlush() {
        guard liveFlush==nil else{return}
        liveFlush=Task { @MainActor [weak self] in
            try? await Task.sleep(for:.seconds(CollectorEnergy.flushDelay(inBackground:self?.inBackground ?? true)))
            guard !Task.isCancelled,let self else{return}
            self.liveFlush=nil
            await self.flush()
        }
    }
    private func persistTransferCursors(force:Bool=false) {
        let now=Date()
        guard force || now.timeIntervalSince(cursorSavedAt)>=(inBackground ? 15:2) else{return}
        cursorSavedAt=now
        let snapshot=TransferCursorSnapshot(observedAt:now,backfillActive:backfillActive,
            backfill:backfillCursor,liveThrough:liveThrough,lastLiveAt:lastLivePageAt)
        if !inBackground {transferCursors=snapshot}
        BackgroundWork.perform{try? await self.store.saveTransferCursors(snapshot)}
    }
    private func checkTransportHealth() {
        guard canCollectLocally else{return}
        if acknowledgements.expire(at:Date()) {writes.removePendingAcknowledgements();send(.status)}
        if writes.timedOut(at:Date()) || health.fault(at:Date()) != nil {
            recoverConnection("The Pendant stopped responding.")
        }
    }
    private func recoverConnection(_ reason:String) {
        guard canCollectLocally else{return}
        let retry=health.failed(at:Date())
        recoveryMessage="Connection interrupted. Retrying automatically."
        status=reason+" Reconnecting…"
        resetTransport()
        if let device=peripheral,central?.state == .poweredOn,
           device.state == .connected || device.state == .connecting {
            disconnectRequestedAt=Date();central.cancelPeripheralConnection(device)
        }
        scheduleReconnect(at:retry)
        publishConnection()
    }
    private func scheduleReconnect(at date:Date) {
        guard canCollectLocally,central?.state == .poweredOn else{return}
        reconnectTask?.cancel()
        // Register the pending connection while iOS is still giving us runtime.
        // The system owns its wait for range; a suspended app's timer cannot.
        let opportunity=health.reconnectOpportunity(requested:date,now:Date(),
            inBackground:UIApplication.shared.applicationState != .active && peripheral?.state != .disconnecting)
        if opportunity<=Date(),let device=peripheral,device.state == .disconnected {
            reconnectTask=nil;health.enter(.connecting,at:Date());central.connect(device);return
        }
        reconnectTask=Task{@MainActor [weak self] in
            try? await Task.sleep(for:.seconds(max(0,opportunity.timeIntervalSinceNow)))
            guard !Task.isCancelled,let self,self.canCollectLocally,self.central?.state == .poweredOn else{return}
            self.reconnectTask=nil
            if let device=self.peripheral {
                switch device.state {
                case .disconnected:
                    self.health.enter(.connecting,at:Date());self.central.connect(device)
                case .connected:
                    self.health.enter(.services,at:Date());device.discoverServices([Self.service])
                case .disconnecting:
                    if self.disconnectRequestedAt.map({Date().timeIntervalSince($0)>=15})==true {self.reconnect()}
                    else{self.scheduleReconnect(at:Date().addingTimeInterval(1))}
                case .connecting:break // Preserve iOS's pending reconnect request.
                @unknown default:break
                }
            }else{self.discover()}
        }
    }
    private func send(_ requested:Wire.Command,restartTransfer:Bool=false) {
        let command=requested.forCollection(probeActive:modeProbe?.running==true)
        if coolingDown && (command == .download || command == .downloadAndLive || command == .liveOnly) {return}
        guard peripheral?.state == .connected,tx != nil,health.stage == .ready else{return}
        writes.enqueue(command,restartTransfer:restartTransfer);pumpWrites()
    }
    private func pumpWrites() {
        guard let device=peripheral,device.state == .connected,let tx,
              let command=writes.next(at:Date()) else{return}
        if case .status=command {health.expectStatus(at:Date())}
        device.writeValue(command.packet(counter),for:tx,type:.withResponse);counter &+= 1
    }
}
