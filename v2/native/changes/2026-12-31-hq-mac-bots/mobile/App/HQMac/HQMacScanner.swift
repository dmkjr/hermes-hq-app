// The camera, looking only for the code HQ shows on a Mac. Everything it sees is read by `HQMacCode`.

#if !targetEnvironment(macCatalyst)
import AVFoundation
import SwiftUI
import VisionKit

enum HQMacCamera {
    case ready, denied, missing

    /// Asks iOS for the camera the first time.
    static func ask() async -> HQMacCamera {
        guard DataScannerViewController.isSupported else { return .missing }
        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined { _ = await AVCaptureDevice.requestAccess(for: .video) }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return .denied }
        return DataScannerViewController.isAvailable ? .ready : .missing
    }
}

struct HQMacScanner: UIViewControllerRepresentable {
    /// True: it was the code, stop looking.
    let found: (String) -> Bool

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning, !context.coordinator.done { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) { scanner.stopScanning() }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Bool
        var done = false
        private var last: (text: String, at: Date)?

        init(found: @escaping (String) -> Bool) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let code) in items {
                guard !done, let text = code.payloadStringValue else { continue }
                // The same wrong code in view is said once.
                if let last, last.text == text, Date().timeIntervalSince(last.at) < 4 { continue }
                last = (text, Date())
                guard found(text) else { continue }
                done = true
                scanner.stopScanning()
            }
        }
    }
}
#endif
