import UIKit
import Capacitor
import Security
import WebKit

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationDidBecomeActive(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}

    func application(
        _ app: UIApplication,
        open url: URL,
        options: [UIApplication.OpenURLOptionsKey: Any] = [:]
    ) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(
        _ application: UIApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
    ) -> Bool {
        return ApplicationDelegateProxy.shared.application(
            application,
            continue: userActivity,
            restorationHandler: restorationHandler
        )
    }
}

@objc(XueluoBridgeViewController)
public class XueluoBridgeViewController: CAPBridgeViewController {
    private let pineBackground = UIColor(
        red: 19.0 / 255.0,
        green: 32.0 / 255.0,
        blue: 24.0 / 255.0,
        alpha: 1.0
    )

    override open func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        // CapacitorHttp carries provider credentials in headers even in a debug build.
        descriptor.loggingBehavior = .none
        return descriptor
    }

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        self.statusBarStyle = .lightContent
        bridge?.registerPluginInstance(XueluoIosNativePlugin())

        view.backgroundColor = pineBackground
        if let webView = self.webView {
            webView.configuration.userContentController.addScriptMessageHandler(
                XueluoKeychainHandler(), contentWorld: .page, name: "xueluoVault"
            )
            webView.isOpaque = false
            webView.backgroundColor = pineBackground
            webView.scrollView.backgroundColor = pineBackground
            webView.scrollView.bounces = false
            webView.scrollView.alwaysBounceVertical = false
            webView.scrollView.alwaysBounceHorizontal = false
        }
    }
}

// Handle secret traffic outside Capacitor's plugin bridge, which can log call arguments and replies.
private final class XueluoKeychainHandler: NSObject, WKScriptMessageHandlerWithReply {
    private let queue = DispatchQueue(label: "cn.xueluowusheng.client.keychain")

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let frame = message.frameInfo
        guard frame.isMainFrame, frame.securityOrigin.protocol == "capacitor",
              frame.securityOrigin.host == "localhost", frame.securityOrigin.port == 0,
              let body = message.body as? [String: Any],
              let op = body["op"] as? String, let key = body["key"] as? String, !key.isEmpty else {
            replyHandler(["ok": false], nil)
            return
        }
        let value = body["value"] as? String
        let migratePreferences = body["migratePreferences"] as? Bool ?? true
        queue.async {
            let result = Self.handle(op, key: key, value: value, migratePreferences: migratePreferences)
            DispatchQueue.main.async { replyHandler(result, nil) }
        }
    }

    nonisolated private static func handle(
        _ op: String, key: String, value: String?, migratePreferences: Bool
    ) -> [String: Any] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "cn.xueluowusheng.client.model-vault",
            kSecAttrAccount as String: key,
            kSecAttrSynchronizable as String: false
        ]
        // @capacitor/preferences v6's default named group uses this UserDefaults prefix.
        let legacy = "CapacitorStorage.sec_" + key
        let defaults = UserDefaults.standard
        switch op {
        case "getSecret":
            var read = query
            read[kSecReturnData as String] = true
            read[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            let status = SecItemCopyMatching(read as CFDictionary, &item)
            if status == errSecItemNotFound {
                guard migratePreferences, let old = defaults.string(forKey: legacy) else {
                    return ["ok": true, "value": NSNull()]
                }
                guard store(old, query: query) else { return ["ok": false] }
                defaults.removeObject(forKey: legacy)
                return ["ok": true, "value": old]
            }
            guard status == errSecSuccess, let data = item as? Data,
                  let current = String(data: data, encoding: .utf8) else { return ["ok": false] }
            defaults.removeObject(forKey: legacy)
            return ["ok": true, "value": current]
        case "setSecret":
            guard let value = value, store(value, query: query) else { return ["ok": false] }
            defaults.removeObject(forKey: legacy)
        case "deleteSecret":
            // Remove the old copy first so an interruption cannot re-import a deleted Keychain item.
            defaults.removeObject(forKey: legacy)
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { return ["ok": false] }
        default:
            return ["ok": false]
        }
        return ["ok": true]
    }

    nonisolated private static func store(_ value: String, query: [String: Any]) -> Bool {
        let attributes: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let updated = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        guard updated == errSecItemNotFound else { return updated == errSecSuccess }
        var item = query
        item.merge(attributes) { _, new in new }
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }
}

