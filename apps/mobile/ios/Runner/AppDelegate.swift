import DeviceCheck
import Flutter
import PDFKit
import UIKit
import WebKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var screenSecurityChannel: FlutterMethodChannel?
  private var secureField: UITextField?
  private var secureProtectionActive = false
  private var openPdfDocuments: [String: PDFDocument] = [:]
  private let pdfQueue = DispatchQueue(label: "app.nrisa.mobile.pdfRenderer", qos: .userInitiated)
  private var activeTurnstileController: TurnstileModalViewController?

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

    let turnstileChannel = FlutterMethodChannel(
      name: "app.nrisa.mobile/turnstile",
      binaryMessenger: messenger
    )
    turnstileChannel.setMethodCallHandler { [weak self] call, result in
      guard call.method == "getToken" else {
        result(FlutterMethodNotImplemented)
        return
      }
      guard let self = self,
            let args = call.arguments as? [String: Any],
            let rawSiteKey = args["siteKey"] as? String
      else {
        result(FlutterError(code: "INVALID_TURNSTILE_ARGS", message: "Paramètres Turnstile invalides.", details: nil))
        return
      }
      let siteKey = rawSiteKey.trimmingCharacters(in: .whitespacesAndNewlines)
      let rawAction = (args["action"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "auth"
      let action = rawAction.isEmpty ? "auth" : rawAction
      guard Self.isValidTurnstileParam(siteKey, minLen: 8, maxLen: 128),
            Self.isValidTurnstileParam(action, minLen: 1, maxLen: 64)
      else {
        result(FlutterError(code: "INVALID_TURNSTILE_ARGS", message: "Format siteKey ou action invalide.", details: nil))
        return
      }

      DispatchQueue.main.async {
        self.presentTurnstileChallenge(siteKey: siteKey, action: action, result: result)
      }
    }
  }

  private static func isValidTurnstileParam(_ value: String, minLen: Int, maxLen: Int) -> Bool {
    guard value.count >= minLen && value.count <= maxLen else { return false }
    return value.unicodeScalars.allSatisfy { scalar in
      (scalar.value >= 48 && scalar.value <= 57) ||
      (scalar.value >= 65 && scalar.value <= 90) ||
      (scalar.value >= 97 && scalar.value <= 122) ||
      scalar.value == 45 || scalar.value == 95
    }
  }

  private func presentTurnstileChallenge(
    siteKey: String,
    action: String,
    result: @escaping FlutterResult
  ) {
    let presenter = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
      .first(where: { $0.isKeyWindow })?.rootViewController ?? self.window?.rootViewController

    guard let rootVC = presenter else {
      result(nil)
      return
    }

    let modal = TurnstileModalViewController(siteKey: siteKey, action: action) { [weak self] token in
      self?.activeTurnstileController = nil
      result(token)
    }
    modal.modalPresentationStyle = .formSheet
    self.activeTurnstileController = modal
    rootVC.present(modal, animated: true)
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

private final class TurnstileModalViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
  private let siteKey: String
  private let action: String
  private var completion: ((String?) -> Void)?
  private var webView: WKWebView?

  init(siteKey: String, action: String, completion: @escaping (String?) -> Void) {
    self.siteKey = siteKey
    self.action = action
    self.completion = completion
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    return nil
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground

    let contentController = WKUserContentController()
    contentController.add(self, name: "nrisaTurnstile")

    let config = WKWebViewConfiguration()
    config.userContentController = contentController
    config.websiteDataStore = .nonPersistent()

    let wv = WKWebView(frame: view.bounds, configuration: config)
    wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    wv.navigationDelegate = self
    view.addSubview(wv)
    self.webView = wv

    let html = """
    <!DOCTYPE html>
    <html lang="fr">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=nrisaRenderTurnstile" async defer></script>
      <style>
        body { margin: 0; padding: 32px 12px; display: flex; justify-content: center; align-items: center; background: #ffffff; font-family: -apple-system, sans-serif; }
      </style>
    </head>
    <body>
      <div id="ts-root"></div>
      <script>
        function nrisaRenderTurnstile() {
          if (!window.turnstile) {
            window.webkit.messageHandlers.nrisaTurnstile.postMessage({ error: true });
            return;
          }
          window.turnstile.render('#ts-root', {
            sitekey: '\(siteKey)',
            action: '\(action)',
            callback: function(token) {
              window.webkit.messageHandlers.nrisaTurnstile.postMessage({ token: token });
            },
            'error-callback': function() {
              window.webkit.messageHandlers.nrisaTurnstile.postMessage({ error: true });
            },
            'expired-callback': function() {
              window.webkit.messageHandlers.nrisaTurnstile.postMessage({ error: true });
            }
          });
        }
      </script>
    </body>
    </html>
    """
    wv.loadHTMLString(html, baseURL: URL(string: "https://nrisa.app/"))
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    finish(token: nil)
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    if let dict = message.body as? [String: Any], let token = dict["token"] as? String, !token.isEmpty {
      finish(token: token)
    } else {
      finish(token: nil)
    }
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    let scheme = (url.scheme ?? "").lowercased()
    let host = (url.host ?? "").lowercased()
    let allowed = scheme == "about" || (
      scheme == "https" && (
        host == "challenges.cloudflare.com" ||
        host == "nrisa.app" ||
        host.hasSuffix(".nrisa.app")
      )
    )
    decisionHandler(allowed ? .allow : .cancel)
  }

  private func finish(token: String?) {
    guard let done = completion else { return }
    completion = nil
    webView?.configuration.userContentController.removeScriptMessageHandler(forName: "nrisaTurnstile")
    if presentingViewController != nil {
      dismiss(animated: true) { done(token) }
    } else {
      done(token)
    }
  }
}
