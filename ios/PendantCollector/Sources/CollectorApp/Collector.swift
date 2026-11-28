import CoreBluetooth
import Foundation
import SwiftUI
#if SWIFT_PACKAGE
import CollectorCore
#endif

@MainActor final class CollectorModel:NSObject,ObservableObject,CBCentralManagerDelegate,CBPeripheralDelegate {
    static let shared=CollectorModel()
    let session=CollectorSession()
    let store:PageStore
    @Published var status="Ready to connect."
    @Published var pagesSaved=0
    @Published var pendingUploads=0
    @Published var enabled=false
    @Published var issue=""
    private var central:CBCentralManager!
    private var peripheral:CBPeripheral?
    private var tx:CBCharacteristic?
    private var stream:CollectorStream?
    private var assembler=Wire.Reassembler()
    private var writes=[Wire.Command]()
    private var counter:UInt64=0
    private var downloading=false
    private var saving=0
    private var readCount=0
    private var flushPartial=false
    private var downloadDeadline=Date.distantFuture
    private var target:UInt64?
    private var ackLimit:UInt64?
    private var awaitingAck=false
    private var timer:Timer?
    private var synchronizing=false
    private static let service=CBUUID(string:"632DE001-604C-446B-A80F-7963E950F3FB")
    private static let writeID=CBUUID(string:"632DE002-604C-446B-A80F-7963E950F3FB")
    private static let notifyID=CBUUID(string:"632DE003-604C-446B-A80F-7963E950F3FB")