@objc(XueluoIosNativePlugin)
public class XueluoIosNativePlugin: CAPInstancePlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "XueluoIosNativePlugin"
    public let jsName = "XueluoIosNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveTextFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveBase64File", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareText", returnType: CAPPluginReturnPromise)
    ]

    private var pendingExportCall: CAPPluginCall?
    private var pendingTempDir: URL?

    private func sanitizeFileName(_ raw: String?, fallback: String) -> String {
        let base = ((raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines) as NSString).lastPathComponent
        let cleaned = base.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        return cleaned.isEmpty ? fallback : cleaned
    }

    private func cleanupPendingTemp() {
        if let dir = pendingTempDir {
            try? FileManager.default.removeItem(at: dir)
            pendingTempDir = nil
        }
    }

    private func configurePopover(_ controller: UIViewController, host: UIViewController) {
        if let pop = controller.popoverPresentationController {
            pop.sourceView = host.view
            pop.sourceRect = CGRect(
                x: host.view.bounds.midX,
                y: host.view.bounds.maxY - 64,
                width: 1,
                height: 1
            )
            pop.permittedArrowDirections = [.down]
        }
    }

    private func writeTempFile(fileName: String, data: Data) throws -> (dir: URL, file: URL) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("xueluo-export-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fileURL = dir.appendingPathComponent(fileName)
        try data.write(to: fileURL, options: .atomic)
        return (dir, fileURL)
    }

    @objc public func saveTextFile(_ call: CAPPluginCall) {
        let fileName = sanitizeFileName(call.getString("fileName"), fallback: "xueluo-export.txt")
        let text = call.getString("textContent") ?? ""
        guard let data = text.data(using: .utf8) else {
            call.resolve(["saved": false, "canceled": false, "message": "文本编码失败"])
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.pendingExportCall != nil {
                call.resolve(["saved": false, "canceled": false, "message": "已有导出窗口正在打开"])
                return
            }
            guard let hostVC = self.bridge?.viewController else {
                call.resolve(["saved": false, "canceled": false, "message": "当前页面无法打开导出弹窗"])
                return
            }
            do {
                let (dir, fileURL) = try self.writeTempFile(fileName: fileName, data: data)
                self.pendingExportCall = call
                self.pendingTempDir = dir
                let picker = UIDocumentPickerViewController(forExporting: [fileURL], asCopy: true)
                picker.delegate = self
                self.configurePopover(picker, host: hostVC)
                hostVC.present(picker, animated: true)
            } catch {
                self.cleanupPendingTemp()
                self.pendingExportCall = nil
                call.resolve(["saved": false, "canceled": false, "message": "保存准备失败：\(error.localizedDescription)"])
            }
        }
    }

    @objc public func saveBase64File(_ call: CAPPluginCall) {
        let fileName = sanitizeFileName(call.getString("fileName"), fallback: "xueluo-cg.webp")
        let mimeType = (call.getString("mimeType") ?? "").lowercased()
        let base64 = call.getString("base64Content") ?? ""
        guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters), !data.isEmpty else {
            call.resolve(["saved": false, "canceled": false, "message": "文件编码无效"])
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard let hostVC = self.bridge?.viewController else {
                call.resolve(["saved": false, "canceled": false, "message": "当前页面无法打开导出弹窗"])
                return
            }
            do {
                let (dir, fileURL) = try self.writeTempFile(fileName: fileName, data: data)
                var items: [Any] = [fileURL]
                if mimeType.hasPrefix("image/"), let img = UIImage(data: data) {
                    items = [img, fileURL]
                }
                let activity = UIActivityViewController(activityItems: items, applicationActivities: nil)
                self.configurePopover(activity, host: hostVC)
                activity.completionWithItemsHandler = { _, completed, _, _ in
                    try? FileManager.default.removeItem(at: dir)
                    call.resolve([
                        "saved": completed,
                        "canceled": !completed,
                        "message": completed ? "已保存" : "已取消保存"
                    ])
                }
                hostVC.present(activity, animated: true)
            } catch {
                call.resolve(["saved": false, "canceled": false, "message": "图片准备失败：\(error.localizedDescription)"])
            }
        }
    }

    @objc public func shareText(_ call: CAPPluginCall) {
        let text = call.getString("textContent") ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let hostVC = self.bridge?.viewController else {
                call.resolve(["shared": false])
                return
            }
            let activity = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            self.configurePopover(activity, host: hostVC)
            activity.completionWithItemsHandler = { _, completed, _, _ in
                call.resolve(["shared": completed])
            }
            hostVC.present(activity, animated: true)
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let call = pendingExportCall
        pendingExportCall = nil
        cleanupPendingTemp()
        call?.resolve(["saved": true, "canceled": false, "message": "已保存"])
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        let call = pendingExportCall
        pendingExportCall = nil
        cleanupPendingTemp()
        call?.resolve(["saved": false, "canceled": true, "message": "已取消保存"])
    }
}
