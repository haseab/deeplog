import AccessorySetupKit
import CoreBluetooth
import UIKit

/// Authorization adds recovery without resetting the device or its storage.
@available(iOS 18.0, *)
@MainActor final class PendantAccessorySetup {
    private let session = ASAccessorySession()
    private var ready = false
    private var deferredPicker = false
    private var pickerOpen=false
    private var selectedID:UUID?
    var onReady: ((UUID?) -> Void)?
    var onNeedsSetup: (() -> Void)?
    var onError: (() -> Void)?
    func activate() {
        session.activate(on: .main) { [weak self] event in
            Task { @MainActor in
                guard let self else { return }
                switch event.eventType {
                case .activated:
                    self.ready = true
                    let saved = UserDefaults.standard.string(forKey: "collector.peripheral").flatMap(UUID.init(uuidString:))
                    let accessory = self.session.accessories.first(where: { $0.bluetoothIdentifier == saved && $0.state == .authorized }) ??
                        (self.session.accessories.count == 1 ? self.session.accessories.first : nil)
                    if let identifier = accessory?.bluetoothIdentifier { self.onReady?(identifier) }
                    else if self.deferredPicker { self.deferredPicker = false; self.showPicker() }
                    else { self.onNeedsSetup?() }
                case .accessoryAdded, .migrationComplete:
                    if let identifier = event.accessory?.bluetoothIdentifier ?? self.session.accessories.first?.bluetoothIdentifier {
                        self.selectedID=identifier
                        if !self.pickerOpen {self.onReady?(identifier)}
                    }
                case .pickerDidDismiss:
                    self.pickerOpen=false
                    if let identifier=self.selectedID {self.selectedID=nil;self.onReady?(identifier)}
                case .accessoryRemoved: self.onNeedsSetup?()
                case .invalidated: self.ready = false; self.onError?()
                default: break
                }
            }
        }
    }
    func showPicker() {
        guard ready else { deferredPicker = true; return }
        let descriptor = ASDiscoveryDescriptor()
        descriptor.bluetoothServiceUUID = CBUUID(string: "632DE001-604C-446B-A80F-7963E950F3FB")
        descriptor.bluetoothNameSubstring = "Pendant"
        let image = UIGraphicsImageRenderer(size: CGSize(width: 180, height: 180)).image { ctx in
            UIColor.clear.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 180, height: 180))
            UIColor(white: 0.18, alpha: 1).setFill()
            UIBezierPath(roundedRect: CGRect(x: 45, y: 18, width: 90, height: 144), cornerRadius: 32).fill()
            UIColor(white: 0.38, alpha: 1).setStroke()
            let clip = UIBezierPath(roundedRect: CGRect(x: 71, y: 10, width: 38, height: 54), cornerRadius: 16)
            clip.lineWidth = 5; clip.stroke()
            UIColor(white: 0.7, alpha: 1).setFill()
            UIBezierPath(ovalIn: CGRect(x: 84, y: 136, width: 12, height: 3)).fill()
        }
        let item: ASPickerDisplayItem
        if let saved = UserDefaults.standard.string(forKey: "collector.peripheral").flatMap(UUID.init(uuidString:)) {
            let migration = ASMigrationDisplayItem(name: "Pendant", productImage: image, descriptor: descriptor)
            migration.peripheralIdentifier = saved
            item = migration
        } else { item = ASPickerDisplayItem(name: "Pendant", productImage: image, descriptor: descriptor) }
        pickerOpen=true;selectedID=nil
        session.showPicker(for: [item]) { [weak self] error in
            if error != nil { Task { @MainActor in self?.onError?() } }
        }
    }
}