    override init() {
        let folder=FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("PendantCollector",isDirectory:true)
        do {store=try PageStore(root:folder)}catch{fatalError("Could not open the durable collection queue. Existing files were preserved.")}
        super.init()
        BackgroundUploads.shared.store=store
        BackgroundUploads.shared.onResult={ [weak self] success in
            guard let self else{return}
            if !success {self.issue="Upload pending. Local pages are retained for retry."}
            Task{await self.sync()}
        }
        BackgroundUploads.shared.activate()
        enabled=UserDefaults.standard.bool(forKey:"collector.enabled")
        central=CBCentralManager(delegate:self,queue:nil,options:[CBCentralManagerOptionRestoreIdentifierKey:"PendantCollector.central"])
        timer=Timer.scheduledTimer(withTimeInterval:15,repeats:true){ [weak self] _ in Task{@MainActor in await self?.tick()} }
    }
    func start() {
        guard session.signedIn else{return}
        enabled=true;issue="";UserDefaults.standard.set(true,forKey:"collector.enabled")
        if central.state == .poweredOn {discover()}
        Task{await sync()}
    }
    func pause() {
        enabled=false;UserDefaults.standard.set(false,forKey:"collector.enabled")
        if downloading {send(.recordOnly);downloading=false}
        status="Paused. Saved pages remain queued."
    }
    func centralManagerDidUpdateState(_ central:CBCentralManager) {
        if central.state == .poweredOn,enabled,session.signedIn {discover()}
        else if central.state != .poweredOn {status="Bluetooth unavailable. Collection will retry when it returns."}
    }
    func centralManager(_ central:CBCentralManager,willRestoreState dict:[String:Any]) {
        guard let devices=dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral],let device=devices.first else{return}
        peripheral=device;device.delegate=self
        if device.state == .connected {device.discoverServices([Self.service])}
    }
    private func discover() {
        guard peripheral==nil else {if tx != nil {send(.status)};return}
        let devices=central.retrieveConnectedPeripherals(withServices:[Self.service])
        let saved=UserDefaults.standard.string(forKey:"collector.peripheral")
        if let device=devices.first(where:{$0.identifier.uuidString==saved}) ?? (devices.count==1 ? devices.first:nil) {attach(device);return}
        if devices.count>1 {issue="More than one Pendant is connected. Disconnect the extra device before continuing.";return}
        status="Finding Pendant…";central.scanForPeripherals(withServices:[Self.service])
    }
    private func attach(_ device:CBPeripheral) {
        guard peripheral==nil else{return}
        central.stopScan();peripheral=device;device.delegate=self
        UserDefaults.standard.set(device.identifier.uuidString,forKey:"collector.peripheral")
        status="Connecting…";central.connect(device)
    }
    func centralManager(_ central:CBCentralManager,didDiscover device:CBPeripheral,advertisementData:[String:Any],rssi:NSNumber){attach(device)}
    func centralManager(_ central:CBCentralManager,didConnect device:CBPeripheral){device.discoverServices([Self.service])}
    func centralManager(_ central:CBCentralManager,didFailToConnect device:CBPeripheral,error:Error?){lostConnection(device)}
    func centralManager(_ central:CBCentralManager,didDisconnectPeripheral device:CBPeripheral,error:Error?){lostConnection(device)}
    private func lostConnection(_ device:CBPeripheral){
        tx=nil;writes=[];counter=0;assembler=Wire.Reassembler();downloading=false
        status="Disconnected. Local pages remain queued."
        if enabled,session.signedIn,central.state == .poweredOn {
            // Let CoreBluetooth retain the reconnect request while iOS suspends us.
            peripheral=device;central.connect(device)
        }else{peripheral=nil}
        Task{await sync()}
    }
    func peripheral(_ device:CBPeripheral,didDiscoverServices error:Error?) {
        guard error==nil,let service=device.services?.first(where:{$0.uuid==Self.service}) else{issue="Pendant service could not be read.";return}
        device.discoverCharacteristics([Self.writeID,Self.notifyID],for:service)
    }
    func peripheral(_ device:CBPeripheral,didDiscoverCharacteristicsFor service:CBService,error:Error?) {
        guard error==nil,let control=service.characteristics?.first(where:{$0.uuid==Self.writeID}),
            let notify=service.characteristics?.first(where:{$0.uuid==Self.notifyID}) else{issue="Pendant connection is incomplete.";return}
        tx=control;device.setNotifyValue(true,for:notify)
    }
    func peripheral(_ device:CBPeripheral,didUpdateNotificationStateFor characteristic:CBCharacteristic,error:Error?) {
        guard error==nil,characteristic.isNotifying else{issue="Could not receive Pendant data.";return}
        send(.info)
    }
    func peripheral(_ device:CBPeripheral,didWriteValueFor characteristic:CBCharacteristic,error:Error?) {
        guard !writes.isEmpty else{return}
        let command=writes.removeFirst()
        if error != nil {issue="Bluetooth write failed. No unverified pages will be released.";downloading=false;return}
        if case .info=command {send(.status)}
        if case .acknowledge=command {awaitingAck=true;send(.status)}
    }
    func peripheral(_ device:CBPeripheral,didUpdateValueFor characteristic:CBCharacteristic,error:Error?) {
        guard error==nil,characteristic.uuid==Self.notifyID,let data=characteristic.value,
            let payload=assembler.accept(data) else{return}
        if downloading,let index=Wire.storagePageIndex(payload) {persistPage(payload,index:index);return}
        guard let reply=Wire.Reply(payload) else{return}
        switch reply {
        case .firmware:break
        case .storage(let storage):
            Task {await handleStorage(storage)}
        case .page:break
        }
    }
    private func persistPage(_ payload:Data,index:UInt64) {
        guard downloading,let stream else{return}
        saving+=1;readCount+=1;downloadDeadline=Date().addingTimeInterval(25)
        if target.map({index >= $0})==true {target=nil;flushPartial=true}
        Task {
            do {if try await store.append(payload,index:index,pendant:stream.pendant,stream:stream.id){pagesSaved+=1}}
            catch {issue="Could not save a page. Collection paused; no pending pages were released.";pause()}
            saving-=1
            if saving==0 {
                if !downloading || flushPartial {flushPartial=false;readCount=0;await flush()}
                else if readCount>=25 {readCount=0;await flush(complete:false)}
            }
        }
        if saving>512 {
            downloading=false;send(.recordOnly);issue="Saving is falling behind. Collection will retry from retained Pendant pages."
        }
    }
    private func handleStorage(_ storage:Wire.Storage)async {
        guard let device=peripheral else{return}
        if storage.newest==nil && stream==nil {status="Waiting for recorded pages.";return}
        do {
            let state=try await store.prepare(pendant:device.identifier.uuidString.lowercased(),first:storage.oldest);stream=state
            if awaitingAck,let limit=ackLimit,storage.oldest>0 {
                let through=min(limit,storage.oldest-1)
                if through>=state.first {
                    try await store.confirmAcknowledgement(pendant:state.pendant,stream:state.id,through:through,verifiedThrough:limit)
                    try await session.recordAck(pendant:state.pendant,stream:state.id,through:through)
                }
                awaitingAck=false;ackLimit=nil
            }
            await sync()
            if enabled,!downloading,let newest=storage.newest {
                downloading=true;downloadDeadline=Date().addingTimeInterval(25);readCount=0;target=newest;status="Saving Pendant pages…";send(.download)
            }
        }catch {issue="Collection state needs attention. Existing pages were preserved."}
    }
    private func flush(complete:Bool=true)async {
        guard let stream else{return}
        do {while let _=try await store.bundle(pendant:stream.pendant,stream:stream.id,minimumPages:complete ? 1:25) {}}
        catch {issue="Could not prepare a durable upload. Local pages were retained.";return}
        await sync()
    }
    func sync()async {
        guard session.signedIn,!synchronizing else{return}
        synchronizing=true;defer{synchronizing=false}
        do {
            let pending=try await store.pending();pendingUploads=pending.count
            pagesSaved=try await store.localPageCount()
            if !pending.isEmpty {
                let token=try await session.accessToken(),base=try session.base()
                for upload in pending {await BackgroundUploads.shared.schedule(upload,base:base,token:token)}
            }
            if enabled,!awaitingAck,ackLimit==nil,let stream {
                let checkpoint=try await session.checkpoint(pendant:stream.pendant,stream:stream.id)
                if let through=(checkpoint["transcribed_through_page"] as? NSNumber)?.uint64Value,
                    let safe=try await store.maximumAcknowledgement(pendant:stream.pendant,stream:stream.id,transcribed:through) {
                    ackLimit=safe;send(.acknowledge(safe))
                    status="Transcript saved. Confirming Pendant storage…"
                }
            }
        }catch {issue="Server unavailable. Local pages are retained and will retry."}
    }
    private func tick()async {
        if downloading && Date()>downloadDeadline {downloading=false;send(.recordOnly);if saving==0 {await flush()}}
        await sync()
        guard enabled,session.signedIn else{return}
        if peripheral==nil {discover()}
        else if !downloading {send(.status)}
    }
    private func send(_ command:Wire.Command){
        guard let device=peripheral,let tx else{return}
        writes.append(command);device.writeValue(command.packet(counter),for:tx,type:.withResponse);counter+=1
    }
}

