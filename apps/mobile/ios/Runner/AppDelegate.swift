import DeviceCheck
import Flutter
import PDFKit
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var screenSecurityChannel: FlutterMethodChannel?
  private var secureField: UITextField?
  private var secureProtectionActive = false
  private var openPdfDocuments: [String: PDFDocument] = [:]
  private let pdfQueue = DispatchQueue(label: "app.nrisa.mobile.pdfRenderer", qos: .userInitiated)

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let messenger = engineBridge.applicationRegistrar.messenger()

    let integrityChannel = FlutterMethodChannel(
      name: "app.nrisa.mobile/integrity",
      binaryMessenger: messenger
    )
    integrityChannel.setMethodCallHandler { call, result in
      guard call.method == "checkIntegrity" else {
        result(FlutterMethodNotImplemented)
        return
      }
      let reasons = Self.detectJailbreakIndicators()
      let appAttestSupported = DCAppAttestService.shared.isSupported
      result([
        "platform": "ios",
        "provider": appAttestSupported ? "app_attest" : "none",
        "compromisedDetected": !reasons.isEmpty,
        "compromiseReasons": reasons,
      ])
    }

    let securityChannel = FlutterMethodChannel(
      name: "app.nrisa.mobile/screen_security",
      binaryMessenger: messenger
    )
    self.screenSecurityChannel = securityChannel
    securityChannel.setMethodCallHandler { [weak self] call, result in
      guard let self = self else {
        result(false)
        return
      }
      switch call.method {
      case "enableSecureScreen":
        DispatchQueue.main.async {
          self.setSecureScreenProtection(enabled: true)
          result(true)
        }
      case "disableSecureScreen":
        DispatchQueue.main.async {
          self.setSecureScreenProtection(enabled: false)
          result(true)
        }
      case "isScreenCaptured":
        DispatchQueue.main.async {
          result(UIScreen.main.isCaptured)
        }
      default:
        result(FlutterMethodNotImplemented)
      }
    }

    let pdfChannel = FlutterMethodChannel(
      name: "app.nrisa.mobile/pdf_renderer",
      binaryMessenger: messenger
    )
    pdfChannel.setMethodCallHandler { [weak self] call, result in
      guard let self = self else {
        result(FlutterError(code: "UNAVAILABLE", message: "Moteur PDF indisponible.", details: nil))
        return
      }
      switch call.method {
      case "openDocument":
        guard let args = call.arguments as? [String: Any],
              let typedData = args["bytes"] as? FlutterStandardTypedData,
              !typedData.data.isEmpty
        else {
          result(FlutterError(code: "INVALID_PDF", message: "Contenu PDF vide.", details: nil))
          return
        }
        self.pdfQueue.async {
          guard let doc = PDFDocument(data: typedData.data) else {
            DispatchQueue.main.async {
              result(FlutterError(code: "PDF_OPEN_FAILED", message: "Fichier PDF invalide.", details: nil))
            }
            return
          }
          let handle = UUID().uuidString
          self.openPdfDocuments[handle] = doc
          let pageCount = doc.pageCount
          DispatchQueue.main.async {
            result([
              "handle": handle,
              "pageCount": pageCount,
            ])
          }
        }
      case "renderPage":
        guard let args = call.arguments as? [String: Any],
              let handle = args["handle"] as? String
        else {
          result(FlutterError(code: "PDF_CLOSED", message: "Document PDF non ouvert.", details: nil))
          return
        }
        let pageIndex = (args["pageIndex"] as? Int) ?? 0
        let rawWidth = (args["targetWidth"] as? Int) ?? 1080
        let targetWidth = max(320, min(2400, rawWidth))
        self.pdfQueue.async {
          guard let doc = self.openPdfDocuments[handle],
                let page = doc.page(at: pageIndex)
          else {
            DispatchQueue.main.async {
              result(FlutterError(code: "PDF_RENDER_FAILED", message: "Page introuvable.", details: nil))
            }
            return
          }
          let pageRect = page.bounds(for: .mediaBox)
          let safeWidth = max(pageRect.width, 1)
          let scale = CGFloat(targetWidth) / safeWidth
          let renderSize = CGSize(
            width: max(1, floor(pageRect.width * scale)),
            height: max(1, floor(pageRect.height * scale))
          )
          let format = UIGraphicsImageRendererFormat()
          format.scale = 1.0
          let renderer = UIGraphicsImageRenderer(size: renderSize, format: format)
          let image = renderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: renderSize))
            ctx.cgContext.saveGState()
            ctx.cgContext.translateBy(x: 0, y: renderSize.height)
            ctx.cgContext.scaleBy(x: scale, y: -scale)
            page.draw(with: .mediaBox, to: ctx.cgContext)
            ctx.cgContext.restoreGState()
          }
          guard let pngData = image.pngData() else {
            DispatchQueue.main.async {
              result(FlutterError(code: "PDF_RENDER_FAILED", message: "Encodage PNG impossible.", details: nil))
            }
            return
          }
          DispatchQueue.main.async {
            result([
              "width": Int(renderSize.width),
              "height": Int(renderSize.height),
              "pngBytes": FlutterStandardTypedData(bytes: pngData),
            ])
          }
        }
      case "closeDocument":
        if let args = call.arguments as? [String: Any],
           let handle = args["handle"] as? String {
          self.pdfQueue.async {
            self.openPdfDocuments.removeValue(forKey: handle)
            DispatchQueue.main.async { result(true) }
          }
        } else {
          result(true)
        }
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  private func setSecureScreenProtection(enabled: Bool) {
    if enabled == secureProtectionActive {
      return
    }
    secureProtectionActive = enabled
    if enabled {
      attachSecureLayerIfPossible()
      NotificationCenter.default.addObserver(
        self,
        selector: #selector(handleScreenCaptureChanged),
        name: UIScreen.capturedDidChangeNotification,
        object: nil
      )
      NotificationCenter.default.addObserver(
        self,
        selector: #selector(handleUserDidTakeScreenshot),
        name: UIApplication.userDidTakeScreenshotNotification,
        object: nil
      )
    } else {
      secureField?.isSecureTextEntry = false
      NotificationCenter.default.removeObserver(
        self,
        name: UIScreen.capturedDidChangeNotification,
        object: nil
      )
      NotificationCenter.default.removeObserver(
        self,
        name: UIApplication.userDidTakeScreenshotNotification,
        object: nil
      )
    }
  }

  private func attachSecureLayerIfPossible() {
    guard let window = UIApplication.shared.connectedScenes
      .compactMap({ $0 as? UIWindowScene })
      .flatMap({ $0.windows })
      .first(where: { $0.isKeyWindow }) ?? self.window
    else {
      return
    }

    if let existing = secureField {
      existing.isSecureTextEntry = true
      return
    }

    let field = UITextField()
    field.isSecureTextEntry = true
    field.isUserInteractionEnabled = false
    window.addSubview(field)
    window.layer.superlayer?.addSublayer(field.layer)
    field.layer.sublayers?.last?.addSublayer(window.layer)
    self.secureField = field
  }

  @objc private func handleScreenCaptureChanged() {
    screenSecurityChannel?.invokeMethod(
      "onScreenCaptureChanged",
      arguments: ["captured": UIScreen.main.isCaptured]
    )
  }

  @objc private func handleUserDidTakeScreenshot() {
    screenSecurityChannel?.invokeMethod("onScreenshotDetected", arguments: nil)
  }

  private static func detectJailbreakIndicators() -> [String] {
    #if targetEnvironment(simulator)
    return []
    #else
    let suspiciousPaths = [
      "/Applications/Cydia.app",
      "/Library/MobileSubstrate/MobileSubstrate.dylib",
      "/bin/bash",
      "/usr/sbin/sshd",
      "/etc/apt",
    ]
    return suspiciousPaths.filter { FileManager.default.fileExists(atPath: $0) }
    #endif
  }
}