struct CollectorRoot:View {
    @ObservedObject var model:CollectorModel
    @ObservedObject var session:CollectorSession
    var body:some View {
        NavigationStack {
            Form {
                if !session.signedIn {
                    Section("Connect your archive") {
                        TextField("Server URL",text:$session.server).textContentType(.URL).autocorrectionDisabled()
                        TextField("Email",text:$session.email).textContentType(.emailAddress).autocorrectionDisabled()
                        Button("Email me a sign-in link"){Task{await session.signIn()}}
                        if !session.message.isEmpty {Text(session.message).font(.callout)}
                    }
                }else{
                    Section {
                        Text(model.status)
                        LabeledContent("Pages saved locally",value:String(model.pagesSaved))
                        LabeledContent("Uploads pending",value:String(model.pendingUploads))
                        Button(model.enabled ? "Pause collection":"Start collecting"){if model.enabled {model.pause()}else{model.start()}}
                    }
                    if !model.issue.isEmpty {Section {Text(model.issue).foregroundStyle(.orange)}}
                    Section {if let url=try? session.base().appendingPathComponent("pendant"){Link("Open transcripts",destination:url)}}
                }
            }.navigationTitle("Pendant")
        }
        .onOpenURL{url in Task{await session.receive(url);if session.signedIn && model.enabled {model.start()}}}
        .task{if session.signedIn && model.enabled {model.start()};await model.sync()}
    }
}
@main struct PendantCollectorApp:App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(CollectorAppDelegate.self) var appDelegate
    #endif
    @StateObject private var model=CollectorModel.shared
    var body:some Scene {WindowGroup{CollectorRoot(model:model,session:model.session)}}
}
